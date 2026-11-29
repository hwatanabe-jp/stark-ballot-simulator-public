use super::*;
use nix::sys::{signal::kill, wait::waitpid};
use nix::{errno::Errno, unistd::Pid};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt};
use tempfile::tempdir;

fn config_value(key: &str) -> Option<String> {
    Some(match key {
        "PROVER_IMAGE_DIGEST" => format!("sha256:{}", "a".repeat(64)),
        "AWS_ACCOUNT_ID" => "1".repeat(12),
        "PROVER_STATE_MACHINE_ARN" => format!(
            "arn:aws:states:test-region:{}:stateMachine:prover",
            "1".repeat(12)
        ),
        "DEPLOYMENT_ID" => format!("dep_{}", "f".repeat(32)),
        "APP_SOURCE_SHA" => "f".repeat(40),
        "LOG_IP_HASH_SALT_REF" => [
            "/stark-ballot-simulator",
            "stark-dev",
            "develop",
            "app/secrets/log-ip-hash-salt",
        ]
        .join("/"),
        "AWS_LAMBDA_MAX_CONCURRENCY" => "1".into(),
        "AWS_REGION" => "test-region".into(),
        "DEPLOY_MODE" => "normal".into(),
        "AWS_LAMBDA_FUNCTION_MEMORY_SIZE" => "12288".into(),
        "AWS_LAMBDA_FUNCTION_NAME" | "AWS_LAMBDA_FUNCTION_VERSION" => "test".into(),
        "AWS_LAMBDA_RUNTIME_API" => "127.0.0.1:9001".into(),
        "AWS_ACCESS_KEY_ID" | "AWS_SECRET_ACCESS_KEY" | "AWS_SESSION_TOKEN" => "fixture".into(),
        "RUNTIME_DEPLOYMENT_ENV" => "develop".into(),
        "PROVER_START_ADMISSION_FUNCTION" => "writer".into(),
        "S3_PROOF_BUCKET" => "proofs".into(),
        _ => return None,
    })
}

fn event() -> Value {
    json!({
        "imageDigest":config_value("PROVER_IMAGE_DIGEST"),
        "startPayload":{"sessionId":"session-a","finalizationId":"attempt-a","queuedAtMs":1},
        "executionArn":format!("arn:aws:states:test-region:{}:execution:prover:attempt-a", "1".repeat(12)),
        "finalizationId":"attempt-a","inputS3Key":"sessions/session-a/attempt-a/input.json",
        "outputS3Prefix":"sessions/session-a/attempt-a"
    })
}

#[test]
fn configuration_diagnostics_name_only_the_invalid_or_missing_key() {
    for (key, invalid) in [
        ("AWS_ACCOUNT_ID", "bad"),
        ("AWS_REGION", "/"),
        ("AWS_LAMBDA_MAX_CONCURRENCY", "2"),
        ("AWS_LAMBDA_FUNCTION_MEMORY_SIZE", "-1"),
        ("AWS_LAMBDA_RUNTIME_API", "invalid endpoint"),
        ("PROVER_IMAGE_DIGEST", "private input"),
        ("S3_PROOF_BUCKET", "invalid/name"),
        ("RUNTIME_DEPLOYMENT_ENV", "bad"),
        ("DEPLOYMENT_ID", "bad"),
        ("APP_SOURCE_SHA", "bad"),
        ("DEPLOY_MODE", "bad"),
        ("PROVER_START_ADMISSION_FUNCTION", "/"),
        ("PROVER_STATE_MACHINE_ARN", "bad"),
        ("LOG_IP_HASH_SALT_REF", "private reference"),
        ("AWS_ACCESS_KEY_ID", ""),
        ("AWS_SECRET_ACCESS_KEY", ""),
        ("AWS_SESSION_TOKEN", ""),
        ("AWS_LAMBDA_FUNCTION_NAME", ""),
        ("AWS_LAMBDA_FUNCTION_VERSION", ""),
    ] {
        for value in [Some(invalid), None] {
            let result = Config::from_env(|k| {
                if k == key {
                    value.map(String::from)
                } else {
                    config_value(k)
                }
            });
            assert_eq!(result.err(), Some(key));
        }
    }
    let raw = Config::from_env(|k| {
        if k == "LOG_IP_HASH_SALT" {
            Some("private input".into())
        } else {
            config_value(k)
        }
    });
    assert_eq!(raw.err(), Some("LOG_IP_HASH_SALT"));
}

