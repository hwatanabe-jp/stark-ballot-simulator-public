use nix::{
    errno::Errno,
    sys::{
        signal::{Signal, kill, killpg},
        wait::{WaitPidFlag, WaitStatus, waitpid},
    },
    unistd::Pid,
};
use std::{
    fs, io,
    io::Read,
    os::unix::{fs::DirBuilderExt, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const POLL: Duration = Duration::from_millis(25);

pub(crate) fn clean(root: &Path) -> io::Result<()> {
    match fs::remove_dir_all(root) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e),
    }
    match fs::symlink_metadata(root) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        _ => Err(io::Error::other("workspace cleanup unconfirmed")),
    }
}

pub(crate) fn private_dir(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)
}

// Only waitable children belong to this subreaper. A child is unexpected at a
// boundary: retire before modifying private files or admitting more work.
pub(crate) fn quiescent() -> Result<(), &'static str> {
    loop {
        match waitpid(None, Some(WaitPidFlag::WNOHANG | WaitPidFlag::__WALL)) {
            Err(Errno::EINTR) => continue,
            Err(Errno::ECHILD) => break,
            _ => return Err("descendant_check"),
        }
    }
    check_for_prior_prover(Path::new("/proc"))
}

fn visible<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
            ) || err.raw_os_error() == Some(Errno::ESRCH as i32) =>
        {
            Ok(None)
        }
        Err(err) => Err(err),
    }
}

fn prover_binary(path: &[u8]) -> bool {
    matches!(
        path,
        b"/opt/zkvm/bin/host" | b"/opt/risc0/bin/r0vm" | b"/opt/zkvm/bin/prover-artifacts"
    )
}

fn bash(path: &[u8]) -> bool {
    matches!(path, b"/bin/bash" | b"/usr/bin/bash" | b"bash")
}

fn is_prior_prover(dir: &Path) -> io::Result<bool> {
    use std::os::unix::ffi::OsStrExt;
    let exe = visible(fs::read_link(dir.join("exe")))?;
    if let Some(path) = &exe {
        let bytes = path.as_os_str().as_bytes();
        if prover_binary(bytes) {
            return Ok(true);
        }
        if !bash(bytes) {
            return Ok(false);
        }
    }
    // Scripts appear as Bash in exe. Only inspect the fixed launch arguments,
    // including when procfs hides exe but permits cmdline. Ignore truncated args.
    let Some(file) = visible(fs::File::open(dir.join("cmdline")))? else {
        return Ok(false);
    };
    let mut prefix = Vec::new();
    if visible(file.take(256).read_to_end(&mut prefix))?.is_none() {
        return Ok(false);
    }
    let Some(end) = prefix.iter().rposition(|&b| b == 0) else {
        return Ok(false);
    };
    let mut args = prefix[..end].split(|&b| b == 0);
    let program = args.next().unwrap_or_default();
    if exe.is_none() && prover_binary(program) {
        return Ok(true);
    }
    Ok((exe.is_some() || bash(program))
        && args.next().is_some_and(|arg| {
            arg == crate::contract::ENTRYPOINT.as_bytes()
                || arg == crate::contract::INITIALIZER.as_bytes()
        }))
}

// Read-only defense against a prior adapter incarnation. Never signal a PID
// from this enumeration. Inaccessible identities cannot establish a match.
fn check_for_prior_prover(procfs: &Path) -> Result<(), &'static str> {
    const SCAN: &str = "prover_process_scan";
    for entry in fs::read_dir(procfs).map_err(|_| SCAN)? {
        let entry = entry.map_err(|_| SCAN)?;
        if entry.file_name().to_string_lossy().parse::<u32>().is_ok()
            && is_prior_prover(&entry.path()).map_err(|_| SCAN)?
        {
            return Err("prior_prover");
        }
    }
    Ok(())
}

fn signal_result(result: nix::Result<()>) -> io::Result<()> {
    match result {
        Ok(()) | Err(Errno::ESRCH) => Ok(()),
        Err(e) => Err(e.into()),
    }
}

