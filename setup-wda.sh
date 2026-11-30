#!/usr/bin/env bash
# Sign Appium's prebuilt WebDriverAgent and install it on your iPhones. No Xcode needed.
# Uses only tools that ship with macOS (openssl, security, codesign, PlistBuddy) + go-ios.
#
# Run it from the ios-stf folder, more than once:
#   1st run  -> creates a certificate request and tells you what to do on developer.apple.com
#   2nd run  -> (after you drop the .cer and .mobileprovision into wda-signing/) signs + installs
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)/wda-signing"
OPENSSL=/usr/bin/openssl
mkdir -p "$DIR"
cd "$DIR"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

[[ "$(uname)" == "Darwin" ]] || die "Run this on your Mac."
command -v ios >/dev/null || die "go-ios not found. Install it first:  npm install -g go-ios"

udids() { ios list 2>/dev/null | grep -o '"deviceList":\[[^]]*\]' | grep -oE '[0-9A-Fa-f-]{24,}' || true; }

# ---------- step 1: private key + certificate request ----------
if [[ ! -f key.pem ]]; then
  bold "Step 1 of 2: creating your certificate request"
  read -r -p "Your Apple developer account email: " EMAIL
  $OPENSSL genrsa -out key.pem 2048 2>/dev/null
  $OPENSSL req -new -key key.pem -out request.certSigningRequest -subj "/emailAddress=$EMAIL/CN=ios-stf/C=IN"
  chmod 600 key.pem
fi

CER=""; PROFILE=""
for f in ./*.cer; do [[ -f "$f" && "$f" != ./ca-* && "$f" != *AppleWWDR* ]] && { CER="$f"; break; }; done
for f in ./*.mobileprovision; do [[ -f "$f" ]] && { PROFILE="$f"; break; }; done

if [[ -z "$CER" || -z "$PROFILE" ]]; then
  bold "Now do this on developer.apple.com (takes ~5 minutes):"
  cat <<EOF

 1. Certificates → +  → "Apple Development" → upload:
      $DIR/request.certSigningRequest
    Download the .cer file and put it in:  $DIR/

 2. Devices → +  → register each iPhone. Their UDIDs (phones plugged in now):
$(udids | sed 's/^/      /')
$( [[ -n "$(udids)" ]] || echo "      (none found — plug in an iPhone and tap Trust, then run: ios list)" )

 3. Identifiers → +  → App IDs → App → "Wildcard", Bundle ID:  *
    (skip if you already have a wildcard App ID)

 4. Profiles → +  → "iOS App Development" → pick the wildcard App ID,
    the certificate from step 1, and all your devices.
    Download the .mobileprovision file and put it in:  $DIR/

Then run this script again:  ./setup-wda.sh
EOF
  open "$DIR" 2>/dev/null || true
  exit 0
fi

# ---------- step 2: sign + install ----------
bold "Step 2 of 2: signing WebDriverAgent"

# Read the profile
security cms -D -i "$PROFILE" > profile.plist
PB=/usr/libexec/PlistBuddy
TEAM=$($PB -c 'Print :TeamIdentifier:0' profile.plist)
APPID=$($PB -c 'Print :Entitlements:application-identifier' profile.plist)
APPID_SUFFIX=${APPID#"$TEAM."}
PROFILE_DEVICES=$($PB -c 'Print :ProvisionedDevices' profile.plist 2>/dev/null || true)

if [[ "$APPID_SUFFIX" == "*" ]]; then
  BUNDLE=com.facebook.WebDriverAgentRunner.xctrunner
elif [[ "$APPID_SUFFIX" == *"*" ]]; then
  BUNDLE="${APPID_SUFFIX%\*}WebDriverAgentRunner.xctrunner"
else
  BUNDLE="$APPID_SUFFIX"
fi
echo "Team $TEAM, bundle id $BUNDLE"

# Download Appium's prebuilt (unsigned) WDA
rm -rf WebDriverAgentRunner-Runner.app wda.zip
echo "Downloading WebDriverAgent..."
curl -fsSL -o wda.zip https://github.com/appium/WebDriverAgent/releases/latest/download/WebDriverAgentRunner-Runner.zip
unzip -q wda.zip
APP="$DIR/WebDriverAgentRunner-Runner.app"
find "$APP" -name '*.dSYM' -prune -exec rm -rf {} +

# Bundle ids (only change anything if the profile isn't a full wildcard)
$PB -c "Set :CFBundleIdentifier $BUNDLE" "$APP/Info.plist"
$PB -c "Set :CFBundleIdentifier ${BUNDLE%.xctrunner}" "$APP/PlugIns/WebDriverAgentRunner.xctest/Info.plist"

# Entitlements from the profile, pinned to our bundle id
$PB -x -c 'Print :Entitlements' profile.plist > entitlements.plist
$PB -c "Set :application-identifier $TEAM.$BUNDLE" entitlements.plist
cp "$PROFILE" "$APP/embedded.mobileprovision"

# Put the signing identity in your login keychain (same place Xcode keeps it)
LOGIN_KC="$HOME/Library/Keychains/login.keychain-db"
KPW=$($OPENSSL rand -hex 12)
trap 'rm -f sign.p12' EXIT

$OPENSSL x509 -inform DER -in "$CER" -out cert.pem 2>/dev/null || $OPENSSL x509 -in "$CER" -out cert.pem
$OPENSSL pkcs12 -export -inkey key.pem -in cert.pem -out sign.p12 -passout "pass:$KPW"
echo "Your certificate was issued by: $($OPENSSL x509 -in cert.pem -noout -issuer | sed 's/.*OU *= *\([^,/]*\).*/\1/')"

