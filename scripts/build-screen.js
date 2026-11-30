// Builds bin/ios-screen (H.264 mirroring helper) on macOS. Needs only Command Line Tools.
const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const quiet = process.argv.includes('--quiet');
const say = (m) => console.log(`[ios-screen] ${m}`);

if (process.platform !== 'darwin') { if (!quiet) say('macOS only; other hosts use MJPEG.'); process.exit(0); }
const sh = (c) => { try { return execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (_) { return ''; } };
const swiftc = sh('xcrun --find swiftc') || sh('which swiftc');
if (!swiftc) {
  say('Swift compiler not found. For 60 fps video run:  xcode-select --install   (Command Line Tools, not Xcode), then  npm run build:screen');
  process.exit(0);
}
// Go through xcrun so the compiler finds the macOS SDK and Swift standard library
const sdk = sh('xcrun --sdk macosx --show-sdk-path');
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const cmd = `xcrun --sdk macosx swiftc -O ${sdk ? `-sdk "${sdk}"` : ''} -target ${arch}-apple-macos13.0 native/ios-screen.swift -o bin/ios-screen`;
if (!quiet) say(cmd);
fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
try {
  execSync(cmd, { cwd: root, stdio: 'inherit' });
  say('built bin/ios-screen — live video enabled');
} catch (e) {
  say('build failed (see errors above). The farm still works with MJPEG.');
  say(`Tools: ${swiftc}  SDK: ${sdk || 'not found'}  (xcode-select -p: ${sh('xcode-select -p') || '?'})`);
  if (!quiet) process.exit(1);
}
