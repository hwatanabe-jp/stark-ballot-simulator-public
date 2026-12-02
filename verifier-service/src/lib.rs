use std::{
    fs,
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Instant,
};

use contract_core::{VerificationOutput, CURRENT_METHOD_VERSION};
use hex::FromHex;
use risc0_zkp::{core::digest::Digest, verify::VerificationError as Risc0VerificationError};
use risc0_zkvm::{InnerReceipt, Receipt};
use serde::{ser::SerializeStruct, Deserialize, Serialize, Serializer};
use serde_json::Value;
use thiserror::Error;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use zip::unstable::read::ZipIterable;

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, PartialEq, Eq)]
/// An expected ImageID whose text and digest are constructed together.
///
/// ```compile_fail
/// let mut image_id = verifier_service::ImageId::parse(&"0".repeat(64)).unwrap();
/// image_id.normalized = "different image".to_owned();
/// ```
pub struct ImageId {
    normalized: String,
    digest: Digest,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Verify(VerifyCommand),
    DecodeJournal(DecodeJournalCommand),
}

#[derive(Debug, PartialEq, Eq)]
pub struct VerifyCommand {
    pub expected_journal: Option<PathBuf>,
    pub journal_output: Option<PathBuf>,
    pub bundle_path: PathBuf,
    pub image_id: ImageId,
    pub output_path: Option<PathBuf>,
    pub quiet: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct DecodeJournalCommand {
    pub bundle_path: PathBuf,
    pub image_id: ImageId,
    pub output_path: Option<PathBuf>,
    pub quiet: bool,
}

#[derive(Debug, Error)]
pub enum ServiceError {
    #[error("bundle not found: {0}")]
    BundleNotFound(PathBuf),
    #[error("receipt file not found in bundle: {0}")]
    ReceiptFileNotFound(PathBuf),
    #[error("receipt payload missing in {0}")]
    ReceiptMissing(PathBuf),
    #[error("failed to parse receipt JSON at {path}: {source}")]
    ReceiptParse {
        path: PathBuf,
        source: serde_json::Error,
    },
    #[error("failed to read bundle archive {path}: {source}")]
    BundleArchive {
        path: PathBuf,
        source: zip::result::ZipError,
    },
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("verification did not succeed: {0:?}")]
    VerificationDidNotSucceed(Box<VerificationReport>),
    #[error("failed to serialize verification report: {0}")]
    ReportSerialize(serde_json::Error),
    #[error("invalid verification report: {0}")]
    ReportInvariant(&'static str),
    #[error("failed to serialize decoded journal: {0}")]
    JournalSerialize(serde_json::Error),
    #[error("receipt metadata is missing the image_id required by host JSON admission")]
    ReceiptImageIdMissing,
    #[error("invalid expected journal")]
    ExpectedJournal(#[source] serde_json::Error),
    #[error("failed to decode the RISC Zero receipt journal: {0}")]
    JournalDecode(String),
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum VerificationStatus {
    Success,
    Failed,
    DevMode,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct VerificationReportCommon {
    verifier_version: String,
    verified_at: String,
    duration_ms: u128,
    expected_image_id: String,
    bundle_path: String,
    receipt_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum VerificationReportOutcome {
    Success {
        receipt_image_id: String,
    },
    DevMode {
        receipt_image_id: Option<String>,
        errors: Vec<String>,
    },
    Failed {
        receipt_image_id: Option<String>,
        dev_mode_receipt: bool,
        errors: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerificationReport {
    common: VerificationReportCommon,
    outcome: VerificationReportOutcome,
}

impl VerificationReport {
    fn success(
        common: VerificationReportCommon,
        receipt_image_id: String,
    ) -> Result<Self, ServiceError> {
        if receipt_image_id != common.expected_image_id {
            return Err(ServiceError::ReportInvariant(
                "success receipt_image_id must match expected_image_id",
            ));
        }
        Ok(Self {
            common,
            outcome: VerificationReportOutcome::Success { receipt_image_id },
        })
    }

    fn dev_mode(
        common: VerificationReportCommon,
        receipt_image_id: Option<String>,
        errors: Vec<String>,
    ) -> Result<Self, ServiceError> {
        if receipt_image_id
            .as_ref()
            .is_some_and(|receipt_image_id| receipt_image_id != &common.expected_image_id)
        {
            return Err(ServiceError::ReportInvariant(
                "dev_mode receipt_image_id must match expected_image_id when present",
            ));
        }
        validate_report_errors(&errors, true)?;
        Ok(Self {
            common,
            outcome: VerificationReportOutcome::DevMode {
                receipt_image_id,
                errors,
            },
        })
    }

    fn failed(
        common: VerificationReportCommon,
        receipt_image_id: Option<String>,
        dev_mode_receipt: bool,
        errors: Vec<String>,
    ) -> Result<Self, ServiceError> {
        validate_report_errors(&errors, false)?;
        Ok(Self {
            common,
            outcome: VerificationReportOutcome::Failed {
                receipt_image_id,
                dev_mode_receipt,
                errors,
            },
        })
    }

    pub fn status(&self) -> VerificationStatus {
        match &self.outcome {
            VerificationReportOutcome::Success { .. } => VerificationStatus::Success,
            VerificationReportOutcome::DevMode { .. } => VerificationStatus::DevMode,
            VerificationReportOutcome::Failed { .. } => VerificationStatus::Failed,
        }
    }

    pub fn errors(&self) -> &[String] {
        match &self.outcome {
            VerificationReportOutcome::Success { .. } => &[],
            VerificationReportOutcome::DevMode { errors, .. }
            | VerificationReportOutcome::Failed { errors, .. } => errors,
        }
    }

    pub fn receipt_image_id(&self) -> Option<&str> {
        match &self.outcome {
            VerificationReportOutcome::Success { receipt_image_id } => Some(receipt_image_id),
            VerificationReportOutcome::DevMode {
                receipt_image_id, ..
            }
            | VerificationReportOutcome::Failed {
                receipt_image_id, ..
            } => receipt_image_id.as_deref(),
        }
    }

    pub fn dev_mode_receipt(&self) -> bool {
        match &self.outcome {
            VerificationReportOutcome::Success { .. } => false,
            VerificationReportOutcome::DevMode { .. } => true,
            VerificationReportOutcome::Failed {
                dev_mode_receipt, ..
            } => *dev_mode_receipt,
        }
    }
}

impl Serialize for VerificationReport {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let errors = self.errors();
        let mut report = serializer
            .serialize_struct("VerificationReport", if errors.is_empty() { 9 } else { 10 })?;
        report.serialize_field("status", &self.status())?;
        report.serialize_field("verifier_version", &self.common.verifier_version)?;
        report.serialize_field("verified_at", &self.common.verified_at)?;
        report.serialize_field("duration_ms", &self.common.duration_ms)?;
        report.serialize_field("expected_image_id", &self.common.expected_image_id)?;
        report.serialize_field("receipt_image_id", &self.receipt_image_id())?;
        report.serialize_field("bundle_path", &self.common.bundle_path)?;
        report.serialize_field("receipt_path", &self.common.receipt_path)?;
        report.serialize_field("dev_mode_receipt", &self.dev_mode_receipt())?;
        if !errors.is_empty() {
            report.serialize_field("errors", errors)?;
        }
        report.end()
    }
}

fn validate_report_errors(errors: &[String], allow_empty: bool) -> Result<(), ServiceError> {
    if (!allow_empty && errors.is_empty()) || errors.iter().any(String::is_empty) {
        return Err(ServiceError::ReportInvariant(
            "errors must contain one or more nonempty strings for failed reports",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JournalFields {
    #[serde(deserialize_with = "read_uuid")]
    pub election_id: [u8; 16],
    #[serde(deserialize_with = "read_hash")]
    pub election_config_hash: [u8; 32],
    #[serde(deserialize_with = "read_hash")]
    pub bulletin_root: [u8; 32],
    pub tree_size: u32,
    pub total_expected: u32,
    #[serde(deserialize_with = "read_hash")]
    pub sth_digest: [u8; 32],
    pub verified_tally: [u32; 5],
    pub total_votes: u32,
    pub valid_votes: u32,
    pub invalid_votes: u32,
    pub seen_indices_count: u32,
    pub missing_slots: u32,
    pub invalid_presented_slots: u32,
    pub rejected_records: u32,
    #[serde(deserialize_with = "read_hash")]
    pub seen_bitmap_root: [u8; 32],
    #[serde(deserialize_with = "read_hash")]
    pub included_bitmap_root: [u8; 32],
    pub excluded_slots: u32,
    #[serde(deserialize_with = "read_hash")]
    pub input_commitment: [u8; 32],
    pub method_version: u32,
}

impl From<VerificationOutput> for JournalFields {
    fn from(output: VerificationOutput) -> Self {
        Self {
            election_id: output.election_id,
            election_config_hash: output.election_config_hash,
            bulletin_root: output.bulletin_root,
            tree_size: output.tree_size,
            total_expected: output.total_expected,
            sth_digest: output.sth_digest,
            verified_tally: output.verified_tally,
            total_votes: output.total_votes,
            valid_votes: output.valid_votes,
            invalid_votes: output.invalid_votes,
            seen_indices_count: output.seen_indices_count,
            missing_slots: output.missing_slots,
            invalid_presented_slots: output.invalid_presented_slots,
            rejected_records: output.rejected_records,
            seen_bitmap_root: output.seen_bitmap_root,
            included_bitmap_root: output.included_bitmap_root,
            excluded_slots: output.excluded_slots,
            input_commitment: output.input_commitment,
            method_version: output.method_version,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecodedJournal {
    #[serde(flatten)]
    fields: JournalFields,
    pub image_id: String,
}

fn read_uuid<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<[u8; 16], D::Error> {
    let value = String::deserialize(deserializer)?;
    if value.len() != 36
        || !value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
    {
        return Err(serde::de::Error::custom("invalid electionId"));
    }
    <[u8; 16]>::from_hex(value.replace('-', "")).map_err(serde::de::Error::custom)
}

fn read_hash<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<[u8; 32], D::Error> {
    let value = String::deserialize(deserializer)?;
    let digits = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
        .unwrap_or(&value);
    <[u8; 32]>::from_hex(digits).map_err(serde::de::Error::custom)
}

fn read_expected_journal(source: &Path) -> Result<JournalFields, ServiceError> {
    let reader: Box<dyn Read> = if source == Path::new("-") {
        Box::new(io::stdin().lock())
    } else {
        Box::new(File::open(source)?)
    };
    const LIMIT: u64 = 16 * 1024;
    let mut bytes = Vec::new();
    reader.take(LIMIT + 1).read_to_end(&mut bytes)?;
    check_size(bytes.len() as u64, LIMIT)?;
    let mut value: Value = serde_json::from_slice(&bytes).map_err(ServiceError::ExpectedJournal)?;
    if let Some(fields) = value.as_object_mut() {
        fields.remove("imageId");
    }
    serde_json::from_value(value).map_err(ServiceError::ExpectedJournal)
}

impl JournalFields {
    fn mismatches(&self, expected: &Self) -> Result<Vec<String>, ServiceError> {
        if self == expected {
            return Ok(Vec::new());
        }
        let actual = serde_json::to_value(self).map_err(ServiceError::JournalSerialize)?;
        let expected = serde_json::to_value(expected).map_err(ServiceError::JournalSerialize)?;
        let fields = actual
            .as_object()
            .ok_or(ServiceError::ReportInvariant("journal must be an object"))?;
        Ok(fields
            .iter()
            .filter(|(key, value)| expected.get(key) != Some(*value))
            .map(|(key, _)| key.clone())
            .collect())
    }
}

pub fn parse_args(args: &[&str]) -> Result<Command, String> {
    let mut iter = args.iter().copied();

    // Skip binary name if present.
    iter.next();

    let command = iter.next().ok_or_else(|| {
        "no command provided; supported commands: verify, decode-journal".to_string()
    })?;

    match command {
        "verify" | "decode-journal" => parse_receipt_command(command, iter),
        other => Err(format!(
            "unknown command `{other}`; supported commands: verify, decode-journal"
        )),
    }
}

fn print_help() {
    println!(
        r#"verifier-service - RISC Zero Receipt Verification Tool

USAGE:
    verifier-service verify [OPTIONS] <BUNDLE_PATH> <IMAGE_ID>
    verifier-service decode-journal [OPTIONS] <BUNDLE_PATH> <IMAGE_ID>

ARGS:
    <BUNDLE_PATH>    Path to receipt bundle (file, directory, or zip archive)
    <IMAGE_ID>       Expected ImageID from the deployed mapping (64 hex digits, optional 0x prefix)

OPTIONS:
    -b, --bundle <PATH>      Path to receipt bundle (alternative to positional arg)
    -i, --image-id <ID>      Expected ImageID (alternative to positional arg)
    -o, --output <PATH>      Write the command's JSON result to file
    --expected-journal <PATH> Compare the public journal with the receipt journal (use - for stdin)
    --journal-output <PATH>   Save the decoded production journal during comparison
    -q, --quiet              Suppress stdout output
    -h, --help               Print this help message

EXAMPLES:
    # Verify with explicit ImageID
    verifier-service verify /path/to/receipt.json 0x5042...4108

    # Verify using flags
    verifier-service verify --bundle /path/to/bundle.zip --image-id 0x5042...4108

    # Verify with output file
    verifier-service verify /path/to/receipt-dir 0x5042...4108 -o report.json

    # Decode the verified receipt journal through RISC Zero serde
    verifier-service decode-journal --bundle /path/to/bundle.zip --image-id 0x5042...4108 --output journal.json

EXIT CODES:
    0    Verification succeeded
    1    General error (invalid arguments, I/O error, etc.)
    2    Fake receipt classified as development evidence
    3    Verification failed (proof invalid or ImageID mismatch)
"#
    );
}

fn resolve_expected_image_id(image_id: Option<ImageId>) -> Result<ImageId, String> {
    image_id
        .ok_or_else(|| "missing expected image ID; pass --image-id from the mapping".to_string())
}

fn parse_receipt_command<'a, I>(command: &str, mut iter: I) -> Result<Command, String>
where
    I: Iterator<Item = &'a str>,
{
    let mut bundle: Option<PathBuf> = None;
    let mut image_id: Option<ImageId> = None;
    let mut output: Option<PathBuf> = None;
    let mut quiet = false;
    let mut expected_journal = None;
    let mut journal_output = None;

    while let Some(token) = iter.next() {
        match token {
            "--help" | "-h" => {
                print_help();
                std::process::exit(0);
            }
            "--bundle" | "-b" => {
                let value = iter
                    .next()
                    .ok_or_else(|| "--bundle requires a path argument".to_string())?;
                bundle = Some(PathBuf::from(value));
            }
            "--image-id" | "-i" => {
                let value = iter
                    .next()
                    .ok_or_else(|| "--image-id requires a value".to_string())?;
                image_id = Some(
                    ImageId::parse(value).map_err(|msg| format!("invalid --image-id: {msg}"))?,
                );
            }
            "--output" | "-o" => {
                let value = iter
                    .next()
                    .ok_or_else(|| "--output requires a path argument".to_string())?;
                output = Some(PathBuf::from(value));
            }
            "--expected-journal" if command == "verify" => {
                expected_journal = Some(PathBuf::from(
                    iter.next()
                        .ok_or("--expected-journal requires a path or -")?,
                ));
            }
            "--journal-output" if command == "verify" => {
                journal_output = Some(PathBuf::from(
                    iter.next().ok_or("--journal-output requires a path")?,
                ));
            }
            "--quiet" | "-q" => {
                quiet = true;
            }
            value if command == "decode-journal" && value.starts_with('-') => {
                return Err(format!("unknown decode-journal option `{value}`"));
            }
            value if value.starts_with("--") => {
                return Err(format!("unknown option `{value}`"));
            }
            value => {
                if bundle.is_none() {
                    bundle = Some(PathBuf::from(value));
                } else if image_id.is_none() {
                    image_id = Some(
                        ImageId::parse(value).map_err(|msg| format!("invalid image ID: {msg}"))?,
                    );
                } else {
                    return Err(format!("unexpected argument `{value}`"));
                }
            }
        }
    }

    let bundle_path = bundle.ok_or_else(|| {
        "missing bundle path; pass --bundle <path> or provide it as the first positional argument"
            .to_string()
    })?;

    let image_id = resolve_expected_image_id(image_id)?;

    if command == "decode-journal" {
        return Ok(Command::DecodeJournal(DecodeJournalCommand {
            bundle_path,
            image_id,
            output_path: output,
            quiet,
        }));
    }
    if journal_output.is_some() && expected_journal.is_none() {
        return Err("--journal-output requires --expected-journal".to_owned());
    }
    Ok(Command::Verify(VerifyCommand {
        expected_journal,
        journal_output,
        bundle_path,
        image_id,
        output_path: output,
        quiet,
    }))
}

pub fn verify_receipt(receipt: &Receipt, image_id: &ImageId) -> Result<(), Risc0VerificationError> {
    receipt.verify(image_id.digest())
}

pub fn verify_bundle(command: &VerifyCommand) -> Result<VerificationReport, ServiceError> {
    let receipt_path = resolve_receipt_path(&command.bundle_path)?;
    let loaded = load_receipt_from_file(&receipt_path)?;

    verify_loaded_receipt(command, &loaded)
}

fn verify_loaded_receipt(
    command: &VerifyCommand,
    loaded: &LoadedReceipt,
) -> Result<VerificationReport, ServiceError> {
    let dev_mode = matches!(loaded.receipt.inner, InnerReceipt::Fake(_));
    let started = Instant::now();

    let mut status = VerificationStatus::Success;
    let mut errors: Vec<String> = Vec::new();

    // Check if receipt JSON's image_id matches expected (Priority 1 fix)
    if let Some(ref receipt_image_id) = loaded.image_id {
        if receipt_image_id != &command.image_id.normalized {
            status = VerificationStatus::Failed;
            errors.push(format!(
                "receipt metadata image_id mismatch: expected {}, got {}",
                command.image_id.normalized, receipt_image_id
            ));
        }
    } else {
        // The report uses this diagnostic when image_id is absent or has a non-string JSON value.
        errors.push("receipt metadata missing image_id field".to_string());
        if !dev_mode {
            // Missing image_id is a hard failure in non-dev mode
            status = VerificationStatus::Failed;
        }
    }

    // Verify the RISC Zero receipt if metadata validation permits it.
    if status == VerificationStatus::Success {
        match verify_receipt(&loaded.receipt, &command.image_id) {
            Ok(_) => {
                if dev_mode {
                    status = VerificationStatus::DevMode;
                }
            }
            Err(err) => {
                errors.push(err.to_string());
                if dev_mode && matches!(err, Risc0VerificationError::InvalidProof) {
                    status = VerificationStatus::DevMode;
                } else {
                    status = VerificationStatus::Failed;
                }
            }
        }
    }

    if let Some(path) = &command.expected_journal {
        let expected = read_expected_journal(path)?;
        if status != VerificationStatus::Failed {
            match decode_guest_fields(loaded) {
                Ok(fields) => {
                    let mismatches = fields.mismatches(&expected)?;
                    if let (VerificationStatus::Success, Some(path)) =
                        (status, &command.journal_output)
                    {
                        write_decoded_journal(path, &with_image_id(fields, loaded)?)?;
                    }
                    if !mismatches.is_empty() {
                        status = VerificationStatus::Failed;
                        errors.extend(
                            mismatches
                                .into_iter()
                                .map(|field| format!("Receipt journal mismatch: {field}")),
                        );
                    }
                }
                Err(error) => {
                    status = VerificationStatus::Failed;
                    errors.push(error.to_string());
                }
            }
        }
    }

    let timestamp = OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string());
    let duration_ms = started.elapsed().as_millis();

    let common = VerificationReportCommon {
        verifier_version: VERSION.to_string(),
        verified_at: timestamp,
        duration_ms,
        expected_image_id: command.image_id.normalized.clone(),
        // Use filename only to avoid leaking internal paths (Priority 2 security fix)
        bundle_path: command
            .bundle_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("unknown")
            .to_string(),
        receipt_path: loaded
            .source_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("unknown")
            .to_string(),
    };

    match status {
        VerificationStatus::Success => {
            let receipt_image_id = loaded
                .image_id
                .clone()
                .ok_or(ServiceError::ReportInvariant(
                    "success reports require receipt_image_id",
                ))?;
            VerificationReport::success(common, receipt_image_id)
        }
        VerificationStatus::DevMode => {
            VerificationReport::dev_mode(common, loaded.image_id.clone(), errors)
        }
        VerificationStatus::Failed => {
            VerificationReport::failed(common, loaded.image_id.clone(), dev_mode, errors)
        }
    }
}

pub fn decode_bundle_journal(
    command: &DecodeJournalCommand,
) -> Result<DecodedJournal, ServiceError> {
    let receipt_path = resolve_receipt_path(&command.bundle_path)?;
    let loaded = load_receipt_from_file(&receipt_path)?;
    let report = verify_loaded_receipt(
        &VerifyCommand {
            expected_journal: None,
            journal_output: None,
            bundle_path: command.bundle_path.clone(),
            image_id: command.image_id.clone(),
            output_path: None,
            quiet: true,
        },
        &loaded,
    )?;
    if report.status() != VerificationStatus::Success {
        return Err(ServiceError::VerificationDidNotSucceed(Box::new(report)));
    }

    decode_loaded_journal(&loaded)
}

fn decode_loaded_journal(loaded: &LoadedReceipt) -> Result<DecodedJournal, ServiceError> {
    with_image_id(decode_guest_fields(loaded)?, loaded)
}

fn with_image_id(
    fields: JournalFields,
    loaded: &LoadedReceipt,
) -> Result<DecodedJournal, ServiceError> {
    let image_id = loaded
        .image_id
        .clone()
        .ok_or(ServiceError::ReceiptImageIdMissing)?;
    Ok(DecodedJournal { fields, image_id })
}

fn decode_guest_fields(loaded: &LoadedReceipt) -> Result<JournalFields, ServiceError> {
    let bytes = &loaded.receipt.journal.bytes;
    if !bytes.len().is_multiple_of(size_of::<u32>()) {
        return Err(ServiceError::JournalDecode(
            "incomplete journal word".into(),
        ));
    }
    let output: VerificationOutput = loaded
        .receipt
        .journal
        .decode()
        .map_err(|error| ServiceError::JournalDecode(error.to_string()))?;
    // RISC Zero serde can consume a prefix. The current method commits exactly one output.
    let encoded = risc0_zkvm::serde::to_vec(&output)
        .map_err(|error| ServiceError::JournalDecode(error.to_string()))?;
    if !encoded
        .into_iter()
        .flat_map(u32::to_le_bytes)
        .eq(bytes.iter().copied())
    {
        return Err(ServiceError::JournalDecode(
            "unexpected journal encoding".into(),
        ));
    }
    if output.method_version != CURRENT_METHOD_VERSION {
        return Err(ServiceError::JournalDecode(format!(
            "unsupported method version: expected {CURRENT_METHOD_VERSION}, got {}",
            output.method_version
        )));
    }
    Ok(output.into())
}

pub fn serialize_decoded_journal(journal: &DecodedJournal) -> Result<String, ServiceError> {
    serde_json::to_string_pretty(journal).map_err(ServiceError::JournalSerialize)
}

pub fn write_decoded_journal(path: &Path, journal: &DecodedJournal) -> Result<(), ServiceError> {
    let mut file = File::create(path)?;
    let json = serialize_decoded_journal(journal)?;
    file.write_all(json.as_bytes())?;
    file.write_all(b"\n")?;
    Ok(())
}

pub fn write_report(path: &Path, report: &VerificationReport) -> Result<(), ServiceError> {
    let mut file = File::create(path)?;
    let json = serde_json::to_string_pretty(report).map_err(ServiceError::ReportSerialize)?;
    file.write_all(json.as_bytes())?;
    file.write_all(b"\n")?;
    Ok(())
}

pub fn serialize_report(report: &VerificationReport) -> Result<String, ServiceError> {
    serde_json::to_string_pretty(report).map_err(ServiceError::ReportSerialize)
}

fn resolve_receipt_path(bundle_path: &Path) -> Result<PathBuf, ServiceError> {
    let metadata = match fs::metadata(bundle_path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Err(ServiceError::BundleNotFound(bundle_path.to_path_buf()))
        }
        Err(err) => return Err(ServiceError::Io(err)),
    };

    if metadata.is_file() {
        return Ok(bundle_path.to_path_buf());
    }

    if metadata.is_dir() {
        let mut first: Option<PathBuf> = None;
        for entry in fs::read_dir(bundle_path)? {
            let path = entry?.path();
            if fs::metadata(&path)?.is_file()
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| {
                        let name = name.to_ascii_lowercase();
                        name == "receipt.json" || name.ends_with("-receipt.json")
                    })
                && first.as_ref().is_none_or(|current| path < *current)
            {
                first = Some(path);
            }
        }
        if let Some(path) = first {
            return Ok(path);
        }
        return Err(ServiceError::ReceiptFileNotFound(bundle_path.to_path_buf()));
    }

    Err(ServiceError::ReceiptFileNotFound(bundle_path.to_path_buf()))
}

struct LoadedReceipt {
    receipt: Receipt,
    image_id: Option<String>,
    source_path: PathBuf,
}

const RECEIPT_BYTES: u64 = 64 * 1024 * 1024;
const ARCHIVE_BYTES: u64 = 256 * 1024 * 1024;
const ARCHIVE_ENTRIES: usize = 10_000;

fn load_receipt_from_file(path: &Path) -> Result<LoadedReceipt, ServiceError> {
    load_bounded_receipt(path, RECEIPT_BYTES, ARCHIVE_BYTES, ARCHIVE_ENTRIES)
}

fn check_size(actual: u64, limit: u64) -> io::Result<()> {
    if actual > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("input exceeds {limit} byte limit"),
        ));
    }
    Ok(())
}

fn read_receipt(
    reader: impl Read,
    path: PathBuf,
    limit: u64,
) -> Result<LoadedReceipt, ServiceError> {
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes)?;
    check_size(bytes.len() as u64, limit)?;
    let raw: Value =
        serde_json::from_slice(&bytes).map_err(|source| ServiceError::ReceiptParse {
            path: path.clone(),
            source,
        })?;
    parse_loaded_receipt(raw, path)
}

fn load_bounded_receipt(
    path: &Path,
    receipt_limit: u64,
    archive_limit: u64,
    entry_limit: usize,
) -> Result<LoadedReceipt, ServiceError> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        check_size(size, receipt_limit)?;
        return read_receipt(file, path.into(), receipt_limit);
    }

    check_size(size, archive_limit)?;
    let archive_error = |source| ServiceError::BundleArchive {
        path: path.into(),
        source,
    };
    let mut archive =
        ZipIterable::try_new(file.try_clone()?, Default::default()).map_err(archive_error)?;
    if archive.len() > entry_limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("archive exceeds {entry_limit} entries"),
        )
        .into());
    }
    for entry in archive.files().map_err(archive_error)? {
        let entry = entry.map_err(archive_error)?;
        let name = entry.name().map_err(archive_error)?;
        if name.to_ascii_lowercase().ends_with("receipt.json") {
            check_size(entry.size(), receipt_limit)?;
            let source = path.join(name.as_ref());
            let reader = entry
                .with_reader(&mut file, Default::default())
                .map_err(archive_error)?;
            return read_receipt(reader, source, receipt_limit);
        }
    }
    Err(ServiceError::ReceiptFileNotFound(path.into()))
}

fn parse_loaded_receipt(
    mut raw: Value,
    source_path: PathBuf,
) -> Result<LoadedReceipt, ServiceError> {
    let image_id = raw
        .get("image_id")
        .and_then(Value::as_str)
        .map(normalize_hex_string);
    // Prefer a complete raw receipt when a sender also supplied envelope metadata.
    if let Ok(receipt) = Receipt::deserialize(&raw) {
        return Ok(LoadedReceipt {
            receipt,
            image_id,
            source_path,
        });
    }
    let nested = raw
        .as_object_mut()
        .and_then(|obj| obj.remove("receipt"))
        .ok_or_else(|| ServiceError::ReceiptMissing(source_path.clone()))?;
    let receipt = serde_json::from_value(nested).map_err(|source| ServiceError::ReceiptParse {
        path: source_path.clone(),
        source,
    })?;
    Ok(LoadedReceipt {
        receipt,
        image_id,
        source_path,
    })
}

impl ImageId {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("expected non-empty value".to_string());
        }

