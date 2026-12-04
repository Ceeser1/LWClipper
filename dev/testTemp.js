'use strict';

/**
 * V5.7.1. The tests' temporary folders, all of them under one folder of their
 * own, %TEMP%\LWClipper-tests, and removed again when the test file that made
 * them ends.
 *
 * Until 5.7.1 most tests made theirs loose in %TEMP% and never removed them,
 * a fresh set on every run of `npm test`: nearly 20,000 lwc-* folders there by
 * 2026-12-04. A test that tidies up after itself still may; removing a folder
 * that is already gone costs nothing.
 *
 * `node --test` runs each test file in a process of its own, so the end of the
 * process is the end of the file. A file that is killed or crashes leaves its
 * folders behind; the next test file to load this takes anything in the folder
 * older than an hour, which no test run comes near.
 *
 * Kept outside test/: `node --test` runs every .js file under a folder named
 * test as a test file.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(os.tmpdir(), 'LWClipper-tests');
const MAX_AGE_MS = 60 * 60 * 1000;

const made = [];

function quietRemove(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    // Still held open by something; the sweep takes it on a later run.
  }
}

function sweep(now = Date.now()) {
  let names;
  try {
    names = fs.readdirSync(ROOT);
  } catch {
    return;
  }
  for (const name of names) {
    const full = path.join(ROOT, name);
    try {
      if (now - fs.statSync(full).mtimeMs > MAX_AGE_MS) quietRemove(full);
    } catch {
      // Gone since the listing.
    }
  }
}

/** A new, empty folder named `<label><six random characters>`. */
function tempDir(label = 'lwc-') {
  fs.mkdirSync(ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, label));
  made.push(dir);
  return dir;
}

sweep();
process.on('exit', () => {
  for (const dir of made) quietRemove(dir);
});

module.exports = { ROOT, tempDir };
