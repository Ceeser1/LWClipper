'use strict';

// V5.7.1. The app's temporary files: one folder of their own, a sweep at start
// for what is an hour old, this run's own at exit, and nothing else in the app
// writing loose into %TEMP%.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('../dev/testTemp');

// os.tmpdir() reads TEMP each time it is asked, so this process's TEMP points
// at a folder of the test's own and the real %TEMP%\LWClipper is never touched.
const FAKE_TEMP = tempDir('lwc-temp571-');
process.env.TEMP = FAKE_TEMP;
process.env.TMP = FAKE_TEMP;
const tempFiles = require('../src/tempFiles');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function clear() {
  fs.rmSync(path.join(FAKE_TEMP, tempFiles.FOLDER), { recursive: true, force: true });
}

function age(file, ms) {
  const then = new Date(Date.now() - ms);
  fs.utimesSync(file, then, then);
}

test('the folder is LWClipper inside TEMP and is made when asked for', () => {
  clear();
  const d = tempFiles.dir();
  assert.equal(d, path.join(FAKE_TEMP, 'LWClipper'));
  assert.ok(fs.statSync(d).isDirectory());
});

test('file names carry the label, this process id and never repeat', () => {
  const a = tempFiles.file('graph', '.txt');
  const b = tempFiles.file('graph', '.txt');
  assert.notEqual(a, b);
  assert.equal(path.dirname(a), tempFiles.dir());
  assert.match(path.basename(a), new RegExp('^graph-' + process.pid + '-\\d+-\\d+\\.txt$'));
  assert.equal(fs.existsSync(a), false, 'a path only, nothing written');
  const kept = tempFiles.lasting('remove', '.cmd');
  assert.match(path.basename(kept), /^remove-\d+-\d+\.cmd$/);
  assert.ok(!path.basename(kept).includes('-' + process.pid + '-'));
});

test('clearOwn takes this run\'s files and leaves another run\'s and the lasting ones', () => {
  clear();
  const mine = tempFiles.file('graph', '.txt');
  const mineSpilt = mine + '.0'; // spillGraph's earlier graphs
  const other = path.join(tempFiles.dir(), 'graph-' + (process.pid + 1) + '-1-1.txt');
  const script = tempFiles.lasting('remove', '.cmd');
  for (const f of [mine, mineSpilt, other, script]) fs.writeFileSync(f, 'x');
  assert.equal(tempFiles.clearOwn(), 2);
  assert.equal(fs.existsSync(mine), false);
  assert.equal(fs.existsSync(mineSpilt), false);
  assert.ok(fs.existsSync(other), 'another instance may be exporting');
  assert.ok(fs.existsSync(script), 'still running after the app has gone');
});

test('a pid that is the start of another pid is not mistaken for it', () => {
  clear();
  const longer = path.join(tempFiles.dir(), 'graph-' + process.pid + '7-1-1.txt');
  fs.writeFileSync(longer, 'x');
  assert.equal(tempFiles.clearOwn(), 0);
  assert.ok(fs.existsSync(longer));
});

test('sweep takes what is over an hour old, files and folders, and leaves the rest', () => {
  clear();
  const d = tempFiles.dir();
  const old = path.join(d, 'graph-1-1-1.txt');
  const fresh = path.join(d, 'graph-2-2-2.txt');
  const oldDir = path.join(d, 'leftover');
  fs.writeFileSync(old, 'x');
  fs.writeFileSync(fresh, 'x');
  fs.mkdirSync(oldDir);
  fs.writeFileSync(path.join(oldDir, 'inside.txt'), 'x');
  age(old, tempFiles.MAX_AGE_MS + 60000);
  age(oldDir, tempFiles.MAX_AGE_MS + 60000);
  age(fresh, tempFiles.MAX_AGE_MS - 60000);
  assert.equal(tempFiles.sweep(), 2);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(oldDir), false);
  assert.ok(fs.existsSync(fresh));
});

test('sweep and clearOwn are quiet when the folder was never made', () => {
  clear();
  assert.equal(tempFiles.sweep(), 0);
  assert.equal(tempFiles.clearOwn(), 0);
  assert.equal(tempFiles.remove(path.join(FAKE_TEMP, 'not-there')), true);
});

test('nothing in the app writes loose into TEMP any more', () => {
  for (const f of ['main.js', 'src/composer.js', 'scripts/make-splash.js']) {
    const s = read(f);
    assert.ok(!/os\.tmpdir\(\)|getPath\('temp'\)/.test(s), f + ' asks for TEMP itself');
    assert.ok(s.includes('tempFiles.'), f + ' goes through tempFiles');
  }
  const src = fs.readdirSync(path.join(ROOT, 'src')).filter((n) => n.endsWith('.js') && n !== 'tempFiles.js');
  for (const n of src) {
    assert.ok(!/os\.tmpdir\(\)|getPath\('temp'\)/.test(read('src/' + n)), 'src/' + n + ' asks for TEMP itself');
  }
});

test('main sweeps at start and clears its own at exit; the export cleans up in its finally', () => {
  const main = read('main.js');
  assert.ok(/tempFiles\.sweep\(\);\n[\s\S]*?startSession\(\);/.test(main));
  assert.ok(/app\.on\('will-quit'[\s\S]*?tempFiles\.clearOwn\(\);\n\}\);/.test(main));
  assert.ok(main.includes("tempFiles.lasting('remove', '.cmd')"));
  const composer = read('src/composer.js');
  const at = composer.indexOf('async function render(');
  const body = composer.slice(at, composer.indexOf('\nmodule.exports', at));
  const tryAt = body.indexOf('  try {\n    const withLuts');
  assert.ok(tryAt > 0, 'the files are written inside the try');
  assert.ok(body.indexOf('writeFileSync') > tryAt);
  assert.ok(body.includes('tempFiles.remove(g.file)'));
});

test('no test makes its folders loose in TEMP', () => {
  for (const n of fs.readdirSync(path.join(ROOT, 'test')).filter((x) => x.endsWith('.js'))) {
    assert.ok(!/mkdtempSync\(path\.join\(os\.tmpdir\(\)/.test(read('test/' + n)), 'test/' + n);
  }
});
