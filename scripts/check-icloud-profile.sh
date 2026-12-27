#!/usr/bin/env bash
#
# check-icloud-profile.sh — is this provisioning profile able to authorize
# cenno's iCloud entitlements in a Developer ID build?
#
#   scripts/check-icloud-profile.sh <profile.provisionprofile> [signing identity]
#
# A profile that is expired, of the wrong type, or for another app or
# certificate still passes codesign and notarization, and then macOS kills the
# app at launch. So check it before spending a build on it.
set -euo pipefail

PROFILE="${1:?usage: check-icloud-profile.sh <profile> [signing identity]}"
IDENTITY="${2:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENTS="$ROOT/src-tauri/Entitlements.icloud.plist"
PB=/usr/libexec/PlistBuddy

fail() { echo "error: $PROFILE: $1" >&2; exit 1; }

[[ -f "$PROFILE" ]] || fail "no such file"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PLIST="$WORK/profile.plist"
security cms -D -i "$PROFILE" >"$PLIST" 2>/dev/null || fail "not a provisioning profile"

get() { "$PB" -c "Print :$1" "$PLIST" 2>/dev/null || true; }
want() { "$PB" -c "Print :$1" "$ENTS"; }

[[ "$(get ProvisionsAllDevices)" == "true" ]] ||
  fail "not a Developer ID profile (it is limited to registered devices or the App Store)"

EXPIRES="$(plutil -extract ExpirationDate raw "$PLIST")"
[[ "$EXPIRES" > "$(date -u +%Y-%m-%dT%H:%M:%SZ)" ]] || fail "expired on $EXPIRES"

APP_ID="$(want com.apple.application-identifier)"
[[ "$(get Entitlements:com.apple.application-identifier)" == "$APP_ID" ]] ||
  fail "is for '$(get Entitlements:com.apple.application-identifier)', not $APP_ID"

CONTAINER="$(want com.apple.developer.icloud-container-identifiers:0)"
get Entitlements:com.apple.developer.icloud-container-identifiers |
  grep -qE "^ *${CONTAINER//./\\.}\$" ||
  fail "does not include the iCloud container $CONTAINER"

# "*" when the App ID simply has iCloud enabled, else a list of services.
get Entitlements:com.apple.developer.icloud-services | grep -qE '^ *(\*|CloudKit)$' ||
  fail "does not allow CloudKit"

# The signing certificate itself must be listed in the profile.
if [[ -n "$IDENTITY" ]]; then
  # The identity may be a name or a SHA-1 hash; resolve it to the hash.
  HASH="$(security find-identity -v -p codesigning |
    awk -v id="$IDENTITY" 'index($0, id) { print $2; exit }')"
  [[ -n "$HASH" ]] || fail "signing identity '$IDENTITY' is not in the keychain"
  found=0
  for ((i = 0; ; i++)); do
    plutil -extract "DeveloperCertificates.$i" raw -o "$WORK/cert.b64" "$PLIST" >/dev/null 2>&1 || break
    CERT="$(base64 -D <"$WORK/cert.b64" | shasum -a 1 | awk '{ print toupper($1) }')"
    [[ "$CERT" == "$HASH" ]] && { found=1; break; }
  done
  ((found)) || fail "was not created for the signing certificate '$IDENTITY'"
fi

echo "ok: $(get Name), valid until $EXPIRES"
