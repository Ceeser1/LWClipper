'use strict';

/**
 * V5.7.1. Every temporary file the app writes goes in one folder of its own,
 * %TEMP%\LWClipper, and not loose in %TEMP%.
 *
 * Three things put files there: an export (the filter graph when it is too long
 * for a command line, and the table an HDR source is converted with), and
 * Delete App files (the small script that removes the app's folder once the app
 * has closed). Each is deleted by whoever made it once it is done with, errors
 * and a cancelled export included. Two sweeps catch what a crash or a killed
 * process left behind:
 *
 * - at start, anything in the folder older than an hour (`sweep`). An hour is
 *   far longer than any file here is needed: an export's files are read by
 *   ffmpeg as it starts, and the removal script is gone within a minute.
 * - at a normal exit, whatever this run made and did not get to delete
 *   (`clearOwn`). Only this run's: a second instance, a test instance for one,
 *   can be exporting at the same moment, and its files are its own business.
 *   A run's files carry its process id in their name for that.
 *
 * The removal script is left out of `clearOwn` on purpose. It is still running
 * when the app exits, and cmd reads a batch file line by line as it goes, so
 * deleting it then would stop it halfway. It deletes itself when it is done.
 *
 * os.tmpdir() is the same folder as Electron's getPath('temp'), and asking os
 * keeps this module usable without Electron (the build scripts, the tests).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const FOLDER = 'LWClipper';
const MAX_AGE_MS = 60 * 60 * 1000;

let made = 0;

/** The folder, made if it is not there. */
function dir() {
  const d = path.join(os.tmpdir(), FOLDER);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/**
 * A path for a new temporary file, `<label>-<pid>-<time>-<n><ext>`. Nothing is
 * written; the caller writes it and deletes it. `label` is lower case letters
 * and digits only, which is what lets `clearOwn` tell this run's files apart.
 */
function file(label, ext = '') {
  made += 1;
  return path.join(dir(), label + '-' + process.pid + '-' + Date.now() + '-' + made + ext);
}

/**
 * A path for a file that must outlive this run: carries no process id, so
 * `clearOwn` leaves it, and only `sweep` takes it if it is ever left behind.
 */
function lasting(label, ext = '') {
  made += 1;
  return path.join(dir(), label + '-' + Date.now() + '-' + made + ext);
}

/** Deletes one file or folder, quietly: already gone, or still held open. */
function remove(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** The folder's entries, or none when it does not exist yet. */
function entries() {
  const d = path.join(os.tmpdir(), FOLDER);
  try {
    return fs.readdirSync(d).map((name) => ({ name, full: path.join(d, name) }));
  } catch {
    return [];
  }
}

/**
 * Deletes everything in the folder last changed more than `maxAgeMs` ago.
 * Returns how many entries went. Called once at start.
 */
function sweep(maxAgeMs = MAX_AGE_MS, now = Date.now()) {
  let gone = 0;
  for (const { full } of entries()) {
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (now - stat.mtimeMs > maxAgeMs && remove(full)) gone += 1;
  }
  return gone;
}

/** Deletes whatever this run made with `file`. Returns how many went. */
function clearOwn(pid = process.pid) {
  const mine = new RegExp('^[a-z0-9]+-' + pid + '-');
  let gone = 0;
  for (const { name, full } of entries()) {
    if (mine.test(name) && remove(full)) gone += 1;
  }
  return gone;
}

module.exports = {
  FOLDER, MAX_AGE_MS, dir, file, lasting, remove, sweep, clearOwn,
};