#[test]
fn prover_profile_is_owned_by_adapter_even_during_quiesced_publication() {
    for application_profile in [None, Some("target-aws-async-quiesced")] {
        let config = Config::from_env(|k| {
            if k == "RUNTIME_PROFILE" {
                application_profile.map(String::from)
            } else {
                config_value(k)
            }
        })
        .unwrap();
        let req = config.admit(&event().to_string(), "request-a").unwrap();
        let shell = config.entrypoint(&req, "request-a", "fixture");
        assert_eq!(
            shell
                .get_envs()
                .find(|(key, _)| *key == "RUNTIME_PROFILE")
                .unwrap()
                .1,
            Some(std::ffi::OsStr::new("target-aws-async"))
        );
    }
}

#[test]
fn initializer_errors_discard_all_output_and_distinguish_failed_steps() {
    for (code, step) in [
        (Some(20), "files"),
        (Some(21), "r0vm_version"),
        (Some(22), "gpu_driver"),
        (Some(23), "secret_read"),
        (Some(24), "secret_shape"),
        (None, "initializer_exit"),
        (Some(0), "secret_shape"),
    ] {
        assert_eq!(initializer_salt(code, b"private diagnostics"), Err(step));
    }
    assert_eq!(initializer_salt(Some(0), br#""""#), Err("secret_shape"));
}

#[test]
fn event_is_closed_and_bound_to_its_storage_and_execution_identity() {
    let config = Config::from_env(config_value).unwrap();
    assert!(config.admit(&event().to_string(), "request-a").is_ok());
    assert!(config.admit(&event().to_string(), "../invalid").is_err());
    for (key, value) in [
        ("startPayload", json!(["session-a", "attempt-a", 123])),
        ("inputS3Key", json!("sessions/other/attempt-a/input.json")),
        ("outputS3Prefix", json!("sessions/session-a")),
        ("finalizationId", json!("attempt-b")),
        (
            "executionArn",
            json!("arn:aws:states:test-region:other:execution:prover:attempt-a"),
        ),
        ("input", json!("unknown private field")),
    ] {
        let mut bad = event();
        bad[key] = value;
        assert!(matches!(
            config.admit(&bad.to_string(), "request"),
            Err(contract::INVALID)
        ));
    }
    let mut bad = event();
    bad["startPayload"]["extra"] = true.into();
    assert!(config.admit(&bad.to_string(), "request").is_err());
    let duplicate = event()
        .to_string()
        .replacen('{', "{\"inputS3Key\":\"ignored\",", 1);
    assert!(config.admit(&duplicate, "request").is_err());
}

#[test]
fn mismatched_digest_cannot_start_admission() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("work");
    let called = dir.path().join("admitted");
    let config = Config::from_env(config_value).unwrap();
    let mut bad = event();
    bad["imageDigest"] = format!("sha256:{}", "b".repeat(64)).into();
    // Binding takes precedence even over decoding the dispatcher's start payload.
    bad["startPayload"] = Value::Null;
    let deadline = Instant::now() + Duration::from_secs(5);
    let checks = std::cell::Cell::new(0);
    let result = invoke(
        &root,
        || {
            checks.set(checks.get() + 1);
            Ok(())
        },
        "request-a",
        || {
            config.admit(&bad.to_string(), "request-a")?;
            let mut cmd = Command::new("touch");
            cmd.arg(&called);
            Ok(cmd)
        },
        deadline,
        Duration::ZERO,
        deadline,
    )
    .unwrap();
    assert_eq!(result, Err("ImageDigestMismatch"));
    assert_eq!(checks.get(), 2);
    assert!(!root.exists());
    assert!(!called.exists());
}

fn shell(script: &str) -> Command {
    let mut cmd = Command::new("/bin/bash");
    cmd.args(["-eu", "-c", script]);
    cmd
}

#[test]
fn warm_reuse_requires_reaping_and_removing_every_private_file() {
    // This is the only process-spawning test in this test binary. Adoption and
    // waitpid(-1) are process-wide, so keep both interruption cases in one test.
    prctl::set_child_subreaper(true).unwrap();
    let mut unexpected = Command::new("sleep").arg("60").spawn().unwrap();
    assert_eq!(supervisor::quiescent(), Err("descendant_check"));
    unexpected.kill().unwrap();
    unexpected.wait().unwrap();
    supervisor::quiescent().unwrap();
    let dir = tempdir().unwrap();
    let root = dir.path().join("work");
    let observed = dir.path().join("observed");
    let input = dir.path().join("fixture");
    fs::write(&input, "private fixture").unwrap();
    for shell_exits in [false, true] {
        let mut a = shell(
            r#"
            trap '' TERM
            read -r pid comm state parent group session rest < /proc/self/stat
            test "$pid" = "$group" && test "$pid" = "$session"
            cp "$FIXTURE" "$TMPDIR/input.json"
            mkdir -p "$CUDA_CACHE_PATH" output
            cp "$TMPDIR/input.json" "$HOME/output/private"
            # host and r0vm stand-ins escape the shell group like GNU timeout.
            setsid bash -c 'trap "" TERM; sleep 90 & echo "$$ $!" > "$OBSERVED"; wait' &
            while ! test -s "$OBSERVED"; do sleep 0.01; done
            if test "$SHELL_EXITS" = yes; then exit 0; fi
            wait
        "#,
        );
        a.env("FIXTURE", &input)
            .env("OBSERVED", &observed)
            .env("SHELL_EXITS", if shell_exits { "yes" } else { "no" });
        let now = Instant::now();
        let limit = now + Duration::from_secs(10);
        let result = invoke(
            &root,
            supervisor::quiescent,
            "request-a",
            || Ok(a),
            now + Duration::from_secs(2),
            Duration::from_millis(100),
            limit,
        )
        .unwrap();
        assert_eq!(result, Err("ProverTaskFailed"));
        for id in fs::read_to_string(&observed).unwrap().split_whitespace() {
            let pid = Pid::from_raw(id.parse().unwrap());
            assert_eq!(kill(pid, None), Err(Errno::ESRCH));
        }
        assert_eq!(
            waitpid(None, Some(nix::sys::wait::WaitPidFlag::WNOHANG)),
            Err(Errno::ECHILD)
        );
        assert!(!root.exists());
        fs::remove_file(&observed).unwrap();

        // Also exercise cold-start residue when the previous process died before
        // its filesystem cleanup. B inspects the shared parent itself.
        fs::create_dir_all(root.join("abandoned")).unwrap();
        fs::copy(&input, root.join("abandoned/input.json")).unwrap();
        let mut b = shell(
            r#"
            test "$PWD" = "$HOME" && test "$TMPDIR" = "$PWD"
            test "$(stat -c %a .)" = 700
            test "$(ls -A ..)" = request-b && test -z "$(ls -A .)"
        "#,
        );
        b.stdout(Stdio::null());
        assert_eq!(
            invoke(
                &root,
                supervisor::quiescent,
                "request-b",
                || Ok(b),
                limit,
                Duration::ZERO,
                limit
            )
            .unwrap(),
            Ok(())
        );
        assert!(!root.exists());
    }
}

#[test]
fn workspace_creation_is_private_and_an_unconfirmed_process_check_blocks_work() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("work");
    supervisor::private_dir(&root).unwrap();
    assert_eq!(
        fs::metadata(&root).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let now = Instant::now();
    let result = invoke(
        &root,
        || Err("prior_prover"),
        "request",
        || panic!("cannot admit"),
        now,
        Duration::ZERO,
        now,
    );
    assert_eq!(result, Err("prior_prover"));
    assert!(root.exists());
    let invalid_root = dir.path().join("ordinary-file");
    fs::write(&invalid_root, []).unwrap();
    let invalid_root = invalid_root.join("work");
    assert_eq!(
        invoke(
            &invalid_root,
            || Ok(()),
            "request",
            || panic!("cannot admit"),
            now,
            Duration::ZERO,
            now
        ),
        Err("workspace_cleanup")
    );
}
