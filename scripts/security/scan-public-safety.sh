#!/usr/bin/env bash
set -euo pipefail
IFS=$'\n\t'

usage() {
  cat <<'EOF'
Usage:
  scripts/security/scan-public-safety.sh --staged
  scripts/security/scan-public-safety.sh --all
  scripts/security/scan-public-safety.sh --root <dir> --all
  scripts/security/scan-public-safety.sh --files <file>...

Scans text files for high-confidence secrets and publishable-repo safety leaks.
The report intentionally prints rule IDs only, not matched values.
EOF
}

mode="staged"
explicit_files=()
scan_root=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root)
      if [ "$#" -lt 2 ]; then
        echo "--root requires a directory." >&2
        usage >&2
        exit 2
      fi
      scan_root="$2"
      shift 2
      ;;
    --staged)
      mode="staged"
      shift
      ;;
    --all)
      mode="all"
      shift
      ;;
    --files)
      mode="files"
      shift
      while [ "$#" -gt 0 ]; do
        explicit_files+=("$1")
        shift
      done
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -n "$scan_root" ]; then
  if [ ! -d "$scan_root" ]; then
    echo "--root directory does not exist: $scan_root" >&2
    exit 2
  fi
  repo_root="$(cd "$scan_root" && pwd)"
  is_git_repo=false
elif repo_root="$(git rev-parse --show-toplevel 2>/dev/null)"; then
  is_git_repo=true
else
  repo_root="$(pwd)"
  is_git_repo=false
fi
cd "$repo_root"

is_generated_public_snapshot=false
if [ -f ".public-repository" ]; then
  is_generated_public_snapshot=true
fi

