'use strict';

// V5.7.2. yt-dlp unpacks itself into a folder of the app's own, given to it as
// TEMP and TMP, and that folder goes once the run has closed: a cancelled
// yt-dlp no longer leaves its 29 MB _MEI folder loose in %TEMP%. A folder a
// running program still holds is never removed, by the run or by the sweep.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('../dev/testTemp');

// As in tempFiles571: this process's TEMP is a folder of the test's own, so
// the real %TEMP% is never touched, also not by the real yt-dlp run below.
const FAKE_TEMP = tempDir('lwc-ytdlptemp572-');
process.env.TEMP = FAKE_TEMP;
process.env.TMP = FAKE_TEMP;
const tempFiles = require('../src/tempFiles');
const { runProcess, ProcessCancelledError } = require('../src/processRunner');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const YT_DLP = path.join(ROOT, 'tools', 'yt-dlp.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const listed = () => {
  try {
    return fs.readdirSync(tempFiles.dir());
  } catch {
    return [];
  }
};

test('yt-dlp gets a folder of its own as TEMP and TMP, and done removes it', async () => {
  const own = tempFiles.toolRun('C:\\Program Files\\LWClipper\\tools\\yt-dlp.exe');
  assert.ok(own.env, 'yt-dlp gets an environment of its own');
  assert.equal(own.env.TEMP, own.folder);
  assert.equal(own.env.TMP, own.folder);
  assert.equal(own.env.PATH, process.env.PATH, 'the rest of the environment as it is');
  assert.equal(path.dirname(own.folder), tempFiles.dir());
  assert.match(path.basename(own.folder), /^ytdlp-\d+-\d+$/);
  assert.ok(!path.basename(own.folder).includes('-' + process.pid + '-'),
    'no process id: the exit sweep leaves a yt-dlp that outlives the app');
  assert.ok(fs.statSync(own.folder).isDirectory());

  // What a killed run leaves: an unpacked _MEI folder.
  const mei = path.join(own.folder, '_MEI12345');
  fs.mkdirSync(mei);
  fs.writeFileSync(path.join(mei, 'python312.dll'), 'x');
  const first = own.done();
  assert.equal(own.done(), first, 'done twice is one removal');
  assert.equal(await first, true);
  assert.equal(fs.existsSync(own.folder), false);
  assert.deepEqual(listed().filter((n) => /^(ytdlp|gone)-/.test(n)), []);
});

test('the updated copy counts as yt-dlp too, and nothing else does', async () => {
  const copy = tempFiles.toolRun('C:\\Users\\x\\AppData\\Local\\LWClipper\\tools\\YT-DLP.EXE');
  assert.ok(copy.env);
  await copy.done();
  const before = listed();
  for (const exe of ['C:\\tools\\ffmpeg.exe', 'C:\\tools\\ffprobe.exe', '', null]) {
    const run = tempFiles.toolRun(exe);
    assert.equal(run.env, undefined, String(exe) + ' starts with the environment as it is');
    assert.equal(await run.done(), true);
  }
  assert.deepEqual(listed(), before, 'no folder made for another tool');
});

