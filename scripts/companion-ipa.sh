#!/usr/bin/env bash
#
# companion-ipa.sh — build the iPhone + Watch companion for TestFlight.
#
#   scripts/companion-ipa.sh archive   compile only; needs no Apple account
#   scripts/companion-ipa.sh upload    sign that archive, check it, upload it
#
# "upload" signs with Apple's cloud-managed certificate, so no certificate has
# to exist on this Mac. It reads an App Store Connect API key with the Admin
# role from ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 (the contents of the .p8).
#
set -euo pipefail
cd "$(dirname "$0")/../companion"

TEAM=79SP7TM5PH
OUT="${OUT:-$PWD/build}"
ARCHIVE="$OUT/Cenno.xcarchive"
APP="$ARCHIVE/Products/Applications/CennoiPhone.app"
WATCH="$APP/Watch/CennoWatch.app"

die() { echo "error: $*" >&2; exit 1; }
plist() { /usr/libexec/PlistBuddy -c "Print :$2" "$1"; }

# Ad-hoc sign one bundle with its entitlements. The export step reads the
# entitlements to grant from the archive's signature, and an archive compiled
# without signing has none: iCloud would silently be missing from the upload.
adhoc() { # <bundle> <entitlements file>
  local id ents="$OUT/$(basename "$1").entitlements"
  id="$(plist "$1/Info.plist" CFBundleIdentifier)"
  cp "$2" "$ents"
  plutil -insert application-identifier -string "$TEAM.$id" "$ents"
  plutil -insert 'com\.apple\.developer\.team-identifier' -string "$TEAM" "$ents"
  codesign --force --sign - --entitlements "$ents" "$1"
}

archive() {
  rm -rf "$OUT" && mkdir -p "$OUT"
  xcodebuild archive -quiet \
    -project CennoCompanion.xcodeproj -scheme CennoiPhone \
    -configuration Release -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVE" CODE_SIGNING_ALLOWED=NO
  [[ -d "$WATCH" ]] || die "the archive has no Watch app"

  local fw
  for fw in "$WATCH"/Frameworks/*.framework "$APP"/Frameworks/*.framework; do
    [[ -d "$fw" ]] && codesign --force --sign - "$fw"
  done
  adhoc "$WATCH" Sources/Watch/CennoWatch.entitlements
  adhoc "$APP" Sources/iPhone/CennoiPhone.Release.entitlements
  codesign --verify --deep --strict "$APP"

  local b
  for b in "$APP" "$WATCH"; do
    echo "$(plist "$b/Info.plist" CFBundleIdentifier)" \
      "$(plist "$b/Info.plist" CFBundleShortVersionString)" \
      "($(plist "$b/Info.plist" CFBundleVersion))"
  done
  [[ "$(plist "$APP/Info.plist" CFBundleVersion)" == \
     "$(plist "$WATCH/Info.plist" CFBundleVersion)" ]] ||
    die "the iPhone and Watch apps have different build numbers"
}

# Fail unless a signed bundle can reach the live iCloud database.
check_signed() { # <bundle>
  local ents="$OUT/signed.plist" k='com.apple.developer.icloud'
  codesign --verify --strict "$1"
  codesign -d --entitlements - --xml "$1" 2>/dev/null >"$ents"
  plutil -p "$ents"
  [[ "$(plist "$ents" "$k-container-environment")" == Production ]] ||
    die "$(basename "$1") does not use the Production iCloud database"
  [[ "$(plist "$ents" "$k-container-identifiers:0")" == iCloud.app.cenno ]] ||
    die "$(basename "$1") does not have the iCloud.app.cenno container"
}

upload() {
  [[ -d "$APP" ]] || die "run '$0 archive' first"
  local v
  for v in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_P8; do
    [[ -n "${!v:-}" ]] || die "missing $v"
  done

  KEYS="$(mktemp -d)"
  trap 'rm -rf "$KEYS"' EXIT
  local key="$KEYS/AuthKey_$ASC_KEY_ID.p8"
  (umask 077 && printf '%s\n' "$ASC_KEY_P8" >"$key")

  cat >"$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>export</string>
	<key>teamID</key><string>$TEAM</string>
	<key>signingStyle</key><string>automatic</string>
	<key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
PLIST
  xcodebuild -exportArchive -archivePath "$ARCHIVE" \
    -exportOptionsPlist "$OUT/ExportOptions.plist" -exportPath "$OUT/export" \
    -allowProvisioningUpdates -authenticationKeyPath "$key" \
    -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID"

  local ipa=("$OUT"/export/*.ipa)
  ditto -xk "${ipa[0]}" "$OUT/ipa"
  check_signed "$OUT/ipa/Payload/CennoiPhone.app"
  check_signed "$OUT/ipa/Payload/CennoiPhone.app/Watch/CennoWatch.app"

  API_PRIVATE_KEYS_DIR="$KEYS" xcrun altool --upload-app -t ios \
    -f "${ipa[0]}" --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"
}

case "${1:-}" in
  archive | upload) "$1" ;;
  *) die "usage: $0 archive|upload" ;;
esac
