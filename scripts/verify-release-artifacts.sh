#!/usr/bin/env bash
set -euo pipefail

# Verifies that both the built Universal Release APK and Release AAB:
#  1) Exist and pass cryptographic signature verification (apksigner v2/v3 + jarsigner)
#  2) Are signed by the EXACT expected permanent release certificate SHA-256
#  3) Are NEVER signed with an Android Debug certificate
#  4) Do NOT bundle any keystore/env files (.jks, .keystore, .p12, .pk8, .pem, .env)

fail() {
  echo "::error::$1" >&2
  exit 1
}

normalize_hex() {
  printf '%s' "$1" | tr -d ':\r\n ' | tr '[:upper:]' '[:lower:]'
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APK_PATH="${1:-app/build/outputs/apk/release/app-release.apk}"
AAB_PATH="${2:-app/build/outputs/bundle/release/app-release.aab}"

EXPECTED_CERT=$(normalize_hex "${EXPECTED_RELEASE_CERT_SHA256:-}")
PINNED_CERT=$(normalize_hex "${RELEASE_CERT_SHA256:-}")

# Accept either EXPECTED_RELEASE_CERT_SHA256 or RELEASE_CERT_SHA256, and enforce equality when both are set
if [ -z "$EXPECTED_CERT" ] && [ -n "$PINNED_CERT" ]; then
  EXPECTED_CERT="$PINNED_CERT"
fi

[ -f "$APK_PATH" ] || fail "Release APK not found at: $APK_PATH"
[ -f "$AAB_PATH" ] || fail "Release AAB not found at: $AAB_PATH"
[ "${#EXPECTED_CERT}" -eq 64 ] || fail "EXPECTED_RELEASE_CERT_SHA256 / RELEASE_CERT_SHA256 is missing or invalid."
if [ -n "$PINNED_CERT" ] && [ "$EXPECTED_CERT" != "$PINNED_CERT" ]; then
  fail "EXPECTED_RELEASE_CERT_SHA256 (${EXPECTED_CERT}) does not match pinned RELEASE_CERT_SHA256 (${PINNED_CERT})."
fi

# Locate apksigner from Android SDK build-tools
SDK_ROOT="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
APKSIGNER=$(find "${SDK_ROOT}/build-tools" -maxdepth 2 -name apksigner 2>/dev/null | sort -V | tail -n 1 || true)
[ -n "$APKSIGNER" ] && [ -x "$APKSIGNER" ] || fail "apksigner binary not found under ${SDK_ROOT}/build-tools"

# 1. Verify Universal APK signature (v2/v3) & certificate SHA-256 (supports both Signer #1 and V3.0 Signer formats)
APK_VERIFY_OUT=$("$APKSIGNER" verify --verbose --print-certs "$APK_PATH" 2>&1) || {
  echo "$APK_VERIFY_OUT" >&2
  fail "apksigner verification failed for $APK_PATH"
}
echo "$APK_VERIFY_OUT"

APK_CERT_SHA256=$(printf '%s\n' "$APK_VERIFY_OUT" | python3 "${SCRIPT_DIR}/parse_signing_output.py" apk "$EXPECTED_CERT" "$PINNED_CERT") || {
  fail "APK signature or certificate SHA-256 verification failed."
}

# 2. Verify no keystore or private key files leaked into APK or AAB
LEAKED_FILES=$(python3 - "$APK_PATH" "$AAB_PATH" << 'PY'
import sys, zipfile
bad = []
for archive in sys.argv[1:]:
    with zipfile.ZipFile(archive, 'r') as zf:
        for name in zf.namelist():
            low = name.lower()
            if low.endswith(('.jks', '.keystore', '.p12', '.pk8', '.pem', '.env')):
                bad.append(f"{archive}:{name}")
print("\n".join(bad))
PY
)
if [ -n "$LEAKED_FILES" ]; then
  fail "Sensitive key/env file(s) found inside release archive: ${LEAKED_FILES}"
fi

# 3. Verify Release AAB signature (jarsigner) and certificate SHA-256 (keytool)
AAB_VERIFY_OUT=$(jarsigner -verify -verbose -certs "$AAB_PATH" 2>&1) || {
  echo "$AAB_VERIFY_OUT" >&2
  fail "jarsigner verification failed for $AAB_PATH"
}

if ! printf '%s\n' "$AAB_VERIFY_OUT" | grep -q "jar verified."; then
  fail "Release AAB did not pass jarsigner verification."
fi

AAB_KEYTOOL_OUT=$(keytool -printcert -jarfile "$AAB_PATH" 2>&1) || {
  echo "$AAB_KEYTOOL_OUT" >&2
  fail "keytool -printcert failed for $AAB_PATH"
}

AAB_CERT_SHA256=$(printf '%s\n' "$AAB_KEYTOOL_OUT" | python3 "${SCRIPT_DIR}/parse_signing_output.py" aab "$EXPECTED_CERT" "$PINNED_CERT") || {
  fail "AAB certificate SHA-256 verification failed."
}

if [ "$APK_CERT_SHA256" != "$AAB_CERT_SHA256" ]; then
  fail "APK certificate (${APK_CERT_SHA256}) and AAB certificate (${AAB_CERT_SHA256}) do not match!"
fi

# 4. Compute release file SHA-256 checksums
APK_FILE_SHA256=$(sha256sum "$APK_PATH" | awk '{print $1}')
AAB_FILE_SHA256=$(sha256sum "$AAB_PATH" | awk '{print $1}')

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    printf 'apk_sha256=%s\n' "$APK_FILE_SHA256"
    printf 'aab_sha256=%s\n' "$AAB_FILE_SHA256"
    printf 'cert_sha256=%s\n' "$APK_CERT_SHA256"
  } >> "$GITHUB_OUTPUT"
fi

echo "Verified Release APK & AAB successfully."
echo "Signing Certificate SHA-256: ${APK_CERT_SHA256}"
echo "Universal APK File SHA-256:  ${APK_FILE_SHA256}"
echo "Release AAB File SHA-256:    ${AAB_FILE_SHA256}"
