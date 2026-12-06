#!/usr/bin/env bash
set -euo pipefail

# Verifies that both the built Universal Release APK and Release AAB:
#  1) Exist and pass cryptographic signature verification (apksigner + jarsigner)
#  2) Are signed by the EXACT expected permanent release certificate SHA-256
#  3) Are NEVER signed with an Android Debug certificate
#  4) Do NOT bundle any keystore files (.jks, .keystore, .p12, .pk8) inside the APK

fail() {
  echo "::error::$1" >&2
  exit 1
}

normalize_hex() {
  printf '%s' "$1" | tr -d ':\r\n ' | tr '[:upper:]' '[:lower:]'
}

APK_PATH="${1:-app/build/outputs/apk/release/app-release.apk}"
AAB_PATH="${2:-app/build/outputs/bundle/release/app-release.aab}"
EXPECTED_CERT=$(normalize_hex "${EXPECTED_RELEASE_CERT_SHA256:-}")
PINNED_CERT=$(normalize_hex "${RELEASE_CERT_SHA256:-}")

[ -f "$APK_PATH" ] || fail "Release APK not found at: $APK_PATH"
[ -f "$AAB_PATH" ] || fail "Release AAB not found at: $AAB_PATH"
[ "${#EXPECTED_CERT}" -eq 64 ] || fail "EXPECTED_RELEASE_CERT_SHA256 is missing or invalid."

# Locate apksigner from Android SDK build-tools
SDK_ROOT="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
APKSIGNER=$(find "${SDK_ROOT}/build-tools" -maxdepth 2 -name apksigner 2>/dev/null | sort -V | tail -n 1 || true)
[ -n "$APKSIGNER" ] && [ -x "$APKSIGNER" ] || fail "apksigner binary not found under ${SDK_ROOT}/build-tools"

# 1. Verify Universal APK signature & certificate SHA-256
APK_VERIFY_OUT=$("$APKSIGNER" verify --verbose --print-certs "$APK_PATH" 2>&1) || {
  echo "$APK_VERIFY_OUT" >&2
  fail "apksigner verification failed for $APK_PATH"
}
echo "$APK_VERIFY_OUT"

if printf '%s\n' "$APK_VERIFY_OUT" | grep -qiE "CN=Android Debug"; then
  fail "Release APK was signed with an Android Debug certificate! Aborting."
fi

APK_CERT_SHA256=$(printf '%s\n' "$APK_VERIFY_OUT" | grep -iE 'Signer #1 certificate SHA-256 digest:' | head -n 1 | sed -E 's/.*digest:[[:space:]]*//I')
APK_CERT_SHA256=$(normalize_hex "$APK_CERT_SHA256")

if [ "${#APK_CERT_SHA256}" -ne 64 ]; then
  fail "Could not parse Signer #1 certificate SHA-256 digest from apksigner output."
fi

if [ "$APK_CERT_SHA256" != "$EXPECTED_CERT" ]; then
  fail "Release APK signer SHA-256 (${APK_CERT_SHA256}) does not match expected permanent keystore certificate (${EXPECTED_CERT})."
fi

if [ -n "$PINNED_CERT" ] && [ "$APK_CERT_SHA256" != "$PINNED_CERT" ]; then
  fail "Release APK signer SHA-256 (${APK_CERT_SHA256}) does not match pinned RELEASE_CERT_SHA256 (${PINNED_CERT})."
fi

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

# 3. Verify Release AAB signature and certificate SHA-256
AAB_VERIFY_OUT=$(jarsigner -verify -verbose -certs "$AAB_PATH" 2>&1) || {
  echo "$AAB_VERIFY_OUT" >&2
  fail "jarsigner verification failed for $AAB_PATH"
}

if ! printf '%s\n' "$AAB_VERIFY_OUT" | grep -q "jar verified."; then
  fail "Release AAB did not pass jarsigner verification."
fi

AAB_CERT_SHA256=$(keytool -printcert -jarfile "$AAB_PATH" 2>/dev/null | grep -iE 'SHA256:' | head -n 1 | sed -E 's/.*SHA256:[[:space:]]*//I')
AAB_CERT_SHA256=$(normalize_hex "$AAB_CERT_SHA256")

if [ "$AAB_CERT_SHA256" != "$EXPECTED_CERT" ]; then
  fail "Release AAB signer SHA-256 (${AAB_CERT_SHA256}) does not match expected permanent keystore certificate (${EXPECTED_CERT})."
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