        let hex = trimmed.strip_prefix("0x").unwrap_or(trimmed);

        if hex.len() != 64 {
            return Err(format!("expected 64 hex characters, got {}", hex.len()));
        }

        let digest = Digest::from_hex(hex).map_err(|err| err.to_string())?;
        Ok(Self {
            normalized: format!("0x{}", hex.to_lowercase()),
            digest,
        })
    }

    pub fn digest(&self) -> Digest {
        self.digest
    }
}

fn normalize_hex_string(value: &str) -> String {
    let trimmed = value.trim();
    let hex = trimmed.strip_prefix("0x").unwrap_or(trimmed);
    format!("0x{}", hex.to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use risc0_zkvm::{
        sha::Digest as ShaDigest, FakeReceipt, InnerReceipt, MaybePruned, Receipt as ZkReceipt,
        ReceiptClaim,
    };
    use serde_json::json;
    use std::sync::{Mutex, MutexGuard, OnceLock};
    use tempfile::tempdir;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    #[test]
    fn parse_verify_command_requires_bundle_path() {
        let args = ["verifier-service", "verify", "--image-id", SAMPLE_IMAGE_ID];
        let parse_result = parse_args(&args);

        assert!(
            parse_result.is_err(),
            "expected missing bundle path to produce an error"
        );
    }

    #[test]
    fn parse_verify_command_requires_image_id_when_not_provided() {
        let args = ["verifier-service", "verify", "/tmp/bundle.json"];

        let parse_result = parse_args(&args);
        assert!(
            parse_result.is_err(),
            "expected missing image ID to produce an error without an argument"
        );
    }

    #[test]
    fn parse_verify_command_supports_flags() {
        let args = [
            "verifier-service",
            "verify",
            "--bundle",
            "/tmp/bundle",
            "--image-id",
            SAMPLE_IMAGE_ID,
            "--output",
            "/tmp/report.json",
            "--quiet",
        ];

        let command = parse_args(&args).expect("parse should succeed");

        match command {
            Command::Verify(cmd) => {
                assert_eq!(cmd.bundle_path, PathBuf::from("/tmp/bundle"));
                assert_eq!(cmd.image_id.normalized, SAMPLE_IMAGE_ID);
                assert_eq!(cmd.output_path, Some(PathBuf::from("/tmp/report.json")));
                assert!(cmd.quiet);
            }
            Command::DecodeJournal(_) => panic!("expected verify command"),
        }
    }

    #[test]
    fn parse_decode_journal_command_supports_bounded_output() {
        let args = [
            "verifier-service",
            "decode-journal",
            "--bundle",
            "/tmp/bundle.zip",
            "--image-id",
            SAMPLE_IMAGE_ID,
            "--output",
            "/tmp/journal.json",
            "--quiet",
        ];

        let command = parse_args(&args).expect("decode-journal command should parse");

        match command {
            Command::DecodeJournal(command) => {
                assert_eq!(command.bundle_path, PathBuf::from("/tmp/bundle.zip"));
                assert_eq!(command.image_id.normalized, SAMPLE_IMAGE_ID);
                assert_eq!(
                    command.output_path,
                    Some(PathBuf::from("/tmp/journal.json"))
                );
                assert!(command.quiet);
            }
            Command::Verify(_) => panic!("expected decode-journal command"),
        }
    }

    #[test]
    fn decode_bundle_journal_projects_actual_risc0_serde() {
        let dir = tempdir().expect("temp dir");
        let target = dir.path().join("receipt.json");
        let expected = current_verification_output();
        let receipt_json = build_fake_receipt_json_with_output(SAMPLE_IMAGE_ID, &expected);
        write_receipt_json(&target, &receipt_json);

        let loaded = load_receipt_from_file(&target).expect("fake receipt should load");
        let decoded =
            decode_loaded_journal(&loaded).expect("current receipt journal should decode");

        assert_eq!(decoded.fields.election_id, expected.election_id);
        assert_eq!(decoded.fields.verified_tally, expected.verified_tally);
        assert_eq!(decoded.fields.method_version, CURRENT_METHOD_VERSION);
        assert_eq!(decoded.image_id, SAMPLE_IMAGE_ID);
    }

    fn host_sentinel() -> Value {
        serde_json::from_str(include_str!(
            "../../zkvm/contract-core/testdata/current-journal-host-json-sentinel.json"
        ))
        .unwrap()
    }

    fn stored_journal(mut fields: Value, prefix: &str, uppercase: bool) -> Value {
        fields.as_object_mut().unwrap().remove("imageId");
        for (key, field) in fields.as_object_mut().unwrap() {
            if key == "verifiedTally" || !field.is_array() {
                continue;
            }
            let bytes: Vec<u8> = serde_json::from_value(field.clone()).unwrap();
            let digits = if uppercase {
                hex::encode_upper(bytes)
            } else {
                hex::encode(bytes)
            };
            *field = if key == "electionId" {
                json!(format!(
                    "{}-{}-{}-{}-{}",
                    &digits[..8],
                    &digits[8..12],
                    &digits[12..16],
                    &digits[16..20],
                    &digits[20..]
                ))
            } else {
                json!(format!("{prefix}{digits}"))
            };
        }
        fields
    }

    #[test]
    fn development_receipt_binds_the_ordered_tally_and_accepts_equivalent_journal_encodings() {
        let dir = tempdir().unwrap();
        let command = VerifyCommand {
            bundle_path: dir.path().join("receipt.json"),
            expected_journal: Some(dir.path().join("journal.json")),
            journal_output: None,
            image_id: ImageId::parse(SAMPLE_IMAGE_ID).unwrap(),
            output_path: None,
            quiet: true,
        };
        let journal_path = command.expected_journal.as_ref().unwrap();
        let fixture: Value =
            serde_json::from_str(include_str!("../testdata/current-development-receipt.json"))
                .unwrap();
        write_receipt_json(
            &command.bundle_path,
            &json!({"receipt": fixture, "image_id": SAMPLE_IMAGE_ID}),
        );
        let loaded = load_receipt_from_file(&command.bundle_path).unwrap();
        let mut guest: VerificationOutput = loaded.receipt.journal.decode().unwrap();
        let mut host = host_sentinel();
        for hash in [guest.election_config_hash, [0xab; 32]] {
            guest.election_config_hash = hash;
            host["electionConfigHash"] = json!(hash);
            write_receipt_json(
                &command.bundle_path,
                &build_fake_receipt_json_with_output(SAMPLE_IMAGE_ID, &guest),
            );
            for prefix in ["", "0x", "0X"] {
                for uppercase in [false, true] {
                    let mut stored = stored_journal(host.clone(), prefix, uppercase);
                    if uppercase {
                        stored["imageId"] = json!(format!("0x{}", "cd".repeat(32)));
                    }
                    write_receipt_json(journal_path, &stored);
                    assert_eq!(
                        verify_bundle(&command).unwrap().status(),
                        VerificationStatus::DevMode
                    );
                }
            }
        }
        let mut stored = stored_journal(host, "", false);
        stored["verifiedTally"] = json!([0, 2, 1, 1, 1]);
        write_receipt_json(journal_path, &stored);
        let report = verify_bundle(&command).unwrap();
        assert_eq!(report.status(), VerificationStatus::Failed);
        assert!(report.dev_mode_receipt());
        assert!(report
            .errors()
            .iter()
            .any(|error| error == "Receipt journal mismatch: verifiedTally"));
    }

    #[test]
    fn undecodable_receipt_journals_produce_failed_reports() {
        let dir = tempdir().unwrap();
        let journal_path = dir.path().join("journal.json");
        write_receipt_json(&journal_path, &stored_journal(host_sentinel(), "0x", false));
        let command = VerifyCommand {
            bundle_path: dir.path().join("receipt.json"),
            expected_journal: Some(journal_path),
            journal_output: None,
            image_id: ImageId::parse(SAMPLE_IMAGE_ID).unwrap(),
            output_path: None,
            quiet: true,
        };
        let mut wrong_method = current_verification_output();
        wrong_method.method_version -= 1;
        for receipt in [
            build_fake_receipt_json(SAMPLE_IMAGE_ID),
            build_fake_receipt_json_with_output(SAMPLE_IMAGE_ID, &wrong_method),
        ] {
            write_receipt_json(&command.bundle_path, &receipt);
            let report = verify_bundle(&command).unwrap();
            assert_eq!(report.status(), VerificationStatus::Failed);
            assert!(report
                .errors()
                .iter()
                .any(|error| error.contains("failed to decode")));
        }
    }

    #[test]
    fn decode_bundle_journal_refuses_a_non_current_method() {
        let dir = tempdir().expect("temp dir");
        let target = dir.path().join("receipt.json");
        let mut output = current_verification_output();
        output.method_version = CURRENT_METHOD_VERSION - 1;
        write_receipt_json(
            &target,
            &build_fake_receipt_json_with_output(SAMPLE_IMAGE_ID, &output),
        );

        let loaded = load_receipt_from_file(&target).expect("fake receipt should load");
        let result = decode_loaded_journal(&loaded);

        assert!(matches!(
            result,
            Err(ServiceError::JournalDecode(message))
                if message.contains("unsupported method version")
        ));
    }

    #[test]
    fn decode_bundle_journal_refuses_an_unverified_receipt() {
        let dir = tempdir().expect("temp dir");
        let target = dir.path().join("receipt.json");
        let receipt_json =
            build_fake_receipt_json_with_output(SAMPLE_IMAGE_ID, &current_verification_output());
        write_receipt_json(&target, &receipt_json);

        let result = decode_bundle_journal(&DecodeJournalCommand {
            bundle_path: target,
            image_id: ImageId::parse(SAMPLE_IMAGE_ID).expect("valid ImageID"),
            output_path: None,
            quiet: true,
        });

        assert!(matches!(
            result,
            Err(ServiceError::VerificationDidNotSucceed(report))
                if report.status() == VerificationStatus::DevMode
        ));
    }

    #[test]
    fn verify_receipt_rejects_fake_receipts_in_production_mode() {
        let _env_lock = lock_env();
        let _guard = EnvGuard::new(&["RISC0_DEV_MODE"]);

        let claim = ReceiptClaim::ok(ShaDigest::ZERO, Vec::<u8>::new());
        let fake = FakeReceipt::new(MaybePruned::Value(claim));
        let receipt = ZkReceipt::new(InnerReceipt::Fake(fake), vec![]);

        let image_id = ImageId::parse(SAMPLE_IMAGE_ID).expect("valid image id");
        let result = verify_receipt(&receipt, &image_id);

        assert!(
            matches!(result, Err(Risc0VerificationError::InvalidProof)),
            "fake receipts should fail verification"
        );
    }

    #[test]
    #[cfg(feature = "production")]
    fn production_feature_rejects_risc0_dev_mode_env() {
        let _env_lock = lock_env();
        let _guard = EnvGuard::new(&["RISC0_DEV_MODE"]);
        unsafe {
            std::env::set_var("RISC0_DEV_MODE", "1");
        }

        let result = std::panic::catch_unwind(|| {
            #[allow(deprecated)]
            {
                let _ = risc0_zkvm::is_dev_mode();
            }
        });

        assert!(
            result.is_err(),
            "production verifier builds must reject inherited RISC0_DEV_MODE"
        );
    }

    #[test]
    fn verify_bundle_reports_dev_mode_with_fixture_receipt() {
        let dir = tempdir().expect("temp dir");
        let target = dir.path().join("valid-receipt.json");
        let receipt_json = build_fake_receipt_json(SAMPLE_IMAGE_ID);
        write_receipt_json(&target, &receipt_json);

        let command = VerifyCommand {
            expected_journal: None,
            journal_output: None,
            bundle_path: dir.path().to_path_buf(),
            image_id: ImageId::parse(SAMPLE_IMAGE_ID).expect("image"),
            output_path: None,
            quiet: true,
        };

        let report = verify_bundle(&command).expect("verification should succeed");
        assert_eq!(report.status(), VerificationStatus::DevMode);
        assert_eq!(
            serde_json::to_value(&report).unwrap()["expected_image_id"],
            SAMPLE_IMAGE_ID
        );
        assert!(
            report
                .errors()
                .iter()
                .any(|e| e.to_lowercase().contains("proof")),
            "expected proof error in dev mode, got: {:?}",
            report.errors()
        );
        assert_eq!(report.receipt_image_id(), Some(SAMPLE_IMAGE_ID));
        assert!(report.dev_mode_receipt());
    }

    #[test]
    fn receipt_reader_enforces_file_archive_entry_and_expansion_limits() {
        let dir = tempdir().unwrap();
        let envelope = build_fake_receipt_json(SAMPLE_IMAGE_ID);
        let raw = serde_json::to_vec(&envelope["receipt"]).unwrap();
        let path = dir.path().join("receipt.json");
        fs::write(&path, &raw).unwrap();
        let length = raw.len() as u64;
        assert!(load_bounded_receipt(&path, length, 0, 0).is_ok());
        assert!(load_bounded_receipt(&path, length - 1, 0, 0).is_err());
        assert!(read_receipt(raw.as_slice(), path.clone(), length - 1).is_err());
        let archive = dir.path().join("bundle.zip");
        let mut zip = ZipWriter::new(File::create(&archive).unwrap());
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("receipt.json", opts).unwrap();
        zip.write_all(&raw).unwrap();
        zip.start_file("notes", opts).unwrap();
        zip.finish().unwrap();
        let size = fs::metadata(&archive).unwrap().len();
        assert!(load_bounded_receipt(&archive, length, size, 2).is_ok());
        for (bytes, archive_bytes, entries) in [
            (length - 1, size, 2),
            (length, size - 1, 2),
            (length, size, 1),
        ] {
            assert!(load_bounded_receipt(&archive, bytes, archive_bytes, entries).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn directory_discovery_propagates_metadata_errors() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("receipt.json"), "{}").unwrap();
        std::os::unix::fs::symlink("missing", dir.path().join("dangling-receipt.json")).unwrap();
        assert!(matches!(
            resolve_receipt_path(dir.path()),
            Err(ServiceError::Io(_))
        ));
    }

    #[test]
    fn verify_bundle_reports_dev_mode_with_zip_archive() {
        let dir = tempdir().expect("temp dir");
        let receipt_json = build_fake_receipt_json(SAMPLE_IMAGE_ID);
        let zip_path = dir.path().join("bundle.zip");
        let file = File::create(&zip_path).expect("create zip bundle");
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let receipt_content = serialize_receipt_json(&receipt_json);
        zip.start_file("receipt.json", options)
            .expect("start receipt entry");
        zip.write_all(receipt_content.as_bytes())
            .expect("write receipt entry");

        zip.start_file("metadata.json", options)
            .expect("start metadata entry");
        zip.write_all(b"{}\n").expect("write metadata entry");
        zip.finish().expect("finish zip bundle");

        let command = VerifyCommand {
            expected_journal: None,
            journal_output: None,
            bundle_path: zip_path,
            image_id: ImageId::parse(SAMPLE_IMAGE_ID).expect("image"),
            output_path: None,
            quiet: true,
        };

        let report = verify_bundle(&command).expect("verification should succeed");
        assert_eq!(report.status(), VerificationStatus::DevMode);
        assert_eq!(
            serde_json::to_value(&report).unwrap()["receipt_path"],
            "receipt.json"
        );
        assert!(
            report
                .errors()
                .iter()
                .any(|e| e.to_lowercase().contains("proof")),
            "expected proof error in dev mode, got: {:?}",
            report.errors()
        );
        assert!(report.dev_mode_receipt());
    }

    #[test]
    fn verify_bundle_rejects_mismatched_image_id() {
        let valid_fixture = build_fake_receipt_json(SAMPLE_IMAGE_ID);
        // Modify receipt to have a different image_id
        let wrong_image_id = "0x0000000000000000000000000000000000000000000000000000000000000000";
        let tampered = modify_receipt_image_id(&valid_fixture, wrong_image_id)
            .expect("tampered fixture should be generated");

        let dir = tempdir().expect("temp dir");
        let target = dir.path().join("wrong-imageid-receipt.json");
        fs::write(&target, tampered).expect("write tampered receipt");

        let command = VerifyCommand {
            expected_journal: None,
            journal_output: None,
            bundle_path: dir.path().to_path_buf(),
            image_id: ImageId::parse(SAMPLE_IMAGE_ID).expect("image"),
            output_path: None,
            quiet: true,
        };

        let report = verify_bundle(&command).expect("verification should complete");

        assert_eq!(report.status(), VerificationStatus::Failed);
        assert!(
            report
                .errors()
                .iter()
                .any(|e| e.contains("image_id mismatch")),
            "expected image_id mismatch error, got: {:?}",
            report.errors()
        );
        assert_eq!(report.receipt_image_id(), Some(wrong_image_id));
    }

    #[test]
    fn verify_bundle_reports_dev_mode_when_image_id_missing() {
        let valid_fixture = build_fake_receipt_json(SAMPLE_IMAGE_ID);
        // Remove image_id field from receipt
        let tampered =
            remove_receipt_image_id(&valid_fixture).expect("tampered fixture should be generated");

        let dir = tempdir().expect("temp dir");
        let target = dir.path().join("no-imageid-receipt.json");
        fs::write(&target, tampered).expect("write tampered receipt");

        let command = VerifyCommand {
            expected_journal: None,
            journal_output: None,
            bundle_path: dir.path().to_path_buf(),
            image_id: ImageId::parse(SAMPLE_IMAGE_ID).expect("image"),
            output_path: None,
            quiet: true,
        };

        let report = verify_bundle(&command).expect("verification should complete");

        assert_eq!(report.status(), VerificationStatus::DevMode);
        assert!(
            report
                .errors()
                .iter()
                .any(|e| e.contains("missing image_id")),
            "expected missing image_id error, got: {:?}",
            report.errors()
        );
        assert_eq!(report.receipt_image_id(), None);
        assert!(report.dev_mode_receipt());
    }

    #[test]
    fn failed_report_requires_nonempty_errors() {
        let report = VerificationReport::failed(
            sentinel_report_common(),
            Some(SAMPLE_IMAGE_ID.to_string()),
            false,
            Vec::new(),
        );

        assert!(
            report.is_err(),
            "failed reports must carry at least one error"
        );
    }

    #[test]
    fn deterministic_report_sentinels_match_current_json() {
        let reports = [
            (
                "current-verifier-report-success.json",
                VerificationReport::success(sentinel_report_common(), SAMPLE_IMAGE_ID.to_string())
                    .expect("coherent success sentinel"),
            ),
            (
                "current-verifier-report-dev-mode.json",
                VerificationReport::dev_mode(
                    sentinel_report_common(),
                    Some(SAMPLE_IMAGE_ID.to_string()),
                    vec!["development receipt rejected".to_string()],
                )
                .expect("coherent dev-mode sentinel"),
            ),
            (
                "current-verifier-report-failed.json",
                VerificationReport::failed(
                    sentinel_report_common(),
                    Some(
                        "0x0000000000000000000000000000000000000000000000000000000000000000"
                            .to_string(),
                    ),
                    false,
                    vec!["receipt metadata image_id mismatch".to_string()],
                )
                .expect("coherent failed sentinel"),
            ),
        ];
        let testdata = Path::new(env!("CARGO_MANIFEST_DIR")).join("testdata");

        for (file_name, report) in reports {
            let expected_json = fs::read_to_string(testdata.join(file_name))
                .unwrap_or_else(|error| panic!("read {file_name}: {error}"));
            let expected: Value = serde_json::from_str(&expected_json)
                .unwrap_or_else(|error| panic!("parse {file_name}: {error}"));
            let actual: Value = serde_json::from_str(
                &serialize_report(&report).expect("serialize report sentinel"),
            )
            .expect("parse emitted report sentinel");
            assert_eq!(
                actual, expected,
                "stale verifier report sentinel: {file_name}"
            );
        }
    }

    fn sentinel_report_common() -> VerificationReportCommon {
        VerificationReportCommon {
            verifier_version: VERSION.to_string(),
            verified_at: "2026-08-11T09:10:11.123456789Z".to_string(),
            duration_ms: 42,
            expected_image_id: SAMPLE_IMAGE_ID.to_string(),
            bundle_path: "bundle.zip".to_string(),
            receipt_path: "receipt.json".to_string(),
        }
    }

    const SAMPLE_IMAGE_ID: &str =
        "0x98465a16a6776bd5fc35299e06dfea5886f87d2f94aac5fd79353af50caa01f4";

    fn build_fake_receipt_json(image_id: &str) -> Value {
        let journal = vec![1, 2, 3];
        let claim = ReceiptClaim::ok(ShaDigest::ZERO, journal.clone());
        let fake = FakeReceipt::new(MaybePruned::Value(claim));
        let receipt = ZkReceipt::new(InnerReceipt::Fake(fake), journal);
        json!({
            "receipt": receipt,
            "image_id": image_id,
        })
    }

    fn current_verification_output() -> contract_core::VerificationOutput {
        contract_core::VerificationOutput {
            election_id: [1; 16],
            election_config_hash: [2; 32],
            bulletin_root: [3; 32],
            tree_size: 5,
            total_expected: 5,
            sth_digest: [4; 32],
            verified_tally: [1, 1, 1, 1, 1],
            total_votes: 5,
            valid_votes: 5,
            invalid_votes: 0,
            seen_indices_count: 5,
            missing_slots: 0,
            invalid_presented_slots: 0,
            rejected_records: 0,
            seen_bitmap_root: [5; 32],
            included_bitmap_root: [6; 32],
            excluded_slots: 0,
            input_commitment: [7; 32],
            method_version: contract_core::CURRENT_METHOD_VERSION,
        }
    }

    fn build_fake_receipt_json_with_output(
        image_id: &str,
        output: &contract_core::VerificationOutput,
    ) -> Value {
        let encoded_words = risc0_zkvm::serde::to_vec(output).expect("encode current journal");
        let journal = encoded_words
            .iter()
            .flat_map(|word| word.to_le_bytes())
            .collect::<Vec<_>>();
        let claim = ReceiptClaim::ok(ShaDigest::ZERO, journal.clone());
        let fake = FakeReceipt::new(MaybePruned::Value(claim));
        let receipt = ZkReceipt::new(InnerReceipt::Fake(fake), journal);
        json!({
            "receipt": receipt,
            "image_id": image_id,
        })
    }

    fn serialize_receipt_json(receipt_json: &Value) -> String {
        serde_json::to_string(receipt_json).expect("serialize receipt json")
    }

    fn write_receipt_json(path: &Path, receipt_json: &Value) {
        let content = serialize_receipt_json(receipt_json);
        fs::write(path, content).expect("write receipt json");
    }

    fn lock_env() -> MutexGuard<'static, ()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
            .lock()
            .expect("env lock poisoned")
    }

    struct EnvGuard {
        keys: Vec<&'static str>,
        originals: Vec<Option<String>>,
    }

    impl EnvGuard {
        fn new(keys: &[&'static str]) -> Self {
            let originals = keys
                .iter()
                .map(|key| std::env::var(key).ok())
                .collect::<Vec<_>>();

            for key in keys {
                unsafe {
                    std::env::remove_var(key);
                }
            }

            Self {
                keys: keys.to_vec(),
                originals,
            }
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (key, original) in self.keys.iter().zip(self.originals.iter()) {
                match original {
                    Some(value) => unsafe {
                        std::env::set_var(key, value);
                    },
                    None => unsafe {
                        std::env::remove_var(key);
                    },
                }
            }
        }
    }

    fn modify_receipt_image_id(
        receipt_json: &Value,
        new_image_id: &str,
    ) -> Result<String, ServiceError> {
        let mut json = receipt_json.clone();

        // Modify the top-level image_id field
        if let Some(obj) = json.as_object_mut() {
            obj.insert(
                "image_id".to_string(),
                Value::String(new_image_id.to_string()),
            );
        }

        serde_json::to_string(&json).map_err(ServiceError::ReportSerialize)
    }

    fn remove_receipt_image_id(receipt_json: &Value) -> Result<String, ServiceError> {
        let mut json = receipt_json.clone();

        // Remove the top-level image_id field
        if let Some(obj) = json.as_object_mut() {
            obj.remove("image_id");
        }

        serde_json::to_string(&json).map_err(ServiceError::ReportSerialize)
    }
}