# Apple's intermediates (G3 is the usual one; missing ones are skipped)
for c in AppleWWDRCAG3 AppleWWDRCAG4 AppleWWDRCAG5 AppleWWDRCAG6; do
  [[ -s "ca-$c.cer" ]] || curl -fsSL -o "ca-$c.cer" "https://www.apple.com/certificateauthority/$c.cer" 2>/dev/null || rm -f "ca-$c.cer"
done
for f in ca-*.cer; do [[ -f "$f" ]] && security import "$f" -k "$LOGIN_KC" >/dev/null 2>&1 || true; done
security import sign.p12 -k "$LOGIN_KC" -P "$KPW" -T /usr/bin/codesign -T /usr/bin/security >/dev/null 2>&1 || true

# The identity is your certificate's SHA-1 fingerprint
IDENTITY=$($OPENSSL x509 -in cert.pem -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')
VALID_IDS=$(security find-identity -v -p codesigning || true)
if [[ "$VALID_IDS" != *"$IDENTITY"* ]]; then
  echo; security find-identity -p codesigning | grep -i "$IDENTITY" || true
  die "macOS doesn't see a valid signing identity for your certificate (see the line above). Paste this output to Claude."
fi

echo
echo "If macOS asks for your login password for \"codesign\", enter it and click \"Always Allow\"."
sign() { codesign --force --timestamp=none -s "$IDENTITY" "$@"; }
# inside-out: frameworks, then the test bundle, then the app
while IFS= read -r f; do sign "$f"; done < <(find "$APP" \( -name '*.framework' -o -name '*.dylib' \) | awk '{print length, $0}' | sort -rn | cut -d' ' -f2-)
sign "$APP/PlugIns/WebDriverAgentRunner.xctest"
sign --entitlements entitlements.plist "$APP"
codesign --verify --deep --strict "$APP" && echo "Signed OK"

# ---------- install on every connected phone ----------
DEVICES=$(udids)
[[ -n "$DEVICES" ]] || die "Signed, but no iPhone is plugged in. Plug one in and run:  ios install --path=\"$APP\""
for U in $DEVICES; do
  if [[ -n "$PROFILE_DEVICES" ]] && ! grep -qi "${U}" <<<"$PROFILE_DEVICES"; then
    echo "WARNING: ${U} is not in your provisioning profile. Add it on developer.apple.com, re-download the profile, run again."
    continue
  fi
  echo "Installing on ${U}..."
  ios install --path="$APP" --udid="${U}"
done

# Hand the signed app to the hub, so every machine in the farm installs it on its own iPhones
ROOT="$(dirname "$DIR")"
if [[ -f "$ROOT/mobilefarm.js" ]] && command -v node >/dev/null; then
  (cd "$ROOT" && node mobilefarm.js add-wda "$APP" --bundle-id "$BUNDLE") || echo "Could not store it on the hub; run: npm run add-wda -- \"$APP\""
fi

bold "Done."
cat <<EOF
On each iPhone: Settings → Privacy & Security → Developer Mode → On (it restarts once).
iOS 17+: keep  sudo ios tunnel start  running on each machine with iPhones.

Start (or restart) the farm:  npm start
New iPhone later? Add its ID at developer.apple.com, download the profile into wda-signing/, run this script again.
EOF
