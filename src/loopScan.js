'use strict';

const { spawn } = require('child_process');
const readline = require('readline');
const toolPaths = require('./toolPaths');
const loopFinder = require('./loopFinder');
const loopPool = require('./loopPool');

// V5.6. The Loop Editor's search, in the main process: ffmpeg plays a stretch
// of a video file into small pictures, which are held here, and the frame the
// user set is measured against every other one (loopFinder.js has the sums).
//
// The pictures of the last stretch stay until another file, another crop or
// the window's closing takes them, so a search again with another start
// frame inside the same stretch measures at once and decodes nothing.
//
// V5.6.2. A stretch too large to hold, which the finer levels of Comparison
// Fidelity make of anything longer than a few seconds, is not held. It is
// read three times instead: once for every frame's time and a frame every so
// often, from which its usual picture is taken (kept, with the times, as the
// pictures would have been); once for the few frames at the set one; and once
// with each frame compared as it comes and then let go of. A search again in
// the same stretch reads the last two again. The comparing itself is spread
// over the processor's threads either way (loopPool.js).

// One search at a time: there is one Loop Editor.
let held = null;        // { key, from, to, frames: { data, w, h, count } or null where not held, times, bg }
let running = null;     // { child, stopped }
let comparing = null;   // the comparer of the search that is running
// Counted up by every search and every stop: a search that finds it moved on
// while it was measuring has been stopped.
let turn = 0;

/** What an ended search is answered with. */
function stoppedError() {
  const err = new Error('The search was stopped.');
  err.stopped = true;
  return err;
}