// With PR_SET_CHILD_SUBREAPER, once the shell is waited, orphaned grandchildren
// (including setsid/timeout groups) become our children. Killing each adopted
// root exposes the next generation. ECHILD covers all threads in this process.
fn reap_descendants(limit: Instant) -> io::Result<bool> {
    let mut found = false;
    loop {
        if Instant::now() >= limit {
            return Err(io::Error::other("process cleanup deadline"));
        }
        match waitpid(None, Some(WaitPidFlag::WNOHANG | WaitPidFlag::__WALL)) {
            Err(Errno::ECHILD) => return Ok(found),
            Err(Errno::EINTR) => continue,
            Err(e) => return Err(e.into()),
            Ok(WaitStatus::StillAlive) => (),
            Ok(_) => {
                found = true;
                continue;
            }
        }
        found = true;
        for task in fs::read_dir("/proc/self/task")? {
            let children = match fs::read_to_string(task?.path().join("children")) {
                Ok(children) => children,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e),
            };
            for raw in children.split_whitespace() {
                let pid: i32 = raw.parse().map_err(io::Error::other)?;
                if pid <= 0 {
                    return Err(io::Error::other("invalid child pid"));
                }
                signal_result(kill(Pid::from_raw(pid), Signal::SIGKILL))?;
            }
        }
        thread::sleep(POLL);
    }
}

pub(crate) fn run(
    cmd: &mut Command,
    work: &Path,
    term: Instant,
    grace: Duration,
    limit: Instant,
) -> Result<bool, &'static str> {
    if Instant::now() >= term {
        return Ok(false);
    }
    cmd.current_dir(work)
        .env("PROVER_WORK_DIR", work)
        .env("TMPDIR", work)
        .env("HOME", work)
        .env("CUDA_CACHE_PATH", work.join("cuda-cache"))
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    // A new session keeps unrelated processes from joining the signalled group.
    // SAFETY: setsid is async-signal-safe and the hook only converts its errno.
    unsafe {
        cmd.pre_exec(|| nix::unistd::setsid().map(|_| ()).map_err(io::Error::from));
    }
    let mut child = cmd.spawn().map_err(|_| "shell_spawn")?;
    let group = Pid::from_raw(child.id() as i32);
    let mut terminated = false;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| "shell_wait")? {
            break status;
        }
        let now = Instant::now();
        if now >= limit {
            return Err("shell_deadline");
        }
        if now >= term + grace {
            signal_result(killpg(group, Signal::SIGKILL)).map_err(|_| "shell_kill")?;
        } else if now >= term && !terminated {
            signal_result(killpg(group, Signal::SIGTERM)).map_err(|_| "shell_term")?;
            terminated = true;
        }
        thread::sleep(POLL);
    };
    let leftovers = reap_descendants(limit).map_err(|_| "descendant_reap")?;
    Ok(status.success() && !leftovers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prior_prover_scan_tolerates_platform_processes_and_rejects_image_tools() {
        use std::os::unix::fs::symlink;
        let procfs = tempfile::tempdir().unwrap();
        let dir = procfs.path();
        for (pid, exe, cmdline) in [
            (
                "7",
                Some("/platform/init"),
                &b"init\0/opt/zkvm/bin/entrypoint.sh\0"[..],
            ),
            (
                "8",
                Some("/usr/bin/bash"),
                b"bash\0-c\0/opt/zkvm/bin/entrypoint.sh\0",
            ),
            ("9", None, b"extension\0"),
        ] {
            let path = dir.join(pid);
            fs::create_dir(&path).unwrap();
            if let Some(exe) = exe {
                symlink(exe, path.join("exe")).unwrap();
            }
            fs::write(path.join("cmdline"), cmdline).unwrap();
        }
        fs::create_dir(dir.join("10")).unwrap(); // inaccessible or already exited
        assert_eq!(check_for_prior_prover(dir), Ok(()));
        let path = dir.join("11");
        fs::create_dir(&path).unwrap();
        for exe in ["/opt/zkvm/bin/host", "/opt/risc0/bin/r0vm"] {
            symlink(exe, path.join("exe")).unwrap();
            assert_eq!(check_for_prior_prover(dir), Err("prior_prover"));
            fs::remove_file(path.join("exe")).unwrap();
        }
        fs::write(path.join("cmdline"), b"/opt/risc0/bin/r0vm\0").unwrap();
        assert_eq!(check_for_prior_prover(dir), Err("prior_prover"));
        fs::write(path.join("cmdline"), b"bash\0/opt/zkvm/bin/entrypoint.sh\0").unwrap();
        assert_eq!(check_for_prior_prover(dir), Err("prior_prover"));
        symlink("/usr/bin/bash", path.join("exe")).unwrap();
        assert_eq!(check_for_prior_prover(dir), Err("prior_prover"));
    }
}
