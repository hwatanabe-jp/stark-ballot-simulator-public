use crate::{contract, supervisor};

use contract::Config;
use lambda_runtime::{Diagnostic, LambdaEvent, run_concurrent, service_fn};
use nix::sys::{prctl, resource};
use serde_json::value::RawValue;
use std::{
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

const ROOT: &str = "/tmp/prover-work";
const GRACE: Duration = Duration::from_secs(10);
const CLEANUP: Duration = Duration::from_secs(10);
const RESPONSE: Duration = Duration::from_secs(5);

// Callers supply only literal step names or static configuration keys.
fn retire(step: &'static str) -> ! {
    eprintln!(r#"{{"level":"error","event":"prover_environment_unusable","step":"{step}"}}"#);
    std::process::exit(1)
}

fn diagnostic(code: &'static str) -> Diagnostic {
    Diagnostic {
        error_type: code.into(),
        error_message: code.into(),
    }
}

fn initialize(config: &Config) -> Result<String, &'static str> {
    if nix::unistd::Uid::effective().is_root() {
        return Err("runtime_user");
    }
    resource::setrlimit(resource::Resource::RLIMIT_CORE, 0, 0).map_err(|_| "core_limit")?;
    prctl::set_child_subreaper(true).map_err(|_| "subreaper")?;
    supervisor::quiescent()?;
    let root = Path::new(ROOT);
    supervisor::clean(root).map_err(|_| "workspace_cleanup")?;
    supervisor::private_dir(root).map_err(|_| "workspace_create")?;
    let output = config
        .initializer()
        .current_dir(root)
        .env("HOME", root)
        .env("TMPDIR", root)
        .env("CUDA_CACHE_PATH", root.join("cuda-cache"))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "initializer_spawn")?;
    supervisor::quiescent()?;
    supervisor::clean(root).map_err(|_| "workspace_cleanup")?;
    initializer_salt(output.status.code(), &output.stdout)
}

// initialize-prover.sh returns only these stage codes; tool diagnostics stay private.
fn initializer_salt(status: Option<i32>, stdout: &[u8]) -> Result<String, &'static str> {
    match status {
        Some(0) => (),
        Some(20) => return Err("files"),
        Some(21) => return Err("r0vm_version"),
        Some(22) => return Err("gpu_driver"),
        Some(23) => return Err("secret_read"),
        Some(24) => return Err("secret_shape"),
        _ => return Err("initializer_exit"),
    }
    let salt: String = serde_json::from_slice(stdout).map_err(|_| "secret_shape")?;
    if salt.trim().is_empty()
        || salt.contains(char::is_control)
        || matches!(
            salt.trim(),
            "stark-ballot-log-salt" | "<value will be resolved during runtime>"
        )
    {
        return Err("secret_shape");
    }
    Ok(salt)
}

struct Runtime {
    config: Config,
    salt: String,
}

// The outer error names the failed isolation or cleanup check and retires the
// runtime. Only an admitted child exit or a rejected event is an invocation result.
fn invoke(
    root: &Path,
    check_processes: impl Fn() -> Result<(), &'static str>,
    request_id: &str,
    command: impl FnOnce() -> Result<Command, &'static str>,
    term: Instant,
    grace: Duration,
    limit: Instant,
) -> Result<Result<(), &'static str>, &'static str> {
    check_processes()?;
    supervisor::clean(root).map_err(|_| "workspace_cleanup")?;
    let result = match command() {
        Ok(mut cmd) => {
            supervisor::private_dir(root).map_err(|_| "workspace_create")?;
            let work = root.join(request_id);
            supervisor::private_dir(&work).map_err(|_| "workspace_create")?;
            if supervisor::run(&mut cmd, &work, term, grace, limit)? {
                Ok(())
            } else {
                Err("ProverTaskFailed")
            }
        }
        Err(code) => Err(code),
    };
    check_processes()?;
    supervisor::clean(root).map_err(|_| "workspace_cleanup")?;
    Ok(result)
}

impl Runtime {
    async fn handle(self: Arc<Self>, event: LambdaEvent<Box<RawValue>>) -> Result<(), Diagnostic> {
        let remaining = event
            .context
            .deadline()
            .duration_since(SystemTime::now())
            .unwrap_or_default();
        let now = Instant::now();
        let budget = remaining.saturating_sub(RESPONSE);
        let limit = now
            .checked_add(budget)
            .unwrap_or_else(|| retire("invocation_deadline"));
        let term = now + budget.saturating_sub(CLEANUP + GRACE);
        let task = tokio::task::spawn_blocking(move || {
            let id = &event.context.request_id;
            invoke(
                Path::new(ROOT),
                supervisor::quiescent,
                id,
                || {
                    let req = self.config.admit(event.payload.get(), id)?;
                    Ok(self.config.entrypoint(&req, id, &self.salt))
                },
                term,
                GRACE,
                limit,
            )
        });
        // Covers blocked syscalls and filesystem cleanup as well as the child.
        match tokio::time::timeout_at(limit.into(), task).await {
            Ok(Ok(Ok(result))) => result.map_err(diagnostic),
            Ok(Ok(Err(step))) => retire(step),
            Ok(Err(_)) => retire("invocation_worker"),
            Err(_) => retire("invocation_deadline"),
        }
    }
}

pub(crate) async fn serve() {
    std::panic::set_hook(Box::new(|_| retire("runtime_panic")));
    // The Runtime API client falls back to printing transport diagnostics when
    // no tracing dispatcher is installed. Keep its event bodies and errors private.
    tracing::dispatcher::set_global_default(tracing::Dispatch::none())
        .unwrap_or_else(|_| retire("logging_setup"));
    let config = Config::load().unwrap_or_else(|step| retire(step));
    let init = tokio::task::spawn_blocking(move || {
        let salt = initialize(&config)?;
        Ok::<_, &'static str>(Runtime { config, salt })
    });
    let runtime = match tokio::time::timeout(Duration::from_secs(45), init).await {
        Ok(Ok(Ok(runtime))) => Arc::new(runtime),
        Ok(Ok(Err(step))) => retire(step),
        Ok(Err(_)) => retire("initialization_worker"),
        Err(_) => retire("initialization_deadline"),
    };
    // With the required concurrency of exactly one, the runtime polls again only
    // after this handler and its cleanup have returned.
    let _ = run_concurrent(service_fn(move |event| runtime.clone().handle(event))).await;
    retire("runtime_api")
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
