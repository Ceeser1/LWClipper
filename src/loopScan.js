'use strict';

const { spawn } = require('child_process');
const readline = require('readline');
const toolPaths = require('./toolPaths');
const loopFinder = require('./loopFinder');

// V5.6. The Loop Editor's search, in the main process: ffmpeg plays a stretch
// of a video file into small pictures, which are held here, and the frame the
// user set is measured against every other one (loopFinder.js has the sums).
//
// The pictures of the last stretch stay until another file, another crop or
// the window's closing takes them, so a search again with another start
// frame inside the same stretch measures at once and decodes nothing.

// One search at a time: there is one Loop Editor.
let held = null;        // { key, from, to, frames: { data, w, h, count }, times }
let running = null;     // { child, stopped }

/** What an ended search is answered with. */
function stoppedError() {
  const err = new Error('The search was stopped.');
  err.stopped = true;
  return err;
}

/** The running search ended, if there is one. */
function stop() {
  if (!running) return;
  running.stopped = true;
  try {
    running.child.kill();
  } catch {
    // Already gone.
  }
}

/** The held pictures let go of, and a running search with them. */
function release() {
  stop();
  held = null;
}

function keyOf(job, size) {
  const c = job.crop;
  return [job.file, c ? [c.x, c.y, c.width, c.height].join(',') : 'whole', size.w, size.h].join('|');
}

/**
 * One stretch played into small pictures. Resolves with { frames, times },
 * the times in source seconds. `onProgress(share)` as it goes, 0 to 1.
 */
function scan(job, size, onProgress) {
  return new Promise((resolve, reject) => {
    const ffmpeg = toolPaths.findFfmpeg();
    if (!ffmpeg) return reject(new Error('ffmpeg.exe was not found alongside the app.'));
    const seconds = job.to - job.from;
    const bytes = loopFinder.frameBytes(size.w, size.h);
    const child = spawn(ffmpeg, loopFinder.scanArgs({
      file: job.file, from: job.from, seconds, crop: job.crop, w: size.w, h: size.h,
    }), { windowsHide: true });
    const mine = { child, stopped: false };
    running = mine;

    // Room for what the frame rate says there will be, grown when there is more.
    const guess = Math.max(64, Math.ceil(seconds * (job.fps > 0 ? job.fps : 30) * 1.1) + 16);
    let data = Buffer.allocUnsafe(guess * bytes);
    let filled = 0;
    const times = [];
    const tail = [];
    let last = 0;

    child.stdout.on('data', (chunk) => {
      if (filled + chunk.length > data.length) {
        const grown = Buffer.allocUnsafe(Math.max(data.length * 2, filled + chunk.length));
        data.copy(grown, 0, 0, filled);
        data = grown;
      }
      chunk.copy(data, filled);
      filled += chunk.length;
    });
    const lines = readline.createInterface({ input: child.stderr });
    lines.on('line', (line) => {
      const t = loopFinder.showinfoTime(line);
      if (t === null) {
        if (line.trim()) {
          tail.push(line);
          if (tail.length > 20) tail.shift();
        }
        return;
      }
      times.push(job.from + t);
      const now = Date.now();
      if (onProgress && now - last > 100) {
        last = now;
        onProgress(Math.min(1, Math.max(0, t / Math.max(seconds, 0.001))));
      }
    });
    child.on('error', (err) => {
      if (running === mine) running = null;
      reject(err);
    });
    child.on('close', (code) => {
      if (running === mine) running = null;
      if (mine.stopped) return reject(stoppedError());
      const count = Math.min(times.length, Math.floor(filled / bytes));
      if (code !== 0 || count < 2) {
        return reject(new Error(tail.join('\n').trim() || 'ffmpeg read no frames.'));
      }
      resolve({
        frames: { data: data.subarray(0, count * bytes), w: size.w, h: size.h, count },
        times: times.slice(0, count),
      });
    });
  });
}

/** A turn of the event loop, so a long measuring does not hold the app still. */
const breathe = () => new Promise((r) => setImmediate(r));
// Frames measured between two such turns.
const MEASURE_STEP = 1000;

/**
 * A search. `job`: { file, crop, cropWidth, cropHeight, fps, from, to (the
 * source seconds to look through), mode: 'start' or 'end', at: the source
 * second of the frame the user set }.
 *
 * Resolves with what loopFinder.suggest reads: { mode, ref, times, dist,
 * within, decoded: whether ffmpeg had to run }. dist[i] is how well the loop
 * closes with frame i as its other end (its last frame when the start was
 * set, its first when the end was), and `within` holds that frame's share of
 * matching pixels for every colour offset.
 */
async function search(job, onProgress) {
  const span = job.to - job.from;
  if (!(span > 0)) throw new Error('There is nothing to search.');
  const size = loopFinder.thumbSize(job.cropWidth, job.cropHeight, span * (job.fps > 0 ? job.fps : 30));
  const key = keyOf(job, size);
  let decoded = false;
  if (!held || held.key !== key || job.from < held.from - 1e-6 || job.to > held.to + 1e-6) {
    stop();
    held = null;
    const got = await scan(job, size, onProgress);
    held = { key, from: job.from, to: job.to, frames: got.frames, times: got.times };
    decoded = true;
  }
  const mine = held;
  const { frames, times } = mine;
  const ref = loopFinder.frameAt(times, job.at);
  const mode = job.mode !== 'end' ? 'start' : 'end';
  const { dist, within } = loopFinder.measureRoom(frames.count);
  for (let i = 0; i < frames.count; i += MEASURE_STEP) {
    loopFinder.measure(frames, ref, mode, dist, within, i, i + MEASURE_STEP);
    await breathe();
    if (held !== mine) throw stoppedError();
  }
  if (onProgress) onProgress(1);
  return { mode, ref, times: Float64Array.from(times), dist, within, decoded };
}

module.exports = { search, stop, release, stoppedError };
