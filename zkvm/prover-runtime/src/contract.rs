use serde::{Deserialize, Deserializer, Serialize, de};
use std::{env, process::Command};

pub(crate) const ENTRYPOINT: &str = "/opt/zkvm/bin/entrypoint.sh";
pub(crate) const INITIALIZER: &str = "/opt/zkvm/bin/initialize-prover.sh";
pub(crate) const INVALID: &str = "InvalidProverRequest";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Start {
    session_id: String,
    finalization_id: String,
    queued_at_ms: u64,
}

// Serde also accepts positional arrays for derived structs. This wire field
// requires an object, while Start's own visitor checks duplicate and unknown keys.
fn start_object<'de, D: Deserializer<'de>>(decoder: D) -> Result<Start, D::Error> {
    struct Object;
    impl<'de> de::Visitor<'de> for Object {
        type Value = Start;

        fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            fmt.write_str("a start identity object")
        }

        fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> Result<Start, M::Error> {
            Start::deserialize(de::value::MapAccessDeserializer::new(map))
        }
    }
    decoder.deserialize_map(Object)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    // Already checked before decoding any invocation fields.
    #[serde(rename = "imageDigest")]
    _image_digest: serde::de::IgnoredAny,
    #[serde(deserialize_with = "start_object")]
    start_payload: Start,
    execution_arn: String,
    finalization_id: String,
    input_s3_key: String,
    output_s3_prefix: String,
}

