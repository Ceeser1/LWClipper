'use strict';

// V5.8. A file's second, third and later sound tracks as files of their own.
//
// The user: "files can have 2 audio tracks, but LWClipper only ever imports
// one". The export reads any track straight out of the file (composer.js,
// `0:a:1`), and so does the waveform. The preview cannot: an <audio> element
// given a file plays one track of it, and choosing which is behind an
// experimental Chromium switch that was not relied on. So a row of a file
// with several tracks is given its track alone, copied out of the file once
// and kept here, which also plays a track Chromium has no decoder for (AC-3,
// DTS).
//
// The first track as well as the later ones. Which track an element plays of
// a whole file is not "the first": measured in the window (dev/harness/
// audio58.js), a file whose second track is marked as its default sounded the
// second on the row of the first, while the export mixed the first. A file
// with one sound track has no such choice in it and is played as it always
// was, from the file itself.
//
// Derived data, like the waveforms and the thumbnails beside it: keyed by the
// file's path, size and time, so a file that changed is copied afresh, kept
// from one run to the next, and emptied by "Clear cache" (main.js). Nothing
// in it is anyone's work; a copy that is gone is made again the next time its
// row is shown.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const toolPaths = require('./toolPaths');

function tracksPath() {
  return path.join(app.getPath('userData'), 'soundtracks');
}

function tracksDir() {
  const dir = tracksPath();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A sound track's number as ffmpeg counts them: a whole number from 0. */
function streamOf(stream) {
  const n = Number(stream);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** What names one track of one file as it is now, without an extension. */
function keyFor(filePath, stream) {
  const st = fs.statSync(filePath);
  return crypto.createHash('sha1')
    .update([String(filePath).toLowerCase(), st.size, Math.round(st.mtimeMs), 'a' + streamOf(stream)].join('|'))
    .digest('hex');
}

// What an <audio> element plays out of a file that holds nothing else, and
// seeks in exactly: the track is copied as it is, which takes a second or two
// for an hour of it. Anything else (AC-3 and DTS, which Chromium does not
// decode at all; MP3 and raw samples, which it does, but an MP3 on its own has
// no index to seek by) is written as FLAC, which loses nothing.
const COPIED = { aac: '.m4a', opus: '.webm', vorbis: '.webm' };
const ENCODED = '.flac';
const EXTENSIONS = ['.m4a', '.webm', '.flac'];

/** How a track of this codec is written: `{ ext, copy }`. */
function planFor(codec) {
  const ext = COPIED[String(codec || '').toLowerCase()];
  return ext ? { ext, copy: true } : { ext: ENCODED, copy: false };
}

/**
 * The ffmpeg arguments that write one sound track of a file to `out`.
 *
 * Copied, the track keeps its own timestamps. Encoded, it is laid against the
 * file's zero first (first_pts=0), so a track that starts a moment into the
 * file starts as far into its copy.
 */
function trackArgs(filePath, stream, out, copy) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-i', filePath,
    '-map', '0:a:' + streamOf(stream),
    '-vn', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
  ];
  if (copy) {
    args.push('-c:a', 'copy');
    if (path.extname(out).toLowerCase() === '.m4a') args.push('-movflags', '+faststart');
  } else {
    args.push('-af', 'aresample=async=1:first_pts=0', '-c:a', 'flac', '-compression_level', '2');
  }
  args.push(out);
  return args;
}

/** The copy of this track that is already there, or null. */
function existing(dir, key) {
  for (const ext of EXTENSIONS) {
    const file = path.join(dir, key + ext);
    try {
      if (fs.statSync(file).size > 0) return file;
    } catch {
      // Not this one.
    }
  }
  return null;
}

const running = new Set();   // the ffmpeg processes writing a copy now
const flights = new Map();   // key -> the promise of the copy being written

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const ffmpeg = toolPaths.findFfmpeg();
    if (!ffmpeg) return reject(new Error('ffmpeg.exe was not found alongside the app.'));
    const child = spawn(ffmpeg, args, { windowsHide: true });
    running.add(child);
    const stderr = [];
    child.stderr.on('data', (d) => {
      stderr.push(String(d));
      if (stderr.length > 40) stderr.shift();
    });
    child.on('error', (e) => {
      running.delete(child);
      reject(e);
    });
    child.on('close', (code) => {
      running.delete(child);
      if (child.lwcStopped) return reject(stoppedError());
      if (code !== 0) return reject(new Error(stderr.join('').trim() || 'ffmpeg exit code ' + code));
      resolve();
    });
  });
}