should_skip_path() {
  local path="$1"
  case "$path" in
    .git/*|node_modules/*|*/node_modules/*|.next/*|out/*|dist/*|build/*|coverage/*|.nyc_output/*)
      return 0
      ;;
    zkvm/target/*|verifier-service/target/*|test-results/*|playwright-report/*)
      return 0
      ;;
    infra/terraform/*/evidence/*)
      return 0
      ;;
    .tmp/*|.temp/*|.verifier-bundles/*|.amplify/*)
      return 0
      ;;
    *.png|*.jpg|*.jpeg|*.gif|*.webp|*.ico|*.pdf|*.zip|*.gz|*.tgz|*.wasm)
      return 0
      ;;
  esac
  return 1
}

scan_file() {
  local display_path="$1"
  local source_path="$2"

  if [[ ! -f "$source_path" ]]; then
    echo "Missing scanner input: $display_path" >&2
    exit 2
  fi
  local status
  LC_ALL=C grep -Iq -- . "$source_path" || {
    status=$?
    if [[ $status == 1 ]]; then return 0; fi
    exit "$status"
  }
  ((examined += 1))

  perl -Mstrict -Mwarnings -MIO::Handle - "$display_path" "$source_path" "$is_generated_public_snapshot" <<'PERL'
my ($display_path, $source_path, $is_generated_public_snapshot) = @ARGV;

open my $fh, '<', $source_path or die "cannot open $source_path: $!";

my %allowed_account_ids = map { $_ => 1 } qw(
  000000000000
  111111111111
  111122223333
  123456789012
  999999999999
);

my %allowed_public_distribution_urls = map { $_ => 1 } qw(
  https://amazon-ecr-credential-helper-releases.s3.us-east-2.amazonaws.com/0.12.0/linux-amd64/docker-credential-ecr-login
  https://amazon-ecr-credential-helper-releases.s3.us-east-2.amazonaws.com/0.12.0/linux-arm64/docker-credential-ecr-login
);

my $raw_s3_object_url_regex = qr{https://(?:[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\.s3(?:\.dualstack)?(?:[.-][a-z0-9-]+)?\.amazonaws\.com/[^\s"'\x60<>?#]+|s3(?:\.dualstack)?(?:[.-][a-z0-9-]+)?\.amazonaws\.com/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]/[^\s"'\x60<>?#]+)}i;

my @simple_rules = (
  ['aws_access_key_id', qr/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private_key_block', qr/-----BEGIN (?:RSA |EC |OPENSSH |DSA |)?PRIVATE KEY-----/],
  ['github_token', qr/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{30,}\b|github_pat_[A-Za-z0-9_]{40,}/],
  ['openai_api_key', qr/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/],
  ['slack_token', qr/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['google_api_key', qr/\bAIza[0-9A-Za-z_-]{35}\b/],
  ['local_user_path', qr{(?:file://)?/(?:home|Users)/[^/\s"']+(?:/[^\s"']+)+}],
  ['windows_user_path', qr{[A-Za-z]:\\Users\\[^\\\s"']+\\}],
  ['cognito_identity_pool_id', qr/\b[a-z]{2}-[a-z]+-[0-9]:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/],
  ['cognito_user_pool_id', qr/\b[a-z]{2}-[a-z]+-[0-9]_[A-Za-z0-9]{9,}\b/],
  ['aws_iam_unique_id', qr/\b(?:AIDA|AROA|AGPA|ANPA|AIPA)[A-Z0-9]{16,}\b/],
  ['amplify_placeholder_stack_suffix', qr/\bamplify-<AMPLIFY_APP_ID>-[A-Za-z0-9-]+-branch-[0-9a-f]{8,12}\b/],
  ['amplify_generated_resource_name', qr/\bamplify-starkballotsimulator-[A-Za-z0-9][A-Za-z0-9-]*[A-Z][A-Za-z0-9-]*\b/],
  ['amplify_generated_logical_id', qr/\bamplify[A-Za-z]+[0-9A-F]{8,}\b/],
  ['personal_mfa_device_name', qr/\b(?:mfa\/)?smartphone_\d+\b/],
  ['gpg_fingerprint', qr/\b(?:pass init|Password store initialized for)\s+[0-9A-F]{32,}\b/],
  ['aws_presigned_url', qr{https?://[^\s"'`<>]+[?&][^\s"'`<>]*(?:X-Amz-Algorithm=AWS4-HMAC-SHA256|X-Amz-Credential=[^&\s"'`<>]{16,}|X-Amz-Security-Token=[A-Za-z0-9%._~+/=-]{16,}|X-Amz-Signature=[0-9a-f]{16,})}i],
  ['cloudfront_signed_cookie', qr/\bCloudFront-(?:Policy|Signature|Key-Pair-Id)=[A-Za-z0-9%._~+\/=-]{8,}(?=.*\bCloudFront-(?:Policy|Signature|Key-Pair-Id)=)/],
);

my @account_rules = (
  ['aws_account_arn', qr/\barn:aws(?:-[a-z]+)?:[A-Za-z0-9-]+:[A-Za-z0-9-]*:(\d{12}):/],
  ['ecr_account_registry', qr/\b(\d{12})\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com\b/],
  ['sqs_account_url', qr{\bhttps://sqs\.[a-z0-9-]+\.amazonaws\.com/(\d{12})\b}],
  ['aws_account_id_label', qr/\b(?:AWS_ACCOUNT_ID|TERRAFORM_AWS_ACCOUNT_ID(?:_[A-Z0-9_]+)?|aws_account_id|awsAccountId|account_id|account-id|accountId|AWS\s+account\s+ID|expectedAccountId|runtimeConfigAccountId|expectedBucketOwner|expected_bucket_owner|expected-bucket-owner|ownerAccountId|owner_account_id|bucketOwnerAccountId|bucket_owner_account_id|expectedOwnerAccountId|expected_owner_account_id)\b[^A-Za-z0-9]{0,24}["']?(\d{12})\b/i],
);

my @amplify_rules = (
  ['amplify_app_origin', qr{\bhttps://[a-z0-9-]+\.([a-z0-9]{13})\.amplifyapp\.com\b}],
  ['amplify_stack_name', qr/\bamplify-([a-z0-9]{13})-[a-z0-9-]+-branch-[0-9a-f]{8,12}\b/],
);

my @resource_rules = (
  ['appsync_graphql_endpoint', qr{\bhttps://[a-z0-9]{26}\.appsync-api\.[a-z0-9-]+\.amazonaws\.com/graphql\b}],
  ['appsync_api_id', qr/\b(?:AMPLIFY_DATA_API_ID|amplifyDataApiId|AppSync API ID|API ID|--api-id)\b[^A-Za-z0-9_-]*[`"']?([a-z0-9]{26})\b/],
  ['aws_resource_id', qr/\b(?:subnet|sg|vpc|ami|rtb|nat|eipalloc|igw|vpce)-[0-9a-f]{8,}\b/],
);

my @private_doc_prefixes = qw(docs/archive/ docs/internal/);

my %public_documentation_paths = map { $_ => 1 } qw(
  README.md
  SECURITY.md
  THIRD_PARTY_NOTICES.md
  docs/README.md
  docs/roadmap.md
  scripts/README.md
);

my @public_documentation_prefixes = qw(
  apps/
  docs/architecture/
  docs/formal/
  docs/guides/
  docs/infrastructure/
  docs/licenses/
  docs/runbooks/
  docs/ui/
  docs/verification/
  docs/zkvm/
  formal/
  infra/docker/
  infra/image-signature-verifier/
  infra/lambdas/
  packages/
  public/
  public-book/
  scripts/api-contract/
  scripts/build/
  scripts/catalog/
  scripts/dev/
  scripts/docs/
  scripts/formatting/
  scripts/formal/
  scripts/frontend/
  scripts/security/
  scripts/source-analysis/
  scripts/terraform/
  scripts/tests/
  scripts/validation/
  tests/
  types/
  verifier-service/
  zkvm/
);

sub is_publishable_documentation_scope {
  my ($path) = @_;
  return 0 unless $path =~ /\.md$/;
  return 1 if $is_generated_public_snapshot eq 'true';
  return 1 if $path =~ m{^techdocs/docs/};
  return 1 if $public_documentation_paths{$path};
  return scalar grep { index($path, $_) == 0 } @public_documentation_prefixes;
}

sub is_account_id_hygiene_scope {
  my ($path) = @_;
  return 1 if $path =~ /\.tfvars(?:\.json)?(?:\.example)?$/;
  return 1 if $path eq 'README.md' || $path eq 'SECURITY.md' || $path eq 'docs/README.md';
  return 1 if $path eq 'catalog-info.yaml';
  return 1 if $path =~ m{^(?:openapi|techdocs)/};
  return 1 if $path =~ m{^public-book/};
  return 0 if grep { index($path, $_) == 0 } @private_doc_prefixes;
  return 1 if $path =~ m{^docs/};
  return 0;
}

my $strict_account_id_hygiene = is_account_id_hygiene_scope($display_path);
my $publishable_documentation_scope = is_publishable_documentation_scope($display_path);
my $private_source_deployment_target_configuration =
  $is_generated_public_snapshot ne 'true'
  && $display_path eq 'packages/deployment-authority/deployment-targets.json';
my $s3_bucket_identifier = qr/[a-z0-9](?:[a-z0-9.-]{1,61})[a-z0-9]/;
my @terraform_backend_bucket_rules = (
  qr/(?i:\b(?:TERRAFORM_STATE_BUCKET|TERRAFORM_BACKEND_BUCKET|TF_BACKEND_BUCKET|terraform_state_bucket|terraform_backend_bucket|backend_bucket)\b)\s*(?:=|:)\s*["'\x60]?($s3_bucket_identifier)(?=["'\x60\s]|$)/,
  qr/(?i:(?<![-A-Za-z0-9_])-backend-config(?:=|\s+)["']?bucket)\s*=\s*["']?($s3_bucket_identifier)(?=["'\x60\s,;)}\]]|$)/,
  qr/(?i:\b(?:Terraform\s+)?(?:backend|remote[- ]state|state)\s+bucket(?:\s+name)?)\s*(?:=|:)\s*["'\x60]?($s3_bucket_identifier)(?=["'\x60\s]|$)/,
);
my $terraform_backend_block_bucket_rule =
  qr/\bbucket\s*=\s*["'\x60]?($s3_bucket_identifier)(?=["'\x60\s,;)}\]]|$)/;
my $s3_backend_block_depth = 0;

sub hcl_brace_delta {
  my ($text) = @_;
  $text =~ s/"(?:\\.|[^"\\])*"//g;
  $text =~ s/'(?:\\.|[^'\\])*'//g;
  $text =~ s{//.*$}{};
  $text =~ s/#.*$//;
  my $open_count = () = $text =~ /\{/g;
  my $close_count = () = $text =~ /\}/g;
  return $open_count - $close_count;
}

while (my $line = <$fh>) {
  my $line_is_s3_backend_context = $s3_backend_block_depth > 0;
  if (!$line_is_s3_backend_context && $line !~ /^\s*(?:#|\/\/)/ && $line =~ /\bbackend\s+"s3"\s*(\{)/) {
    $line_is_s3_backend_context = 1;
    $s3_backend_block_depth = hcl_brace_delta(substr($line, $-[1]));
  } elsif ($line_is_s3_backend_context) {
    $s3_backend_block_depth += hcl_brace_delta($line);
  }
  $s3_backend_block_depth = 0 if $s3_backend_block_depth < 1;

  for my $rule (@simple_rules) {
    my ($name, $regex) = @$rule;
    if ($line =~ $regex) {
      print "$display_path:$.: $name\n";
    }
  }

  while ($line =~ /($raw_s3_object_url_regex)/g) {
    my $url = $1;
    next if $allowed_public_distribution_urls{$url};
    print "$display_path:$.: raw_s3_object_url\n";
  }

  for my $rule (@account_rules) {
    my ($name, $regex) = @$rule;
    while ($line =~ /$regex/g) {
      my $account_id = $1;
      next if $allowed_account_ids{$account_id};
      next if $private_source_deployment_target_configuration && $name eq 'aws_account_id_label';
      print "$display_path:$.: $name\n";
    }
  }

  for my $rule (@amplify_rules) {
    my ($name, $regex) = @$rule;
    while ($line =~ /$regex/g) {
      my $app_id = $1;
      next if $app_id =~ /x{4,}/;
      print "$display_path:$.: $name\n";
    }
  }

  for my $rule (@resource_rules) {
    my ($name, $regex) = @$rule;
    if ($line =~ $regex) {
      print "$display_path:$.: $name\n";
    }
  }

  if ($strict_account_id_hygiene) {
    while ($line =~ /\b(\d{12})\b/g) {
      my $account_id = $1;
      next if $account_id eq '000000000000';
      print "$display_path:$.: aws_account_id_label\n";
    }
  }

  if ($publishable_documentation_scope) {
    my $terraform_backend_bucket_found = 0;
    for my $regex (@terraform_backend_bucket_rules) {
      if ($line =~ $regex) {
        $terraform_backend_bucket_found = 1;
        last;
      }
    }
    if (!$terraform_backend_bucket_found && $line_is_s3_backend_context) {
      $terraform_backend_bucket_found = 1 if $line =~ $terraform_backend_block_bucket_rule;
    }
    if ($terraform_backend_bucket_found) {
      print "$display_path:$.: terraform_backend_bucket_identifier\n";
    }
  }

  while ($line =~ /\bstark-ballot-simulator-proof-bundles-([a-z0-9][a-z0-9-]*)\b/g) {
    my $suffix = $1;
    next if $suffix =~ /^(?:develop|main)$/;
    print "$display_path:$.: project_s3_bucket_name\n";
  }
}
die "cannot read $display_path" if $fh->error;
close $fh or die "cannot close $display_path: $!";
PERL
}

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
issues_file="$work/issues"
examined=0

scan_worktree_path() {
  local path="$1"

  if should_skip_path "$path"; then
    return 0
  fi

  if [[ "$mode" == all && "$is_git_repo" == true && ! -e "$path" && ! -L "$path" ]]; then
    # A tracked working-tree deletion has no bytes. Other stat errors block publication.
    perl -MErrno=ENOENT,ENOTDIR -e '
      exit 0 if !lstat($ARGV[0]) && ($! == ENOENT || $! == ENOTDIR);
      die "Cannot establish deletion of scanner input: $ARGV[0]\n";
    ' -- "$path"
    return
  fi
  scan_file "$path" "$path" >>"$issues_file"
}

scan_index_path() {
  local path="$1"

  if should_skip_path "$path"; then
    return 0
  fi
  git show ":$path" >"$work/index-blob"
  scan_file "$path" "$work/index-blob" >>"$issues_file"
}

case "$mode" in
  staged)
    if [ "$is_git_repo" != true ]; then
      echo "--staged requires a git repository." >&2
      exit 2
    fi
    git diff --cached --name-only -z --diff-filter=ACMR >"$work/paths"
    while IFS= read -r -d '' path; do
      scan_index_path "$path"
    done <"$work/paths"
    ;;
  all)
    if [[ "$is_git_repo" == true ]]; then
      git ls-files -z >"$work/paths"
    else
      find . -type f -print0 >"$work/paths"
    fi
    while IFS= read -r -d '' path; do
      scan_worktree_path "${path#./}"
    done <"$work/paths"
    if ((examined == 0)); then
      echo "Whole-tree scan examined no eligible text files." >&2
      exit 2
    fi
    ;;
  files)
    if [ "${#explicit_files[@]}" -eq 0 ]; then
      echo "--files requires at least one file." >&2
      exit 2
    fi
    for path in "${explicit_files[@]}"; do
      if [[ ! -f "$path" ]]; then
        echo "Missing scanner input: $path" >&2
        exit 2
      fi
      scan_worktree_path "${path#./}"
    done
    ;;
  *)
    echo "Internal error: unsupported mode $mode" >&2
    exit 2
    ;;
esac

if [ -s "$issues_file" ]; then
  echo "Public safety scan failed. Replace real values with placeholders before committing." >&2
  echo "Matched rule locations:" >&2
  cat "$issues_file" >&2
  exit 1
fi

echo "Public safety scan passed ($mode)."
