// Everything printed to the terminal also goes to mobilefarm.log (overwritten on each start),
// along with the output of go-ios, adb and Appium, so a problem can be diagnosed afterwards.
const fs = require('fs');
const path = require('path');

const file = process.env.LOG_FILE || path.join(process.cwd(), 'mobilefarm.log');
let stream = null;
function write(line) { if (stream) stream.write(`${new Date().toISOString().slice(11, 23)} ${line}\n`); }
function tee() {
  try { stream = fs.createWriteStream(file, { flags: 'w', mode: 0o600 }); stream.on('error', () => { stream = null; }); } catch (_) { return; }
  for (const k of ['log', 'warn', 'error']) {
    const orig = console[k].bind(console);
    console[k] = (...a) => { orig(...a); write(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  }
  write(`mobilefarm ${require('../package.json').version}, node ${process.version}, ${process.platform} ${process.arch}`);
}
module.exports = { tee, write, file };
