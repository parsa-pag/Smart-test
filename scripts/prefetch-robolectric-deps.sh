#!/usr/bin/env bash
set -euo pipefail

# Pre-fetches and SHA-512-verifies the exact Robolectric android-all-instrumented
# runtime SDK JARs into the local Maven repository (~/.m2/repository) before
# running Gradle unit tests.
#
# Why this exists:
# Robolectric 4.16.1's MavenArtifactFetcher downloads ~364 MB of SDK JARs at
# test runtime using bare HttpURLConnection with no connect/read timeouts, no
# per-file retries, no mirror fallback, and outside Gradle's cache. A single
# transient Maven Central / CDN IOException wipes the staged files and fails
# every Robolectric test suite. Populating ~/.m2/repository/org/robolectric
# beforehand with verified artifacts lets Robolectric reuse them offline.

M2_DIR="${ROBOLECTRIC_M2_DIR:-${HOME}/.m2/repository}"
GROUP_PATH="org/robolectric/android-all-instrumented"
ARTIFACT_ID="android-all-instrumented"

# Exact SDK JAR versions used by Robolectric 4.16.1 test suites in this repo:
# - 14-robolectric-10818077-i7 -> @Config(sdk = 34) (com.smarttestsheet.app.*)
# - 16-robolectric-13921718-i7 -> @Config(sdk = 36) (com.example.ExampleRobolectricTest)
ARTIFACTS_RAW="${ROBOLECTRIC_ARTIFACTS:-14-robolectric-10818077-i7 16-robolectric-13921718-i7}"
REPOS_RAW="${ROBOLECTRIC_REPOS:-https://repo.maven.apache.org/maven2 https://maven-central.storage-download.googleapis.com/maven2}"

CONNECT_TIMEOUT="${ROBOLECTRIC_CONNECT_TIMEOUT:-30}"
MAX_TIME="${ROBOLECTRIC_MAX_TIME:-300}"
CURL_RETRIES="${ROBOLECTRIC_CURL_RETRIES:-4}"
CURL_RETRY_DELAY="${ROBOLECTRIC_CURL_RETRY_DELAY:-5}"

sha512_of() {
  local file="$1"
  if command -v sha512sum >/dev/null 2>&1; then
    sha512sum "$file" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 512 "$file" | awk '{print tolower($1)}'
  else
    python3 -c 'import hashlib, sys; print(hashlib.sha512(open(sys.argv[1],"rb").read()).hexdigest())' "$file"
  fi
}

verify_sha512_file() {
  local payload_file="$1"
  local sha_file="$2"
  [[ -s "$payload_file" && -s "$sha_file" ]] || return 1
  local expected actual
  expected="$(tr -d ' \t\r\n' < "$sha_file" | tr '[:upper:]' '[:lower:]')"
  if [[ ! "$expected" =~ ^[0-9a-f]{128}$ ]]; then
    echo "[robolectric-prefetch] Invalid SHA-512 checksum format in $(basename "$sha_file")" >&2
    return 1
  fi
  actual="$(sha512_of "$payload_file")"
  if [[ "$expected" != "$actual" ]]; then
    echo "[robolectric-prefetch] SHA-512 mismatch for $(basename "$payload_file"): expected=${expected} actual=${actual}" >&2
    return 1
  fi
  return 0
}

artifact_is_cached_and_valid() {
  local dest_dir="$1"
  local ver="$2"
  local base="${ARTIFACT_ID}-${ver}"
  verify_sha512_file "${dest_dir}/${base}.pom" "${dest_dir}/${base}.pom.sha512" && \
    verify_sha512_file "${dest_dir}/${base}.jar" "${dest_dir}/${base}.jar.sha512"
}

download_file() {
  local url="$1"
  local out_file="$2"
  local proto_flag="=https"
  if [[ "$url" == file://* && "${ROBOLECTRIC_ALLOW_FILE_TEST:-0}" == "1" ]]; then
    proto_flag="=file"
  elif [[ "$url" != https://* ]]; then
    echo "[robolectric-prefetch] Refusing non-HTTPS repository URL: $url" >&2
    return 1
  fi
  curl \
    --fail \
    --location \
    --silent \
    --show-error \
    --proto "$proto_flag" \
    --connect-timeout "$CONNECT_TIMEOUT" \
    --max-time "$MAX_TIME" \
    --retry "$CURL_RETRIES" \
    --retry-delay "$CURL_RETRY_DELAY" \
    --retry-all-errors \
    --output "$out_file" \
    "$url"
}

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/robolectric-prefetch.XXXXXX")"
cleanup() {
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

fetch_artifact() {
  local ver="$1"
  local base="${ARTIFACT_ID}-${ver}"
  local dest_dir="${M2_DIR}/${GROUP_PATH}/${ver}"

  if artifact_is_cached_and_valid "$dest_dir" "$ver"; then
    echo "[robolectric-prefetch] Cache hit (SHA-512 verified): ${GROUP_PATH}:${ver}"
    return 0
  fi

  local repo
  for repo in $REPOS_RAW; do
    local clean_repo="${repo%/}"
    local stage_dir="${TMP_ROOT}/${ver}"
    rm -rf "$stage_dir"
    mkdir -p "$stage_dir"
    echo "[robolectric-prefetch] Fetching ${ARTIFACT_ID}:${ver} from ${clean_repo}"

    local ok=1
    local ext
    for ext in pom.sha512 pom jar.sha512 jar; do
      local url="${clean_repo}/${GROUP_PATH}/${ver}/${base}.${ext}"
      if ! download_file "$url" "${stage_dir}/${base}.${ext}"; then
        echo "[robolectric-prefetch] Failed to download ${base}.${ext} from ${clean_repo}" >&2
        ok=0
        break
      fi
    done

    if [[ "$ok" -eq 1 ]] && artifact_is_cached_and_valid "$stage_dir" "$ver"; then
      mkdir -p "$dest_dir"
      for ext in pom.sha512 pom jar.sha512 jar; do
        mv -f "${stage_dir}/${base}.${ext}" "${dest_dir}/${base}.${ext}.tmp"
        mv -f "${dest_dir}/${base}.${ext}.tmp" "${dest_dir}/${base}.${ext}"
      done
      echo "[robolectric-prefetch] Verified & installed ${ARTIFACT_ID}:${ver} from ${clean_repo}"
      return 0
    fi

    echo "[robolectric-prefetch] Artifact validation failed from ${clean_repo}; trying next mirror..." >&2
  done

  echo "[robolectric-prefetch] ERROR: Unable to fetch and verify ${ARTIFACT_ID}:${ver} from any configured repository." >&2
  return 1
}

echo "[robolectric-prefetch] Target local Maven repository: ${M2_DIR}"
for ver in $ARTIFACTS_RAW; do
  fetch_artifact "$ver"
done
echo "[robolectric-prefetch] All Robolectric SDK artifacts are verified and ready."
