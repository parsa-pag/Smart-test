#!/usr/bin/env bash
set -euo pipefail

# Validates and prepares the single permanent Android release keystore from
# GitHub Actions Secrets without printing any secret values or generating
# fallback/random keystores.
#
# Required environment variables:
#   KEYSTORE_BASE64
#   KEYSTORE_PASSWORD
#   KEY_ALIAS
#   KEY_PASSWORD
# Optional:
#   RELEASE_CERT_SHA256   (pinned permanent SHA-256 cert fingerprint, colons/case ignored)
#   OUT_KEYSTORE_PATH     (destination path for normalized ephemeral keystore)
#   GITHUB_ENV / GITHUB_OUTPUT (populated when running inside GitHub Actions)

fail() {
  echo "::error::$1" >&2
  exit 1
}

normalize_hex() {
  printf '%s' "$1" | tr -d ':\r\n ' | tr '[:upper:]' '[:lower:]'
}

MISSING=()
[ -z "${KEYSTORE_BASE64:-}" ] && MISSING+=("KEYSTORE_BASE64")
[ -z "${KEYSTORE_PASSWORD:-}" ] && MISSING+=("KEYSTORE_PASSWORD")
[ -z "${KEY_ALIAS:-}" ] && MISSING+=("KEY_ALIAS")
[ -z "${KEY_PASSWORD:-}" ] && MISSING+=("KEY_PASSWORD")

if [ "${#MISSING[@]}" -gt 0 ]; then
  fail "Missing required permanent release signing secret(s): ${MISSING[*]}. Configure KEYSTORE_BASE64, KEYSTORE_PASSWORD, KEY_ALIAS, and KEY_PASSWORD in GitHub Settings -> Secrets and variables -> Actions. Refusing to generate a temporary keystore or fall back to debug signing."
fi

WORK_DIR="${RUNNER_TEMP:-/tmp}/sts-release-signing-$$"
mkdir -p "$WORK_DIR"
chmod 700 "$WORK_DIR"

RAW_KEYSTORE="${WORK_DIR}/raw-release.keystore"
OUT_KEYSTORE="${OUT_KEYSTORE_PATH:-${RUNNER_TEMP:-/tmp}/sts-ci-upload-key.jks}"

cleanup_raw() {
  rm -rf "$WORK_DIR"
}
trap cleanup_raw EXIT

# Mask secret values if running in GitHub Actions
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::${KEYSTORE_PASSWORD}"
  echo "::add-mask::${KEY_PASSWORD}"
fi

# 1. Decode base64 keystore
if ! printf '%s' "${KEYSTORE_BASE64}" | tr -d '\r\n ' | base64 -d > "$RAW_KEYSTORE" 2>/dev/null; then
  fail "KEYSTORE_BASE64 is not valid base64 data."
fi

if [ ! -s "$RAW_KEYSTORE" ]; then
  fail "Decoded keystore file is empty. Verify KEYSTORE_BASE64 was encoded cleanly."
fi

# 2. Verify KEYSTORE_PASSWORD and KEY_ALIAS exist and refer to a PrivateKeyEntry
KEYTOOL_OUT=""
if ! KEYTOOL_OUT=$(keytool -list -v \
    -keystore "$RAW_KEYSTORE" \
    -alias "${KEY_ALIAS}" \
    -storepass:env KEYSTORE_PASSWORD 2>&1); then
  fail "Failed to open keystore or locate alias '${KEY_ALIAS}'. Check KEYSTORE_BASE64, KEYSTORE_PASSWORD, and KEY_ALIAS."
fi

if ! printf '%s\n' "$KEYTOOL_OUT" | grep -qiE "Entry type:.*PrivateKeyEntry"; then
  fail "Keystore alias '${KEY_ALIAS}' is not a PrivateKeyEntry. Provide a valid Android signing keystore."
fi

