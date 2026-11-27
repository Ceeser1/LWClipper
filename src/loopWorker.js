'use strict';

// V5.6.2. One of the threads a Loop Editor search compares frames on. Started
// by loopPool.js with what never changes for the length of a search (the
// usual picture and the frames at the set one, in memory all the threads
// share), it is then handed one frame of the stretch at a time and answers
// with what loopFinder.pairing counted of the pairs that frame is in.
//
// Started from its own text and not from its file, with the sums as text as
// well, so that it runs the same from the app's packed archive as from a
// folder: a thread is not given the archive to read files out of.

const { parentPort, workerData } = require('worker_threads');

let loopFinder;
if (workerData && workerData.finder) {
  const unit = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', workerData.finder)(unit, unit.exports);
  loopFinder = unit.exports;
} else {
  loopFinder = require('./loopFinder');
}

const pairs = loopFinder.pairing(workerData.job);
// The most pairs one frame is in.
const MOST = 2 * loopFinder.SEAM_REACH + 1;

parentPort.on('message', (msg) => {
  // { j, buf }: frame j of the stretch, its bytes in `buf`, which comes back
  // with the answer for the next frame to be put in.
  const data = new Uint8Array(msg.buf);
  const seams = new Int32Array(MOST);
  const fars = new Float64Array(MOST);
  const tops = new Uint8Array(MOST);
  const items = new Uint32Array(256 * MOST);
  const match = new Int32Array(256 * MOST);
  let n = 0;
  pairs(msg.j, data, 0, (i, acc) => {
    seams[n] = i;
    fars[n] = acc.far;
    tops[n] = acc.top;
    items.set(acc.items, 256 * n);
    match.set(acc.match, 256 * n);
    n += 1;
  });
  parentPort.postMessage({ j: msg.j, n, seams, fars, tops, items, match, buf: msg.buf }, [msg.buf, items.buffer, match.buffer]);
});