function stoppedError() {
  const err = new Error('The sound track copy was stopped.');
  err.stopped = true;
  return err;
}

function quietUnlink(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // Not there, or still held; "Clear cache" takes it later.
  }
}

/**
 * One way of writing the copy, to a name of its own first and under its real
 * name only once it is whole: a copy cut short by a crash or a cancel is then
 * never taken for the track.
 */
async function write(filePath, stream, dir, key, plan) {
  const part = path.join(dir, key + '.part' + plan.ext);
  const file = path.join(dir, key + plan.ext);
  try {
    await runFfmpeg(trackArgs(filePath, stream, part, plan.copy));
    if (!(fs.statSync(part).size > 0)) throw new Error('ffmpeg wrote no sound.');
    fs.renameSync(part, file);
    return file;
  } catch (e) {
    quietUnlink(part);
    throw e;
  }
}

/**
 * The path of a file holding sound track `stream` of `filePath` and nothing
 * else, made now when it is not there yet. `codec` is the track's codec as
 * ffprobe names it. Two requests for one track share one copy being written.
 * Throws when the file has no such track or ffmpeg cannot read it; `stopped`
 * is true on the error when the copy was ended on purpose.
 */
async function trackFor(filePath, stream, codec) {
  const dir = tracksDir();
  const key = keyFor(filePath, stream);
  const have = existing(dir, key);
  if (have) return have;
  if (flights.has(key)) return flights.get(key);
  const job = (async () => {
    const plan = planFor(codec);
    try {
      return await write(filePath, stream, dir, key, plan);
    } catch (e) {
      // A track that could not be copied as it is (a codec named one thing
      // and holding another, a broken header) is still sound: read it.
      if (!plan.copy || (e && e.stopped)) throw e;
      return write(filePath, stream, dir, key, { ext: ENCODED, copy: false });
    }
  })();
  flights.set(key, job);
  try {
    return await job;
  } finally {
    flights.delete(key);
  }
}

// What ffprobe said of each file's sound tracks, by the file as it is now, so
// a project with a hundred clips of one recording asks once.
const listed = new Map();

function streamsOf(filePath, probe) {
  const st = fs.statSync(filePath);
  const key = [String(filePath).toLowerCase(), st.size, Math.round(st.mtimeMs)].join('|');
  if (!listed.has(key)) {
    const info = probe(filePath) || {};
    listed.set(key, Array.isArray(info.audioStreams) ? info.audioStreams : []);
  }
  return listed.get(key);
}

/**
 * The file a player is given for sound track `stream` of `filePath`: the file
 * itself when it has one sound track (or none that ffprobe lists, which is
 * left to the player as it always was), and that track's own copy when it has
 * several. `probe` is trimmer.probeMedia. Throws for a track the file does
 * not have.
 */
async function playableFor(filePath, stream, probe) {
  const at = streamOf(stream);
  const streams = streamsOf(filePath, probe);
  if (streams.length <= 1) {
    if (at) throw new Error('That file has no sound track ' + (at + 1) + '.');
    return filePath;
  }
  if (!streams[at]) throw new Error('That file has no sound track ' + (at + 1) + '.');
  return trackFor(filePath, at, streams[at].codec);
}

/** Stop every copy being written. What each had written is removed. */
function abort() {
  for (const child of running) {
    child.lwcStopped = true;
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  }
}

/**
 * "Clear cache": every copy goes, and the folder with them when nothing is
 * left. One a player of the open project still holds stays, as Windows will
 * not delete an open file; it is the open project's and in use. Returns how
 * many went.
 */
function clearTracks() {
  abort();
  const dir = tracksPath();
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0; // Never created.
  }
  let removed = 0;
  for (const name of names) {
    try {
      fs.unlinkSync(path.join(dir, name));
      removed += 1;
    } catch {
      // Still open; the rest of the sweep carries on without it.
    }
  }
  try {
    fs.rmdirSync(dir);
  } catch {
    // Something survived, so the folder is not empty. Leave it.
  }
  return removed;
}

module.exports = {
  trackFor, playableFor, tracksPath, abort, clearTracks, planFor, trackArgs, keyFor, EXTENSIONS,
};