# 3. Verify KEY_PASSWORD unlocks the private key and normalize alias to 'upload'
#    on the ephemeral CI keystore copy (uses JKS so distinct store/key passwords
#    are preserved while keeping app/build.gradle.kts signingConfigs unmodified).
if printf '%s\n' "$KEYTOOL_OUT" | grep -qiE "Keystore type:.*PKCS12"; then
  if [ "${KEY_PASSWORD}" != "${KEYSTORE_PASSWORD}" ]; then
    fail "PKCS12 keystores require KEY_PASSWORD to equal KEYSTORE_PASSWORD. Update KEY_PASSWORD in GitHub Actions Secrets to match KEYSTORE_PASSWORD (or use a JKS keystore)."
  fi
fi

rm -f "$OUT_KEYSTORE"
if ! keytool -importkeystore \
    -srckeystore "$RAW_KEYSTORE" \
    -srcstorepass:env KEYSTORE_PASSWORD \
    -srcalias "${KEY_ALIAS}" \
    -srckeypass:env KEY_PASSWORD \
    -destkeystore "$OUT_KEYSTORE" \
    -deststoretype JKS \
    -deststorepass:env KEYSTORE_PASSWORD \
    -destalias upload \
    -destkeypass:env KEY_PASSWORD \
    -noprompt >/dev/null 2>&1; then
  rm -f "$OUT_KEYSTORE"
  fail "KEY_PASSWORD failed to unlock private key for alias '${KEY_ALIAS}'. Check KEY_PASSWORD in GitHub Actions Secrets."
fi
chmod 600 "$OUT_KEYSTORE"

# 4. Extract SHA-256 certificate fingerprint and reject debug certificates
CERT_SHA256_RAW=$(printf '%s\n' "$KEYTOOL_OUT" | grep -iE 'SHA256:' | head -n 1 | sed -E 's/.*SHA256:[[:space:]]*//I')
CERT_SHA256=$(normalize_hex "$CERT_SHA256_RAW")

if [ "${#CERT_SHA256}" -ne 64 ]; then
  rm -f "$OUT_KEYSTORE"
  fail "Could not extract a valid 64-hex SHA-256 certificate fingerprint from the release keystore."
fi

if printf '%s\n' "$KEYTOOL_OUT" | grep -qiE "Owner:.*CN=Android Debug"; then
  rm -f "$OUT_KEYSTORE"
  fail "Release keystore contains an Android Debug certificate (CN=Android Debug). Provide a dedicated permanent release keystore."
fi

# 5. Enforce optional pinned RELEASE_CERT_SHA256 fingerprint lock
if [ -n "${RELEASE_CERT_SHA256:-}" ]; then
  EXPECTED_PIN=$(normalize_hex "${RELEASE_CERT_SHA256}")
  if [ "$CERT_SHA256" != "$EXPECTED_PIN" ]; then
    rm -f "$OUT_KEYSTORE"
    fail "Certificate SHA-256 mismatch! Keystore fingerprint (${CERT_SHA256}) does not match pinned RELEASE_CERT_SHA256 (${EXPECTED_PIN}). Aborting to protect in-place updates."
  fi
fi

# 6. Export Gradle signing environment variables safely (no passwords printed to stdout)
if [ -n "${GITHUB_ENV:-}" ]; then
  {
    printf 'KEYSTORE_PATH=%s\n' "$OUT_KEYSTORE"
    printf 'STORE_PASSWORD=%s\n' "${KEYSTORE_PASSWORD}"
    printf 'KEY_PASSWORD=%s\n' "${KEY_PASSWORD}"
    printf 'EXPECTED_RELEASE_CERT_SHA256=%s\n' "$CERT_SHA256"
  } >> "$GITHUB_ENV"
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    printf 'keystore_path=%s\n' "$OUT_KEYSTORE"
    printf 'cert_sha256=%s\n' "$CERT_SHA256"
  } >> "$GITHUB_OUTPUT"
fi

echo "Permanent release keystore validated successfully."
echo "Release certificate SHA-256: ${CERT_SHA256}"