test('free removes what nobody holds and answers true for what is gone already', () => {
  const d = path.join(tempFiles.dir(), 'ytdlp-1-1');
  fs.mkdirSync(path.join(d, '_MEI1', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(d, '_MEI1', 'lib', 'a.pyd'), 'x');
  assert.equal(tempFiles.free(d), true);
  assert.equal(fs.existsSync(d), false);
  assert.equal(tempFiles.free(d), true);
  assert.deepEqual(listed().filter((n) => /^gone-/.test(n)), []);
});

test('every place that starts yt-dlp starts it with its own folder and removes it', () => {
  const runner = read('src/processRunner.js');
  assert.match(runner, /const own = tempFiles\.toolRun\(exePath\)/);
  assert.match(runner, /spawn\(exePath, args, \{ windowsHide: true, env: own\.env \}\)/);
  assert.match(runner, /child\.on\('close', \(code\) => \{\s*own\.done\(\);/);
  assert.match(runner, /child\.on\('error', \(err\) => \{\s*own\.done\(\);/);

  const main = read('main.js');
  const about = main.slice(main.indexOf('function toolVersion('), main.indexOf("ipcMain.handle('app:about'"));
  assert.match(about, /const own = tempFiles\.toolRun\(exe\)/);
  assert.match(about, /spawn\(exe, args, \{ windowsHide: true, env: own\.env \}\)/);
  assert.match(about, /child\.on\('close', \(\) => \{\s*clearTimeout\(timer\);\s*own\.done\(\);/);

  const paths = read('src/toolPaths.js');
  const version = paths.slice(paths.indexOf('function ytDlpVersionSync('), paths.indexOf('const findBundledYtDlp'));
  assert.match(version, /const own = tempFiles\.toolRun\(exe\)/);
  assert.match(version, /env: own\.env/);
  assert.match(version, /finally \{\s*own\.done\(\);/);

  // No other yt-dlp start anywhere in the app.
  for (const f of ['main.js', ...fs.readdirSync(path.join(ROOT, 'src')).map((n) => 'src/' + n)]) {
    if (!f.endsWith('.js')) continue;
    const text = read(f);
    for (const m of text.matchAll(/\b(spawn|spawnSync|execFile|execFileSync)\(\s*([A-Za-z_.]+)/g)) {
      if (/yt-?dlp/i.test(m[2])) assert.fail(f + ' starts ' + m[2] + ' without toolRun');
    }
  }
});

test('a cancelled real yt-dlp leaves nothing, and the sweep leaves it alone while it runs',
  { skip: process.platform !== 'win32' || !fs.existsSync(YT_DLP) ? 'needs tools\\yt-dlp.exe on Windows' : false, timeout: 60000 },
  async () => {
    const token = { cancelled: false };
    // A batch file read from stdin, which runProcess leaves open: yt-dlp waits
    // there for good, without the network, until it is killed.
    const run = runProcess(YT_DLP, ['--batch-file', '-', '--simulate'], null, token);
    run.catch(() => {});

    try {
      let folder = null;
      for (let i = 0; i < 100 && !folder; i++) {
        await sleep(200);
        const own = listed().filter((n) => /^ytdlp-/.test(n));
        const withMei = own.find((n) => fs.readdirSync(path.join(tempFiles.dir(), n)).some((m) => m.startsWith('_MEI')));
        if (withMei) folder = path.join(tempFiles.dir(), withMei);
      }
      assert.ok(folder, 'yt-dlp unpacked into the folder it was given');
      await sleep(2000); // its Python up and holding its files

      // The sweep at start, as if the folder were hours old: a running
      // yt-dlp's folder is not pulled out from under it, not even in part. A
      // plain delete takes every file that is not locked and only then fails
      // (measured: 42 of 162 entries).
      const files = () => fs.readdirSync(folder, { recursive: true }).length;
      const held = files();
      assert.ok(held > 100, 'a whole unpacked yt-dlp, ' + held + ' entries');
      tempFiles.sweep(0, Date.now() + 1000);
      assert.ok(fs.existsSync(folder), 'the sweep left the folder of a running yt-dlp');
      assert.equal(files(), held, 'and every file in it');
    } finally {
      // Cancel, as main.js job:cancel does it: the flag, then taskkill /T /F.
      // Also when an assertion above failed, or the waiting yt-dlp would keep
      // this test file from ever ending.
      token.cancelled = true;
      token.kill();
    }
    await assert.rejects(run, ProcessCancelledError);

    for (let i = 0; i < 30 && listed().some((n) => /^(ytdlp|gone)-/.test(n)); i++) await sleep(100);
    assert.deepEqual(listed().filter((n) => /^(ytdlp|gone)-/.test(n)), [], 'nothing of the run is left');
    assert.deepEqual(fs.readdirSync(FAKE_TEMP).filter((n) => n.startsWith('_MEI')), [], 'nothing loose in TEMP');
  });