/** The running search ended, if there is one. */
function stop() {
  turn += 1;
  if (comparing) {
    const mine = comparing;
    comparing = null;
    mine.stop();
  }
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
 * ffmpeg run with `args`. Its pictures are read off stdout, `bytes` each:
 * `take(n, buf)` is called for picture n, which is in `buf` for the length of
 * the call, and where that returns a promise, until it resolves, the reading
 * waiting that long. Its frames' times are read off stderr: `time(t)` for
 * each, as showinfo says them. Resolves with how many pictures came.
 */
function play(args, bytes, take, time) {
  return new Promise((resolve, reject) => {
    const ffmpeg = toolPaths.findFfmpeg();
    if (!ffmpeg) return reject(new Error('ffmpeg.exe was not found alongside the app.'));
    const child = spawn(ffmpeg, args, { windowsHide: true });
    const mine = { child, stopped: false };
    running = mine;
    const cur = Buffer.allocUnsafe(bytes);
    const tail = [];
    let filled = 0;
    let count = 0;
    let waiting = null;
    let failed = null;

    // A chunk put into pictures; false where a picture has to be waited for,
    // and the rest of the chunk is fed when it has been taken.
    const feed = (chunk) => {
      let at = 0;
      while (at < chunk.length) {
        const n = Math.min(bytes - filled, chunk.length - at);
        chunk.copy(cur, filled, at, at + n);
        filled += n;
        at += n;
        if (filled < bytes) break;
        filled = 0;
        const wait = take(count++, cur);
        if (!wait) continue;
        const rest = chunk.subarray(at);
        child.stdout.pause();
        waiting = wait.then(() => {
          waiting = null;
          if (mine.stopped || failed) return;
          if (feed(rest)) child.stdout.resume();
        }, (err) => {
          failed = err;
          mine.stopped = true;
          try {
            child.kill();
          } catch {
            // Already gone.
          }
        });
        return false;
      }
      return true;
    };
    child.stdout.on('data', (chunk) => {
      try {
        feed(chunk);
      } catch (err) {
        failed = err;
        mine.stopped = true;
        child.kill();
      }
    });
    const lines = readline.createInterface({ input: child.stderr });
    lines.on('line', (line) => {
      const t = loopFinder.showinfoTime(line);
      if (t !== null) {
        if (time) time(t);
      } else if (line.trim()) {
        tail.push(line);
        if (tail.length > 20) tail.shift();
      }
    });
    child.on('error', (err) => {
      if (running === mine) running = null;
      reject(err);
    });
    child.on('close', async (code) => {
      if (running === mine) running = null;
      // The last picture may still be waited for.
      while (waiting) await waiting;
      if (failed) return reject(failed);
      if (mine.stopped) return reject(stoppedError());
      if (code !== 0) return reject(new Error(tail.join('\n').trim() || 'ffmpeg read no frames.'));
      resolve(count);
    });
  });
}

/**
 * One stretch played into small pictures that are all kept. Resolves with
 * { frames, times }, the times in source seconds. `onProgress(share)` as it
 * goes, 0 to 1.
 */
async function scan(job, size, onProgress) {
  const seconds = job.to - job.from;
  const bytes = loopFinder.frameBytes(size.w, size.h);
  // Room for what the frame rate says there will be, grown when there is more.
  const guess = Math.max(64, Math.ceil(seconds * (job.fps > 0 ? job.fps : 30) * 1.1) + 16);
  let data = Buffer.allocUnsafe(guess * bytes);
  const times = [];
  let last = 0;
  const got = await play(loopFinder.scanArgs({
    file: job.file, from: job.from, seconds, crop: job.crop, w: size.w, h: size.h,
  }), bytes, (n, buf) => {
    if ((n + 1) * bytes > data.length) {
      // By a quarter and not doubled: these can be hundreds of megabytes.
      const grown = Buffer.allocUnsafe(Math.max(Math.ceil(data.length * 1.25), (n + 1) * bytes));
      data.copy(grown, 0, 0, n * bytes);
      data = grown;
    }
    buf.copy(data, n * bytes);
    return null;
  }, (t) => {
    times.push(job.from + t);
    const now = Date.now();
    if (onProgress && now - last > 100) {
      last = now;
      onProgress(Math.min(1, Math.max(0, t / Math.max(seconds, 0.001))));
    }
  });
  const count = Math.min(times.length, got);
  if (count < 2) throw new Error('ffmpeg read no frames.');
  return {
    frames: { data: data.subarray(0, count * bytes), w: size.w, h: size.h, count },
    times: times.slice(0, count),
  };
}

/**
 * A stretch that is not held, read for what is kept of it: every frame's
 * time, and its usual picture, taken from a frame every so often. Resolves
 * with { times, bg }.
 */
async function learn(job, size, onProgress) {
  const seconds = job.to - job.from;
  const bytes = loopFinder.frameBytes(size.w, size.h);
  const most = loopFinder.sampleRoom(size);
  const picked = Buffer.allocUnsafe(most * bytes);
  const times = [];
  let kept = 0;
  let last = 0;
  await play(loopFinder.scanArgs({
    file: job.file, from: job.from, seconds, crop: job.crop, w: size.w, h: size.h, every: seconds / most,
  }), bytes, (n, buf) => {
    if (kept < most) {
      buf.copy(picked, kept * bytes);
      kept += 1;
    }
    return null;
  }, (t) => {
    times.push(job.from + t);
    const now = Date.now();
    if (onProgress && now - last > 100) {
      last = now;
      onProgress(Math.min(1, Math.max(0, t / Math.max(seconds, 0.001))));
    }
  });
  if (times.length < 2 || !kept) throw new Error('ffmpeg read no frames.');
  const frames = { data: picked.subarray(0, kept * bytes), w: size.w, h: size.h, count: kept };
  return { times, bg: loopFinder.background(frames) };
}

/**
 * The frames `first` to `last` of a stretch that is not held, read on their
 * own: the ones at the set frame, which every other frame is compared with.
 * `times` are the stretch's (learn). Resolves with their bytes, one after
 * the other.
 */
async function fetch(job, size, times, first, last) {
  const bytes = loopFinder.frameBytes(size.w, size.h);
  const want = last - first + 1;
  const data = Buffer.allocUnsafe(want * bytes);
  // From between the frame before and the first one wanted, so that one is
  // the first to come; from the stretch's own start for its first frame.
  const from = first > 0 ? (times[first - 1] + times[first]) / 2 : job.from;
  const got = [];
  const count = await play(loopFinder.scanArgs({
    file: job.file, from, seconds: times[last] - from + 1, crop: job.crop, w: size.w, h: size.h, most: want,
  }), bytes, (n, buf) => {
    if (n < want) buf.copy(data, n * bytes);
    return null;
  }, (t) => got.push(from + t));
  const frame = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 1 / 30;
  for (let n = 0; n < want; n++) {
    if (n >= count || n >= got.length || Math.abs(got[n] - times[first + n]) > frame / 4) {
      throw new Error('The frames at the set frame could not be read again.');
    }
  }
  return data;
}

/** A turn of the event loop, so a long measuring does not hold the app still. */
const breathe = () => new Promise((r) => setImmediate(r));
// The longest the measuring goes on between two such turns, in milliseconds.
const MEASURE_SLICE = 12;

/**
 * A search. `job`: { file, crop, cropWidth, cropHeight, fps, from, to (the
 * source seconds to look through), mode: 'start' or 'end', at: the source
 * second of the frame the user set, level: the Comparison Fidelity chosen
 * (loopFinder.LEVELS, or the crop's own size) }.
 *
 * Resolves with what loopFinder.suggest reads: { mode, ref, times, dist,
 * within, decoded: whether ffmpeg had to run, size: the pictures compared,
 * threads: how many threads compared them (0 for none of their own) }.
 * dist[i] is how well the loop closes with frame i as its other end (its
 * last frame when the start was set, its first when the end was), and
 * `within` holds that frame's share of matching pixels for every colour
 * offset.
 */
async function search(job, onProgress) {
  const span = job.to - job.from;
  if (!(span > 0)) throw new Error('There is nothing to search.');
  const about = span * (job.fps > 0 ? job.fps : 30) * 1.1 + 16;
  const size = loopFinder.thumbSize(job.cropWidth, job.cropHeight, job.level);
  const bytes = loopFinder.frameBytes(size.w, size.h);
  const key = keyOf(job, size);
  const fresh = !held || held.key !== key || job.from < held.from - 1e-6 || job.to > held.to + 1e-6;
  // Kept or not: as the stretch was read where it is still there, and by its
  // size where it is read now.
  const keep = fresh ? loopFinder.holds(size, about) : !!held.frames;
  // What of the bar each part takes: by what each costs.
  const cost = loopFinder.searchSeconds({
    srcW: job.cropWidth, srcH: job.cropHeight, w: size.w, h: size.h, frames: about,
    cores: loopPool.cores(),
  });
  const parts = {
    learn: fresh && !keep ? cost.learn : 0,
    read: fresh || !keep ? cost.read : 0,
    compare: cost.compare,
  };
  const whole = Math.max(1e-6, parts.learn + parts.read + parts.compare);
  const say = (done) => {
    if (onProgress) onProgress(Math.min(1, Math.max(0, done / whole)));
  };
  let decoded = false;
  if (fresh) {
    stop();
    held = null;
    if (keep) {
      const got = await scan(job, size, (share) => say(share * parts.read));
      held = { key, from: job.from, to: job.to, frames: got.frames, times: got.times, bg: null };
    } else {
      const got = await learn(job, size, (share) => say(share * parts.learn));
      held = { key, from: job.from, to: job.to, frames: null, times: got.times, bg: got.bg };
    }
    decoded = true;
  }
  turn += 1;
  const now = turn;
  const mine = held;
  const stopped = () => held !== mine || turn !== now;
  const { times } = mine;
  const count = times.length;
  const ref = loopFinder.frameAt(times, job.at);
  const mode = job.mode !== 'end' ? 'start' : 'end';
  const { dist, within } = loopFinder.measureRoom(count);
  // On as many threads as comparing this many frames is worth.
  const { threads } = loopFinder.searchSeconds({ w: size.w, h: size.h, frames: count, cores: loopPool.cores() });

  if (mine.frames) {
    // Held: the frames are gone through where they lie.
    const { frames } = mine;
    // The usual picture of the stretch, once for as long as it is held.
    if (!mine.bg) mine.bg = loopFinder.background(frames);
    const run = loopPool.comparer({
      w: frames.w, h: frames.h, count, mode, ref, bg: mine.bg, dist, within,
      frame: (i) => ({ data: frames.data, at: i * bytes }),
    }, threads);
    comparing = run;
    try {
      let since = Date.now();
      for (let j = 0; j < count; j++) {
        const wait = run.push(j, frames.data, j * bytes);
        if (wait) await wait;
        else if (Date.now() - since < MEASURE_SLICE) continue;
        say(parts.read + parts.compare * (j / count));
        if (!wait) await breathe();
        if (stopped()) throw stoppedError();
        since = Date.now();
      }
      await run.done();
    } finally {
      if (comparing === run) comparing = null;
      run.stop();
    }
    if (stopped()) throw stoppedError();
  } else {
    // Not held: the frames at the set one first, then every frame as it is read.
    decoded = true;
    const first = Math.max(0, ref - loopFinder.SEAM_REACH);
    const last = Math.min(count - 1, ref + loopFinder.SEAM_REACH + 1);
    const near = await fetch({ ...job, from: mine.from }, size, times, first, last);
    if (stopped()) throw stoppedError();
    const run = loopPool.comparer({
      w: size.w, h: size.h, count, mode, ref, bg: mine.bg, dist, within,
      frame: (i) => (i >= first && i <= last ? { data: near, at: (i - first) * bytes } : null),
    }, threads);
    comparing = run;
    try {
      let since = 0;
      await play(loopFinder.scanArgs({
        file: job.file, from: mine.from, seconds: mine.to - mine.from, crop: job.crop, w: size.w, h: size.h, times: false,
      }), bytes, (j, buf) => {
        if (j >= count) return null;
        if (Date.now() - since > 100) {
          since = Date.now();
          say(parts.learn + (parts.read + parts.compare) * (j / count));
        }
        return run.push(j, buf, 0);
      }, null);
      if (stopped()) throw stoppedError();
      await run.done();
    } finally {
      if (comparing === run) comparing = null;
      run.stop();
    }
    if (stopped()) throw stoppedError();
  }
  say(whole);
  return {
    mode, ref, times: Float64Array.from(times), dist, within, decoded,
    size: { w: size.w, h: size.h }, threads, held: !!mine.frames,
  };
}

module.exports = { search, stop, release, stoppedError };