fn hex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn segment(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn name(s: &str, limit: usize) -> bool {
    !s.is_empty()
        && s.len() <= limit
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

pub(crate) struct Config {
    digest: String,
    execution_prefix: String,
    bucket: String,
    shell_env: Vec<(&'static str, String)>,
    salt_reference: String,
}

impl Config {
    pub(crate) fn load() -> Result<Self, &'static str> {
        Self::from_env(|key| env::var(key).ok())
    }

    pub(crate) fn from_env(get: impl Fn(&str) -> Option<String>) -> Result<Self, &'static str> {
        // Only static variable names cross the diagnostic boundary.
        let checked = |key: &'static str, valid: fn(&str) -> bool| {
            get(key).filter(|v| !v.is_empty() && valid(v)).ok_or(key)
        };
        let account = checked("AWS_ACCOUNT_ID", |v| {
            v.len() == 12 && v.bytes().all(|b| b.is_ascii_digit())
        })?;
        let region = checked("AWS_REGION", segment)?;
        checked("AWS_LAMBDA_MAX_CONCURRENCY", |v| v == "1")?;
        // The runtime library expects these before its first poll.
        checked("AWS_LAMBDA_FUNCTION_NAME", |_| true)?;
        checked("AWS_LAMBDA_FUNCTION_VERSION", |_| true)?;
        checked("AWS_LAMBDA_FUNCTION_MEMORY_SIZE", |v| {
            v.parse::<i32>().is_ok_and(|n| n > 0)
        })?;
        checked("AWS_LAMBDA_RUNTIME_API", |v| {
            v.parse::<http::Uri>()
                .is_ok_and(|uri| uri.authority().is_some())
        })?;
        for key in [
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
        ] {
            checked(key, |_| true)?;
        }

        let tier = checked("RUNTIME_DEPLOYMENT_ENV", |_| true)?;
        let alias = match tier.as_str() {
            "develop" => "stark-dev",
            "main" => "stark-prod",
            _ => return Err("RUNTIME_DEPLOYMENT_ENV"),
        };
        let digest = checked("PROVER_IMAGE_DIGEST", |v| {
            v.strip_prefix("sha256:").is_some_and(|h| hex(h, 64))
        })?;
        let bucket = checked("S3_PROOF_BUCKET", |v| {
            (3..=63).contains(&v.len())
                && v.split('.')
                    .all(|label| segment(label) && !label.starts_with('-') && !label.ends_with('-'))
                && !v.bytes().any(|b| b.is_ascii_uppercase())
                && v.parse::<std::net::Ipv4Addr>().is_err()
        })?;
        let deployment = checked("DEPLOYMENT_ID", |v| {
            v.strip_prefix("dep_").is_some_and(|h| hex(h, 32))
        })?;
        let sha = checked("APP_SOURCE_SHA", |v| hex(v, 40) || hex(v, 64))?;
        let mode = checked("DEPLOY_MODE", |v| matches!(v, "normal" | "rollback"))?;
        let writer = checked("PROVER_START_ADMISSION_FUNCTION", |v| name(v, 64))?;
        let machine = checked("PROVER_STATE_MACHINE_ARN", |_| true)?;
        let arn = format!("arn:aws:states:{region}:{account}:");
        let machine_name = machine
            .strip_prefix(&format!("{arn}stateMachine:"))
            .filter(|v| name(v, 80))
            .ok_or("PROVER_STATE_MACHINE_ARN")?;
        if get("LOG_IP_HASH_SALT").is_some() {
            return Err("LOG_IP_HASH_SALT");
        }
        let salt_reference = checked("LOG_IP_HASH_SALT_REF", |_| true)?;
        if salt_reference
            != format!("/stark-ballot-simulator/{alias}/{tier}/app/secrets/log-ip-hash-salt")
        {
            return Err("LOG_IP_HASH_SALT_REF");
        }
        Ok(Self {
            digest,
            execution_prefix: format!("{arn}execution:{machine_name}:"),
            bucket,
            salt_reference,
            shell_env: vec![
                ("AWS_REGION", region),
                ("AWS_ACCOUNT_ID", account),
                ("RUNTIME_PROFILE", "target-aws-async".into()),
                ("RUNTIME_DEPLOYMENT_ENV", tier),
                ("DEPLOYMENT_ID", deployment),
                ("APP_SOURCE_SHA", sha),
                ("DEPLOY_MODE", mode),
                ("PROVER_START_ADMISSION_FUNCTION", writer),
            ],
        })
    }

    pub(crate) fn admit(&self, json: &str, request_id: &str) -> Result<Request, &'static str> {
        #[derive(Deserialize)]
        struct Binding {
            #[serde(rename = "imageDigest")]
            digest: String,
        }

        if !json.trim_start().starts_with('{') {
            return Err(INVALID);
        }
        let binding: Binding = serde_json::from_str(json).map_err(|_| INVALID)?;
        if binding.digest != self.digest {
            return Err("ImageDigestMismatch");
        }
        let req: Request = serde_json::from_str(json).map_err(|_| INVALID)?;
        let start = &req.start_payload;
        let prefix = format!("sessions/{}/{}", start.session_id, start.finalization_id);
        if !segment(request_id)
            || request_id.len() > 128
            || !segment(&start.session_id)
            || !segment(&start.finalization_id)
            || start.finalization_id.len() > 80
            || start.queued_at_ms >= (1 << 53)
            || req.finalization_id != start.finalization_id
            || req.execution_arn.strip_prefix(&self.execution_prefix)
                != Some(req.finalization_id.as_str())
            || req.output_s3_prefix != prefix
            || req.input_s3_key.len() > 1024
            || req.input_s3_key != format!("{prefix}/input.json")
        {
            return Err(INVALID);
        }
        Ok(req)
    }

    pub(crate) fn initializer(&self) -> Command {
        let mut cmd = Command::new("/usr/bin/setpriv");
        runtime_environment(&mut cmd);
        cmd.args(["--no-new-privs", INITIALIZER])
            .envs(self.shell_env.iter().cloned())
            .env("LOG_IP_HASH_SALT_REF", &self.salt_reference);
        cmd
    }

    pub(crate) fn entrypoint(&self, req: &Request, request_id: &str, salt: &str) -> Command {
        let mut cmd = Command::new("/usr/bin/setpriv");
        runtime_environment(&mut cmd);
        cmd.args(["--no-new-privs", ENTRYPOINT])
            .envs(self.shell_env.iter().cloned())
            .env("LOG_IP_HASH_SALT", salt)
            .env("INPUT_S3_BUCKET", &self.bucket)
            .env("OUTPUT_S3_BUCKET", &self.bucket)
            .env("PROVER_INVOCATION_ID", request_id)
            .env(
                "PROVER_START_PAYLOAD",
                serde_json::to_string(&req.start_payload).expect("serializable start identity"),
            )
            .env("FINALIZATION_ID", &req.finalization_id)
            .env("PROVER_EXECUTION_ARN", &req.execution_arn)
            .env("INPUT_S3_KEY", &req.input_s3_key)
            .env("OUTPUT_S3_PREFIX", &req.output_s3_prefix)
            .env("RISC0_PROVER", "ipc")
            .env("CUDA_DISABLE_PTX_JIT", "1");
        cmd
    }
}

// The shell accepts overrides in its offline harness. Only the adapter supplies its
// proof paths and admission settings in Lambda. Preserve injected driver and role access.
pub(crate) fn runtime_environment(cmd: &mut Command) {
    cmd.env_clear().env(
        "PATH",
        "/opt/zkvm/bin:/opt/risc0/bin:/usr/local/bin:/usr/bin:/bin",
    );
    for key in [
        "LD_LIBRARY_PATH",
        "CUDA_VISIBLE_DEVICES",
        "NVIDIA_VISIBLE_DEVICES",
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_SESSION_TOKEN",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
}
