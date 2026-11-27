'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const loopFinder = require('./loopFinder');

// V5.6.2. A Loop Editor search's comparing, spread over the processor's
// threads. The user asked for the comparison "up to the source image quality
// (max 4k at 3840x2160)": at that size one frame against the five at the set
// frame is a seventh of a second of sums, a minute of video four minutes of
// them, and done where the app's windows are run it would hold them still
// for as long. So each frame goes to a thread of its own (loopWorker.js),
// which only ever needs that one frame and the few at the set frame, and what
// the threads count is put together here.
//
// Pure node: no Electron, so the tests run it as it is.

/** How many threads this machine runs at once. */
function cores() {
  return typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
}

/** A copy of `bytes` in memory the threads share. */
function shared(bytes) {
  const out = new Uint8Array(new SharedArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

// The thread's own text and the sums', read once.
let texts = null;
function workerTexts() {
  if (!texts) {
    texts = {
      worker: fs.readFileSync(path.join(__dirname, 'loopWorker.js'), 'utf8'),
      finder: fs.readFileSync(path.join(__dirname, 'loopFinder.js'), 'utf8'),
    };
  }
  return texts;
}

/**
 * A search's comparing. `job` as loopFinder.seamSides takes it ({ w, h,
 * count, mode, ref, bg, frame(i) }) with dist and within (measureRoom), on
 * `threads` threads (threadsFor), or right here for 0.
 *
 * Returns { push(j, data, at), done(), stop() }. push hands over frame j of
 * the stretch, which is at `at` in `data`, once for every frame and in any
 * order; where it returns a promise there was no room for the frame yet, and
 * the frame's bytes have to stay as they are, and nothing more be pushed,
 * until it resolves. done() resolves when every frame pushed has been
 * compared and dist and within are filled. stop() ends it early.
 */
function comparer(job, threads = 0) {
  if (!(threads >= 1)) {
    const run = loopFinder.measurer(job);
    return {
      threads: 0,
      push(j, data, at) {
        run.push(j, data, at);
        return null;
      },
      done: async () => run.finish(),
      stop() {},
    };
  }

  const { w, h } = job;
  const bytes = loopFinder.frameBytes(w, h);
  const sides = loopFinder.seamSides(job);
  const seams = loopFinder.gather({ ...job, has: sides.map((side) => !!side) });
  // What every thread reads and none writes, once for all of them.
  const bg = job.bg ? shared(job.bg) : null;
  const offs = new Map();
  const task = {
    w, h, count: job.count, mode: job.mode, ref: job.ref, bg,
    sides: sides.map((side) => {
      if (!side) return null;
      if (!offs.has(side.off)) offs.set(side.off, shared(side.off));
      return { data: shared(side.data.subarray(side.at, side.at + bytes)), at: 0, off: offs.get(side.off) };
    }),
  };

  const text = workerTexts();
  const idle = [];
  const all = [];
  const queue = [];       // frames filled in and waiting for a thread
  const spare = [];       // buffers to put frames in
  let made = 0;           // buffers there are
  const room = threads + 2;
  let waiting = null;     // { j, data, at, resolve }: a frame pushed while there was no buffer
  let pending = 0;        // frames handed over and not answered yet
  let failed = null;
  let ended = false;
  let whenDone = null;
  const part = { pairs: 1, far: 0, top: 0, items: null, match: null };

  const settle = () => {
    if (!whenDone) return;
    if (failed) {
      const { reject } = whenDone;
      whenDone = null;
      reject(failed);
    } else if (!pending && !waiting) {
      const { resolve } = whenDone;
      whenDone = null;
      seams.finish();
      end();
      resolve();
    }
  };
  function end() {
    if (ended) return;
    ended = true;
    for (const worker of all) worker.terminate();
  }
  const fail = (err) => {
    if (!failed) failed = err instanceof Error ? err : new Error(String(err));
    if (waiting) {
      const { resolve } = waiting;
      waiting = null;
      resolve();
    }
    end();
    settle();
  };
  const hand = (worker, one) => worker.postMessage({ j: one.j, buf: one.buf }, [one.buf]);
  const send = (j, data, at, buf) => {
    new Uint8Array(buf).set(data.subarray(at, at + bytes));
    pending += 1;
    const one = { j, buf };
    if (idle.length) hand(idle.pop(), one);
    else queue.push(one);
  };
  const answered = (worker, msg) => {
    for (let n = 0; n < msg.n; n++) {
      part.far = msg.fars[n];
      part.top = msg.tops[n];
      part.items = msg.items.subarray(256 * n, 256 * n + 256);
      part.match = msg.match.subarray(256 * n, 256 * n + 256);
      seams.add(msg.seams[n], part);
    }
    pending -= 1;
    if (queue.length) hand(worker, queue.shift());
    else idle.push(worker);
    // The buffer that came back: for the frame that was waiting for one, or kept.
    if (waiting) {
      const next = waiting;
      waiting = null;
      send(next.j, next.data, next.at, msg.buf);
      next.resolve();
    } else {
      spare.push(msg.buf);
    }
    settle();
  };
  for (let n = 0; n < threads; n++) {
    const worker = new Worker(text.worker, { eval: true, workerData: { finder: text.finder, job: task } });
    worker.on('message', (msg) => {
      if (!ended) answered(worker, msg);
    });
    worker.on('error', fail);
    worker.on('exit', (code) => {
      if (!ended && code !== 0) fail(new Error('A comparing thread ended early.'));
    });
    all.push(worker);
    idle.push(worker);
  }

  return {
    threads,
    push(j, data, at) {
      if (failed || ended) return null;
      let buf = spare.pop();
      if (!buf && made < room) {
        buf = new ArrayBuffer(bytes);
        made += 1;
      }
      if (buf) {
        send(j, data, at, buf);
        return null;
      }
      return new Promise((resolve) => {
        waiting = { j, data, at, resolve };
      });
    },
    done() {
      return new Promise((resolve, reject) => {
        whenDone = { resolve, reject };
        settle();
      });
    },
    stop() {
      fail(Object.assign(new Error('The search was stopped.'), { stopped: true }));
    },
  };
}

module.exports = { cores, comparer };
