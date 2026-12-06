#!/usr/bin/env python3
"""Strict, format-resilient parser for apksigner and keytool certificate verification."""

import re
import sys
from typing import List, Tuple

# Matches all official apksigner signer certificate SHA-256 output lines across Build-Tools versions:
#   - Signer #1 certificate SHA-256 digest: <64-hex>
#   - V3.0 Signer: certificate SHA-256 digest: <64-hex>
#   - V3.1 Signer: certificate SHA-256 digest: <64-hex>
#   - V2 Signer #1 certificate SHA-256 digest: <64-hex>
#   - Signer #1 (minSdkVersion=26) certificate SHA-256 digest: <64-hex>
# Deliberately does NOT match "public key SHA-256 digest" or "SourceStamp".
APKSIGNER_CERT_SHA256_RE = re.compile(
    r"(?im)^\s*(?:(?:V\d+(?:\.\d+)?\s+)?Signer(?:\s*#\d+)?(?:\s*\([^)]*\))?:?\s+)"
    r"certificate\s+SHA-256\s+digest:\s*([0-9a-f: ]{64,95})\s*$"
)

V2_TRUE_RE = re.compile(r"(?im)^\s*Verified using v2 scheme\s*\([^)]*\):\s*true\s*$")
V3_TRUE_RE = re.compile(r"(?im)^\s*Verified using v3(?:\.0)? scheme\s*\([^)]*\):\s*true\s*$")
DEBUG_CERT_RE = re.compile(r"(?i)CN\s*=\s*Android Debug")

KEYTOOL_SHA256_RE = re.compile(
    r"(?im)^\s*SHA-?256:\s*([0-9a-f: ]{64,95})\s*$"
)


def normalize_hex(value: str) -> str:
    cleaned = re.sub(r"[:\s]", "", (value or "")).lower()
    if len(cleaned) != 64 or not re.fullmatch(r"[0-9a-f]{64}", cleaned):
        return ""
    return cleaned


def parse_apksigner_output(output: str) -> Tuple[List[str], List[str]]:
    """Returns (valid_cert_sha256_list, error_messages)."""
    errors: List[str] = []
    if not output or not output.strip():
        return [], ["Empty apksigner output."]

    if DEBUG_CERT_RE.search(output):
        errors.append("Release APK was signed with an Android Debug certificate (CN=Android Debug).")

    if not V2_TRUE_RE.search(output):
        errors.append("APK Signature Scheme v2 verification did not report true.")

    if not V3_TRUE_RE.search(output):
        errors.append("APK Signature Scheme v3 verification did not report true.")

    digests: List[str] = []
    for match in APKSIGNER_CERT_SHA256_RE.finditer(output):
        norm = normalize_hex(match.group(1))
        if norm:
            digests.append(norm)

    if not digests:
        errors.append(
            "Could not parse signer certificate SHA-256 digest from apksigner output "
            "(expected 'Signer #1 certificate SHA-256 digest:' or 'V3.0 Signer: certificate SHA-256 digest:')."
        )

    return digests, errors


def verify_apksigner_output(output: str, expected_cert: str, pinned_cert: str = "") -> Tuple[str, List[str]]:
    digests, errors = parse_apksigner_output(output)
    expected_norm = normalize_hex(expected_cert)
    pinned_norm = normalize_hex(pinned_cert) if pinned_cert else ""

    if not expected_norm:
        errors.append("Expected permanent certificate SHA-256 is missing or invalid.")
    if pinned_cert and not pinned_norm:
        errors.append("Pinned RELEASE_CERT_SHA256 is invalid.")

    if expected_norm and pinned_norm and expected_norm != pinned_norm:
        errors.append(
            f"Expected certificate ({expected_norm}) does not match pinned RELEASE_CERT_SHA256 ({pinned_norm})."
        )

    for d in digests:
        if expected_norm and d != expected_norm:
            errors.append(
                f"Release APK signer SHA-256 ({d}) does not match expected permanent certificate ({expected_norm})."
            )
        if pinned_norm and d != pinned_norm:
            errors.append(
                f"Release APK signer SHA-256 ({d}) does not match pinned RELEASE_CERT_SHA256 ({pinned_norm})."
            )

    primary = digests[0] if digests else ""
    return primary, errors


def verify_aab_keytool_output(output: str, expected_cert: str, pinned_cert: str = "") -> Tuple[str, List[str]]:
    errors: List[str] = []
    if not output or not output.strip():
        return "", ["Empty keytool -printcert output for AAB."]

    if DEBUG_CERT_RE.search(output):
        errors.append("Release AAB was signed with an Android Debug certificate (CN=Android Debug).")

    digests: List[str] = []
    for match in KEYTOOL_SHA256_RE.finditer(output):
        norm = normalize_hex(match.group(1))
        if norm:
            digests.append(norm)

    if not digests:
        errors.append("Could not parse SHA-256 certificate fingerprint from keytool -printcert output for AAB.")

    expected_norm = normalize_hex(expected_cert)
    pinned_norm = normalize_hex(pinned_cert) if pinned_cert else ""

    if not expected_norm:
        errors.append("Expected permanent certificate SHA-256 is missing or invalid.")
    if pinned_cert and not pinned_norm:
        errors.append("Pinned RELEASE_CERT_SHA256 is invalid.")

    for d in digests:
        if expected_norm and d != expected_norm:
            errors.append(
                f"Release AAB signer SHA-256 ({d}) does not match expected permanent certificate ({expected_norm})."
            )
        if pinned_norm and d != pinned_norm:
            errors.append(
                f"Release AAB signer SHA-256 ({d}) does not match pinned RELEASE_CERT_SHA256 ({pinned_norm})."
            )

    primary = digests[0] if digests else ""
    return primary, errors


def main(argv: List[str]) -> int:
    if len(argv) < 3:
        print("Usage: parse_signing_output.py <apk|aab> <expected_sha256> [pinned_sha256]", file=sys.stderr)
        return 2

    mode = argv[1].strip().lower()
    expected = argv[2]
    pinned = argv[3] if len(argv) > 3 else ""
    text = sys.stdin.read()

    if mode == "apk":
        cert, errors = verify_apksigner_output(text, expected, pinned)
    elif mode == "aab":
        cert, errors = verify_aab_keytool_output(text, expected, pinned)
    else:
        print(f"Unsupported mode: {mode}", file=sys.stderr)
        return 2

    if errors:
        for err in errors:
            print(err, file=sys.stderr)
        return 1

    print(cert)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
