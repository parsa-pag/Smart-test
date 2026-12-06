#!/usr/bin/env python3
"""Unit tests for apksigner and AAB keytool certificate verification parsing."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from parse_signing_output import verify_aab_keytool_output, verify_apksigner_output

PERMANENT_SHA256 = "dd7e2ea650336d6c67bdcff535b0b6d78736bbe04aacc22397dc1080b2a9062d"
WRONG_SHA256 = "1111111111111111111111111111111111111111111111111111111111111111"

CLASSIC_APKSIGNER_OUTPUT = f"""
Verifies
Verified using v1 scheme (JAR signing): false
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
Verified using v3.1 scheme (APK Signature Scheme v3.1): false
Number of signers: 1
Signer #1 certificate DN: CN=Smart Test Sheet, OU=Android Release, O=SmartTestSheet, C=IR
Signer #1 certificate SHA-256 digest: {PERMANENT_SHA256}
Signer #1 certificate SHA-1 digest: 022c4eb0304b5f9cb9a2607db0679c73015ce22c
Signer #1 public key SHA-256 digest: be8d5ce5742858b72dc657f0acac4fa6b1fe5ad3d06594843c3af327e63526bc
"""

MODERN_V3_APKSIGNER_OUTPUT = f"""
Verifies
Verified using v1 scheme (JAR signing): false
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
Verified using v3.1 scheme (APK Signature Scheme v3.1): false
Number of signers: 1
V3.0 Signer: certificate DN: CN=Smart Test Sheet, OU=Android Release, O=SmartTestSheet, C=IR
V3.0 Signer: certificate SHA-256 digest: {PERMANENT_SHA256}
V3.0 Signer: certificate SHA-1 digest: 022c4eb0304b5f9cb9a2607db0679c73015ce22c
V3.0 Signer: public key SHA-256 digest: be8d5ce5742858b72dc657f0acac4fa6b1fe5ad3d06594843c3af327e63526bc
"""

AAB_KEYTOOL_OUTPUT = """
Signer #1:

Signature:

Owner: CN=Smart Test Sheet, OU=Android Release, O=SmartTestSheet, C=IR
Issuer: CN=Smart Test Sheet, OU=Android Release, O=SmartTestSheet, C=IR
Certificate fingerprints:
         SHA1: 02:2C:4E:B0:30:4B:5F:9C:B9:A2:60:7D:B0:67:9C:73:01:5C:E2:2C
         SHA256: DD:7E:2E:A6:50:33:6D:6C:67:BD:CF:F5:35:B0:B6:D7:87:36:BB:E0:4A:AC:C2:23:97:DC:10:80:B2:A9:06:2D
"""


class TestSigningVerificationParser(unittest.TestCase):
    def test_classic_signer_1_format_passes(self):
        cert, errors = verify_apksigner_output(CLASSIC_APKSIGNER_OUTPUT, PERMANENT_SHA256, PERMANENT_SHA256)
        self.assertEqual(errors, [])
        self.assertEqual(cert, PERMANENT_SHA256)

    def test_modern_v3_0_signer_format_passes(self):
        cert, errors = verify_apksigner_output(MODERN_V3_APKSIGNER_OUTPUT, PERMANENT_SHA256, PERMANENT_SHA256)
        self.assertEqual(errors, [])
        self.assertEqual(cert, PERMANENT_SHA256)

    def test_v2_and_v3_1_formats_supported(self):
        out = f"""
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
V2 Signer #1 certificate SHA-256 digest: {PERMANENT_SHA256}
V3.1 Signer: certificate SHA-256 digest: {PERMANENT_SHA256}
"""
        cert, errors = verify_apksigner_output(out, PERMANENT_SHA256, PERMANENT_SHA256)
        self.assertEqual(errors, [])
        self.assertEqual(cert, PERMANENT_SHA256)

    def test_rejects_public_key_digest_only(self):
        out = f"""
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
V3.0 Signer: public key SHA-256 digest: {PERMANENT_SHA256}
"""
        _, errors = verify_apksigner_output(out, PERMANENT_SHA256)
        self.assertTrue(any("Could not parse signer certificate SHA-256" in e for e in errors))

    def test_rejects_missing_v2_or_v3_signature(self):
        no_v3 = MODERN_V3_APKSIGNER_OUTPUT.replace(
            "Verified using v3 scheme (APK Signature Scheme v3): true",
            "Verified using v3 scheme (APK Signature Scheme v3): false",
        )
        _, errors = verify_apksigner_output(no_v3, PERMANENT_SHA256)
        self.assertTrue(any("v3" in e.lower() for e in errors))

        no_v2 = CLASSIC_APKSIGNER_OUTPUT.replace(
            "Verified using v2 scheme (APK Signature Scheme v2): true",
            "Verified using v2 scheme (APK Signature Scheme v2): false",
        )
        _, errors = verify_apksigner_output(no_v2, PERMANENT_SHA256)
        self.assertTrue(any("v2" in e.lower() for e in errors))

    def test_rejects_android_debug_certificate(self):
        dbg = MODERN_V3_APKSIGNER_OUTPUT.replace("CN=Smart Test Sheet", "CN=Android Debug")
        _, errors = verify_apksigner_output(dbg, PERMANENT_SHA256)
        self.assertTrue(any("Android Debug" in e for e in errors))

    def test_rejects_mismatched_certificate_fingerprint(self):
        _, errors = verify_apksigner_output(MODERN_V3_APKSIGNER_OUTPUT, WRONG_SHA256)
        self.assertTrue(any("does not match expected" in e for e in errors))

    def test_rejects_mixed_signers(self):
        mixed = MODERN_V3_APKSIGNER_OUTPUT + f"\nSigner #2 certificate SHA-256 digest: {WRONG_SHA256}\n"
        _, errors = verify_apksigner_output(mixed, PERMANENT_SHA256, PERMANENT_SHA256)
        self.assertTrue(any(WRONG_SHA256 in e for e in errors))

    def test_aab_keytool_verification_passes_and_rejects_mismatch(self):
        cert, errors = verify_aab_keytool_output(AAB_KEYTOOL_OUTPUT, PERMANENT_SHA256, PERMANENT_SHA256)
        self.assertEqual(errors, [])
        self.assertEqual(cert, PERMANENT_SHA256)

        _, bad_errors = verify_aab_keytool_output(AAB_KEYTOOL_OUTPUT, WRONG_SHA256)
        self.assertTrue(any("does not match expected" in e for e in bad_errors))


if __name__ == "__main__":
    unittest.main()
