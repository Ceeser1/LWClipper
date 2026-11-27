'use strict';

// V5.6. The Loop Editor: the sums that find the frame a loop closes on
// (src/loopFinder.js), and what Confirm does to the timeline (src/timeline.js
// loopCut and loopCopy).

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/loopFinder');
const M = require('../src/timeline');

// ---- small pictures made by hand ----

const W = 16;
const H = 8;
const BYTES = F.frameBytes(W, H);

/**
 * Frames of a dot going round: `period` frames to a round, `count` of them.
 * `where(i)` gives the dot's column for frame i; a little grain is laid over
 * every frame so no two are the same to the last bit.
 */
function film(count, where, grain = 0) {
  const data = new Uint8Array(count * BYTES);
  let seed = 7;
  const noise = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return grain ? (seed % (2 * grain + 1)) - grain : 0;
  };
  for (let i = 0; i < count; i++) {
    const at = i * BYTES;
    for (let p = 0; p < BYTES; p++) data[at + p] = Math.max(0, Math.min(255, 60 + noise()));
    const col = ((Math.round(where(i)) % W) + W) % W;
    for (let y = 2; y < 6; y++) data[at + y * W + col] = 230;
  }
  return { data, w: W, h: H, count };
}

const timesAt = (count, fps = 30, from = 0) => Float64Array.from({ length: count }, (_, i) => from + i / fps);

/** What a search measures, for the frame `ref` set as start or end. */
function measure(frames, ref, mode, fps = 30) {
  const { dist, within } = F.measureRoom(frames.count);
  F.measure(frames, ref, mode, dist, within);
  return { mode, ref, times: timesAt(frames.count, fps), dist, within };
}

/** Frames of one plain colour each: `levels[i]` is frame i's brightness. */
function plain(levels) {
  const frames = { data: new Uint8Array(levels.length * BYTES), w: W, h: H, count: levels.length };
  levels.forEach((v, i) => frames.data.fill(v, i * BYTES, (i + 1) * BYTES));
  return frames;
}

// ---- the small picture ----

test('the small picture keeps the crop\'s shape, both sides a multiple of four', () => {
  assert.deepEqual(F.thumbSize(1920, 1080), { w: 128, h: 72 }, 'Loose comparison where no level is named');
  const tall = F.thumbSize(1080, 1920);
  assert.ok(tall.h > tall.w);
  assert.equal(tall.w % 4, 0);
  assert.equal(tall.h % 4, 0);
  assert.ok(Math.abs(tall.w * tall.h - F.THUMB_PIXELS) < F.THUMB_PIXELS * 0.2);
  assert.deepEqual(F.thumbSize(0, 0), { w: 128, h: 72 }, 'a size nobody measured is taken as 16:9');
});

// ---- V5.6.1: Comparison Fidelity ----

test('each level is its size at 16:9, and as many pixels in any other shape', () => {
  assert.deepEqual(F.thumbSize(1920, 1080, 'rough'), { w: 64, h: 36 });
  assert.deepEqual(F.thumbSize(1920, 1080, 'loose'), { w: 128, h: 72 });
  assert.deepEqual(F.thumbSize(1920, 1080, 'close'), { w: 256, h: 144 });
  assert.deepEqual(F.thumbSize(1920, 1080, 'exact'), { w: 512, h: 288 });
  assert.deepEqual(F.thumbSize(3840, 2160, 'exact'), { w: 512, h: 288 }, 'whatever the source\'s own size');
  assert.deepEqual(F.thumbSize(1080, 1920, 'exact'), { w: 288, h: 512 });
  const square = F.thumbSize(1000, 1000, 'loose');
  assert.equal(square.w, square.h);
  assert.ok(Math.abs(square.w * square.h - 128 * 72) < 128 * 72 * 0.1);
  assert.equal(F.LEVEL_DEFAULT, 'loose', 'the user: "Loose comparison" (128x72) which will be the default');
  assert.deepEqual(F.LEVELS.slice(0, 7).map((l) => l.name), [
    'Rough estimate', 'Estimate', 'Loose comparison', 'Comparison', 'Close comparison', 'Near exact match', 'Exact match',
  ]);
});

test('a level is never finer than the cropped picture: one that would be is the picture itself', () => {
  assert.deepEqual(F.thumbSize(520, 290, 'exact'), { w: 520, h: 290 }, 'pixel for pixel, not a hair smaller');
  assert.deepEqual(F.thumbSize(1600, 900, 'own'), { w: 1600, h: 900 });
  assert.deepEqual(F.thumbSize(301, 203, 'own'), { w: 301, h: 203 }, 'whatever its sides are');
  assert.deepEqual(F.thumbSize(7680, 4320, 'own'), { w: 3840, h: 2160 }, 'but no finer than the finest level there is');
});

test('the levels offered stop at the track\'s own size', () => {
  const ids = (w, h, most) => F.levelsFor(w, h, most).map((l) => l.id);
  assert.deepEqual(ids(1920, 1080), ['rough', 'estimate', 'loose', 'plain', 'close', 'near', 'exact', 'p720', 'p1080']);
  assert.deepEqual(ids(1920, 1080, 'exact'), ['rough', 'estimate', 'loose', 'plain', 'close', 'near', 'exact'], 'or at the finest one asked for');
  // A small crop: the levels it has the pixels for, then its own size.
  const small = F.levelsFor(400, 300);
  assert.deepEqual(small.map((l) => l.id), ['rough', 'estimate', 'loose', 'plain', 'close', 'near', 'own']);
  assert.deepEqual([small[6].w, small[6].h, small[6].own, small[6].name], [400, 300, true, null]);
  assert.ok(small.every((l) => l.w <= 400 && l.h <= 300));
  assert.deepEqual(ids(40, 30), ['own'], 'a crop smaller than the coarsest level has only itself');
  // The user: "A 720p track should not get the option to scan for loop frames at 4k".
  assert.deepEqual(ids(1280, 720, 'p2160').slice(-2), ['exact', 'p720']);
  assert.equal(F.levelsFor(1280, 720, 'p2160').pop().own, true);
  assert.deepEqual(ids(1600, 900, 'p2160').slice(-2), ['p720', 'own']);
  assert.deepEqual(ids(3840, 2160, 'p2160').slice(-4), ['p720', 'p1080', 'p1440', 'p2160']);
  assert.deepEqual(ids(7680, 4320, 'p2160').slice(-1), ['p2160'], 'and above 4K nothing finer than 4K');
});

test('a level asked for that a track does not have gives the finest it has below it', () => {
  const small = F.levelsFor(400, 300);
  assert.equal(F.levelAmong(small, 'exact').id, 'near');
  assert.equal(F.levelAmong(small, 'own').id, 'own');
  assert.equal(F.levelAmong(small, 'loose').id, 'loose');
  assert.equal(F.levelAmong(F.levelsFor(1920, 1080), 'own').id, 'p1080');
  assert.equal(F.levelAmong(F.levelsFor(1920, 1080), 'p2160').id, 'p1080', 'a 1080p track asked for 4K compares at 1080p');
  assert.equal(F.levelAmong(F.levelsFor(1280, 720), 'p1440').id, 'p720');
  assert.equal(F.levelAmong(F.levelsFor(1920, 1080), 'nonsense').id, 'loose');
  assert.equal(F.levelAmong(F.levelsFor(40, 30), 'loose').id, 'own');
});

test('the levels are tinted from light green over yellow to nearly black, with writing that can be read on each', () => {
  const all = F.levelsFor(3840, 2160, 'p2160');
  const part = (tint, n) => parseInt(tint.slice(1 + 2 * n, 3 + 2 * n), 16);
  const by = (id) => all.find((l) => l.id === id);
  assert.ok(part(by('rough').tint, 1) > part(by('rough').tint, 0), 'green first');
  assert.ok(part(by('close').tint, 0) > 200 && part(by('close').tint, 1) > 200 && part(by('close').tint, 2) < 120, 'yellow');
  assert.ok(part(by('p1080').tint, 0) > 2 * part(by('p1080').tint, 1), 'red');
  assert.ok(part(by('p2160').tint, 0) < 90, 'nearly black');
  assert.equal(by('rough').dark, true);
  assert.equal(by('p2160').dark, false);
  // A size between two levels is tinted between them.
  const own = F.levelsFor(1600, 900, 'p2160').pop();
  assert.ok(part(own.tint, 1) < part(by('p720').tint, 1) && part(own.tint, 1) > part(by('p1080').tint, 1));
});

test('a stretch is held while it fits, and compared as it is read where it does not', () => {
  assert.equal(F.holds({ w: 128, h: 72 }, 1800), true, 'a minute at Loose comparison');
  assert.equal(F.holds({ w: 512, h: 288 }, 3600), true, 'a minute of 60 frames a second at Exact match');
  assert.equal(F.holds({ w: 1920, h: 1080 }, 300), true, 'ten seconds of 1080p');
  assert.equal(F.holds({ w: 1920, h: 1080 }, 1800), false, 'a minute of it is four gigabytes');
  assert.equal(F.holds({ w: 3840, h: 2160 }, 1800), false);
  // The usual picture of what is not held: from as many frames as there is room for.
  assert.equal(F.sampleRoom({ w: 1280, h: 720 }), F.SAMPLE_MOST);
  const uhd = F.sampleRoom({ w: 3840, h: 2160 });
  assert.ok(uhd >= 30 && uhd <= F.SAMPLE_MOST && uhd * F.frameBytes(3840, 2160) <= 600 * 1024 * 1024);
  assert.ok(F.sampleRoom({ w: 8000, h: 8000 }) >= F.SAMPLE_LEAST);
});

test('a search costs about what its frames take to read and to compare', () => {
  const minute = (w, h, cores = 1) => F.searchSeconds({ srcW: 1920, srcH: 1080, w, h, frames: 1800, cores });
  assert.ok(minute(128, 72).read > 0.5 && minute(128, 72).read < 5);
  assert.ok(minute(128, 72).compare < 1);
  assert.ok(Math.abs(minute(512, 288).compare / minute(128, 72).compare - 16) < 1e-6, 'sixteen times the pixels, sixteen times the comparing');
  assert.ok(minute(512, 288).read > minute(128, 72).read && minute(512, 288).read < minute(128, 72).read * 1.5, 'the reading is nearly the same');
  assert.equal(minute(128, 72).learn, 0, 'held: read once');
  assert.equal(minute(128, 72).held, true);
  // At 1080p the stretch is not held: read once more first, and compared on the machine's threads.
  const fine = minute(1920, 1080, 16);
  assert.equal(fine.held, false);
  assert.ok(fine.learn > 1);
  assert.equal(fine.threads, 12);
  assert.ok(fine.compare < minute(1920, 1080, 1).compare / 5, 'in a fraction of what one thread takes');
});

test('a short comparing is done on the spot, a long one on the threads there are to spare', () => {
  assert.equal(F.threadsFor(0.1, 16), 0);
  assert.equal(F.threadsFor(5, 16), 12);
  assert.equal(F.threadsFor(5, 8), 6);
  assert.equal(F.threadsFor(5, 4), 2);
  assert.equal(F.threadsFor(5, 2), 0, 'with two cores there is none to spare');
  assert.equal(F.threadsFor(5, undefined), 0);
});

// ---- V5.6.1: what stands still does not vote ----

test('the usual picture is what every pixel shows most of the time', () => {
  // A dot going round over a plain picture with a bar that never moves.
  const frames = film(64, (i) => i);
  for (let i = 0; i < 64; i++) frames.data.fill(200, i * BYTES, i * BYTES + W);
  const bg = F.background(frames);
  assert.equal(bg.length, BYTES);
  assert.ok(bg.subarray(0, W).every((v) => v === 200), 'the bar is in it');
  assert.ok(bg.subarray(W, W * H).every((v) => v === 60), 'the dot, on each pixel a sixteenth of the time, is not');
  assert.ok(bg.subarray(W * H).every((v) => v === 60), 'nor in the colour planes');
});

test('the usual picture is taken from frames spread over the stretch, never more than asked for', () => {
  assert.deepEqual(F.sampleFrames(5), [0, 1, 2, 3, 4]);
  const picked = F.sampleFrames(100000, 64);
  assert.ok(picked.length <= 64 && picked.length > 50);
  assert.ok(picked.every((i, n) => i >= 0 && i < 100000 && (n === 0 || i > picked[n - 1])));
  // Not in even steps: a round of 80 frames is met at many places of the round.
  assert.ok(new Set(F.sampleFrames(8000, 64).map((i) => i % 80)).size > 30);
  assert.ok(picked[0] < 5000 && picked[picked.length - 1] > 95000, 'from one end of it to the other');
});

test('what stands still does not vote: a thing in another place matches by nothing', () => {
  // The dot one column on in every frame. Frame 0 against frame 8: the
  // picture is the same but for the dot, which is somewhere else.
  const frames = film(64, (i) => i);
  const bg = F.background(frames);
  const out = new Uint16Array(F.OFFSET_STEPS);
  F.seamShares(frames, 0, 7, out, 0);
  assert.ok(F.scoreAt({ within: out }, 0, 5) > 90, 'of the whole picture nearly all matches');
  F.seamShares(frames, 0, 7, out, 0, bg);
  assert.equal(F.scoreAt({ within: out }, 0, 5), 0, 'of the pixels the dot is on in either frame, none');
  F.seamShares(frames, 0, 15, out, 0, bg);
  assert.equal(F.scoreAt({ within: out }, 0, 5), 100, 'and a round later all of them');
});

test('black bars and a logo that never change are left out of the count', () => {
  // The user: "Objects (static) should be determined fast across frames that
  // never change (like black/white bars, a logo never or barely changing)".
  const bare = film(64, (i) => i, 1);
  const barred = film(64, (i) => i, 1);
  for (let i = 0; i < 64; i++) {
    barred.data.fill(0, i * BYTES, i * BYTES + W);
    barred.data.fill(255, i * BYTES + W * (H - 1), i * BYTES + W * H);
  }
  const share = (frames, e) => {
    const out = new Uint16Array(F.OFFSET_STEPS);
    F.seamShares(frames, 0, e, out, 0, F.background(frames));
    return F.scoreAt({ within: out }, 0, 5);
  };
  assert.equal(share(barred, 7), share(bare, 7), 'the bars change nothing for a thing somewhere else');
  assert.equal(share(barred, 15), 100);
});

test('a picture with nothing moving matches wherever it is cut', () => {
  const still = film(40, () => 3, 2);
  const found = { within: new Uint16Array(40 * F.OFFSET_STEPS), dist: new Float32Array(40) };
  F.measure(still, 0, 'start', found.dist, found.within, 0, 40, F.background(still));
  // Up to the last frame but one: the last has no frame after it to compare.
  for (let i = 1; i < 39; i++) assert.equal(F.scoreAt(found, i, 5), 100, 'frame ' + i);
});

test('with the usual picture too, 100% and an offset of 0% find only the exact same picture', () => {
  const frames = film(160, (i) => i, 1);
  // Frames 21 and 37 are made frame 6 again, to the last bit: the frames after the loop's last.
  frames.data.copyWithin(21 * BYTES, 6 * BYTES, 7 * BYTES);
  frames.data.copyWithin(37 * BYTES, 6 * BYTES, 7 * BYTES);
  const bg = F.background(frames);
  const out = new Uint16Array(F.OFFSET_STEPS);
  // One pair on its own, as a film of just those two frames.
  const two = { data: new Uint8Array(2 * BYTES), w: W, h: H, count: 2 };
  two.data.set(frames.data.subarray(6 * BYTES, 7 * BYTES), 0);
  two.data.set(frames.data.subarray(21 * BYTES, 22 * BYTES), BYTES);
  F.seamShares(two, 0, 0, out, 0, bg);
  assert.equal(out[0], F.SHARE_FULL, 'the very same picture is 100% at 0%');
  two.data[BYTES + 5] ^= 1;
  F.seamShares(two, 0, 0, out, 0, bg);
  assert.ok(out[0] < F.SHARE_FULL, 'and one value one off is not');
});

test('where next to nothing is an item, one pixel does not decide between all and nothing', () => {
  const w = 128;
  const h = 72;
  const bytes = F.frameBytes(w, h);
  const frames = { data: new Uint8Array(8 * bytes).fill(90), w, h, count: 8 };
  // One pixel of one frame far off: the only item there is, and it does not match.
  frames.data[3 * bytes + 500] = 250;
  const bg = F.background(frames);
  const out = new Uint16Array(F.OFFSET_STEPS);
  // A film of two frames, so the one pair is all there is.
  const two = { data: new Uint8Array(2 * bytes), w, h, count: 2 };
  two.data.set(frames.data.subarray(2 * bytes, 4 * bytes));
  F.seamShares(two, 0, 0, out, 0, bg);
  const score = F.scoreAt({ within: out }, 0, 5);
  assert.ok(score > 90 && score < 100, 'nearly all, and not all: ' + score);
  // A thing of some size in another place still matches by nothing.
  for (let y = 10; y < 30; y++) two.data.fill(250, y * w + 10, y * w + 30);
  for (let y = 40; y < 60; y++) two.data.fill(250, bytes + y * w + 60, bytes + y * w + 80);
  F.seamShares(two, 0, 0, out, 0, bg);
  assert.equal(F.scoreAt({ within: out }, 0, 5), 0);
});

test('measuring a frame at a time comes to the same as one seam after the other', () => {
  for (const [mode, ref] of [['start', 5], ['start', 0], ['end', 100], ['end', 159], ['start', 158]]) {
    for (const aware of [true, false]) {
      const frames = film(160, (i) => i / 2, 2);
      const bg = aware ? F.background(frames) : null;
      const one = F.measureRoom(160);
      F.measure(frames, ref, mode, one.dist, one.within, 0, 160, bg);
      const two = F.measureRoom(160);
      const run = F.measurer({
        w: W, h: H, count: 160, mode, ref, bg, dist: two.dist, within: two.within,
        frame: (i) => ({ data: frames.data, at: i * BYTES }),
      });
      for (let j = 0; j < 160; j++) run.push(j, frames.data, j * BYTES);
      run.finish();
      assert.deepEqual(two.within, one.within, mode + ' ' + ref + ' ' + aware);
      for (let i = 0; i < 160; i++) {
        if (Number.isNaN(one.dist[i])) assert.ok(Number.isNaN(two.dist[i]), 'frame ' + i);
        else assert.ok(Math.abs(one.dist[i] - two.dist[i]) < 1e-4, 'frame ' + i);
      }
    }
  }
});

test('a frame takes its brightness and two colour planes a quarter the size each way', () => {
  assert.equal(F.frameBytes(64, 36), 64 * 36 + 2 * 16 * 9);
  assert.equal(F.frameBytes(8, 8), 64 + 2 * 4);
});

// ---- how different two frames are ----

test('the same picture is no distance from itself, and a different one is some', () => {
  const frames = film(4, (i) => (i === 3 ? 9 : 2));
  assert.equal(F.distance(frames, 0, 1), 0);
  assert.ok(F.distance(frames, 0, 3) > 10);
  assert.equal(F.distance(frames, 0, 3), F.distance(frames, 3, 0));
});

test('a small thing in another place counts for more than grain over the whole picture', () => {
  const moved = film(2, (i) => (i ? 9 : 2));
  const grainy = film(2, () => 2, 3);
  assert.ok(F.distance(moved, 0, 1) > 4 * F.distance(grainy, 0, 1));
});

// ---- the seam ----

test('a loop closes where the frame after its last is its first again', () => {
  // The dot goes round once every 16 frames.
  const frames = film(64, (i) => i);
  assert.equal(F.seam(frames, 0, 15), 0, 'frame 16 is frame 0 again');
  assert.equal(F.seam(frames, 3, 34), 0, 'and frame 35 is frame 3 again');
  assert.ok(F.seam(frames, 0, 14) > 5, 'one frame early it is not');
  assert.ok(F.seam(frames, 0, 16) > 5, 'nor one frame late');
});

test('a thing passing the same place the other way round is not the same moment', () => {
  // A swing: across and back, 16 frames each way, standing on each column once either way.
  const swing = (i) => {
    const p = i % 32;
    return p < 16 ? p : 31 - p;
  };
  const frames = film(96, swing);
  // Frame 20 shows the dot where frame 11 does (column 11), going back.
  assert.equal(F.distance(frames, 11, 20), 0, 'the two frames are the same picture');
  assert.ok(F.seam(frames, 11, 19) > 5, 'yet a loop from 11 to 19 does not close');
  assert.equal(F.seam(frames, 11, 42), 0, 'while one a whole swing long does');
});

test('at the ends of what was read the seam uses the pairs there are', () => {
  const frames = film(32, (i) => i);
  // The loop's last frame is the last frame read: the pair at the seam itself is not there.
  assert.equal(F.seam(frames, 16, 31), 0, 'measured by the frames before it');
  assert.ok(Number.isNaN(F.seam(film(2, (i) => i), 0, 1)), 'with no pair at all it is not a number');
});

// ---- matching pixels ----

test('a colour offset in percent is so many of 255, and 0% is the very same colour only', () => {
  assert.equal(F.offsetLevel(0), 0);
  assert.equal(F.offsetLevel(5), 12);
  assert.equal(F.offsetLevel(50), 127);
  assert.equal(F.offsetLevel(100), 255);
});

test('a pixel is as far off as the furthest of its brightness and its two colour values', () => {
  const frames = plain([100, 100]);
  // One pixel 30 brighter, and the first block of 4 by 4 with one colour value 50 off.
  frames.data[BYTES + 3 * W + 9] = 130;
  frames.data[BYTES + W * H] = 150;
  const bins = new Uint32Array(256);
  F.pixelOffsets(frames, 0, 1, bins);
  assert.equal(bins[30], 1, 'the brighter pixel');
  assert.equal(bins[50], 16, 'every pixel of the block whose colour is off');
  assert.equal(bins[0], W * H - 17);
});

test('the share of matching pixels grows with the offset, and is all of them only when all match', () => {
  // The dot one column on in the second frame: 8 pixels of 128 differ, by 170.
  const frames = film(2, (i) => i);
  const out = new Uint16Array(F.OFFSET_STEPS);
  // A "loop" from frame 0 to frame 0 has the one pair at its seam: frame 0 against frame 1.
  assert.equal(F.seamShares(frames, 0, 0, out, 0), true);
  const found = { within: out };
  assert.ok(Math.abs(F.scoreAt(found, 0, 0) - 100 * 120 / 128) < 0.01, '120 of 128 pixels are the same');
  assert.ok(Math.abs(F.scoreAt(found, 0, 66) - 100 * 120 / 128) < 0.01, 'and no more at 66%, which is 168 of 255');
  assert.equal(F.scoreAt(found, 0, 67), 100, 'at 67% the dot matches too');
  assert.equal(F.scoreAt(found, 0, 100), 100);
  // The same picture: all of them at any offset.
  const same = film(2, () => 3);
  F.seamShares(same, 0, 0, out, 0);
  assert.equal(F.scoreAt(found, 0, 0), 100);
});

test('100% is said only of every pixel matching', () => {
  // A picture large enough that one pixel is less than the share's own step.
  const w = 512;
  const h = 256;
  const bytes = F.frameBytes(w, h);
  const frames = { data: new Uint8Array(2 * bytes).fill(80), w, h, count: 2 };
  frames.data[bytes + 5] = 200;
  const out = new Uint16Array(F.OFFSET_STEPS);
  F.seamShares(frames, 0, 0, out, 0);
  assert.ok(F.scoreAt({ within: out }, 0, 0) < 100);
  assert.equal(out[0], F.SHARE_FULL - 1);
  assert.equal(F.scoreShown(F.scoreAt({ within: out }, 0, 0)), 9999, 'and it is shown as 99.99%, not rounded up');
  assert.equal(F.scoreShown(100), 10000);
  assert.equal(F.scoreShown(83.714), 8371);
});

test('with a requirement of 100% and an offset of 0% only the exact same picture is found', () => {
  // The picture comes round every 16 frames, to the last bit.
  const exact = measure(film(160, (i) => i), 5, 'start');
  assert.deepEqual(F.suggest(exact, { need: 100, offset: 0, least: 0.2 }).map((x) => x.frame).slice(0, 3), [20, 36, 52]);
  // The same with a little grain over every frame: not the same picture any more.
  const grainy = measure(film(160, (i) => i, 1), 5, 'start');
  assert.equal(F.suggest(grainy, { need: 100, offset: 0, least: 0.2 }).length, 0);
  // An offset of 5% takes the grain for the same colour.
  const eased = F.suggest(grainy, { need: 100, offset: 5, least: 0.2 });
  assert.deepEqual(eased.map((x) => x.frame).sort((x, y) => x - y).slice(0, 3), [20, 36, 52]);
  assert.ok(eased.every((x) => x.score === 100));
});

test('a wider offset and a lower requirement each let more frames in', () => {
  // Brightness going up by 4 a frame: frame 0 against frame i + 1 is 4 * (i + 1) off everywhere.
  const frames = plain(Array.from({ length: 40 }, (_, i) => 20 + 4 * i));
  const found = measure(frames, 0, 'start');
  assert.equal(F.suggest(found, { need: 100, offset: 0, least: 0 }).length, 0);
  assert.ok(F.suggest(found, { need: 100, offset: 5, least: 0 }).length > 0, 'the first frames are within 12 of each other');
  assert.equal(F.suggest(found, { need: 100, offset: 100, least: 0 })[0].score, 100);
  // A film whose frames from the twentieth on have half their pixels 40
  // brighter: against an early frame half the pixels match at 5%, so a late
  // frame is found at 50% asked and not at 51%.
  const halved = plain(Array.from({ length: 40 }, () => 100));
  for (let i = 20; i < 40; i++) halved.data.fill(140, i * BYTES, i * BYTES + (W * H) / 2);
  const half = measure(halved, 5, 'start');
  const late = { least: 0, from: half.times[22] };
  const list = F.suggest(half, { need: 50, offset: 5, ...late });
  assert.ok(list.length > 0 && list.every((x) => Math.abs(x.score - 50) < 0.01), JSON.stringify(list));
  assert.equal(F.suggest(half, { need: 51, offset: 5, ...late }).length, 0);
  assert.equal(F.suggest(half, { need: 51, offset: 16, ...late })[0].score, 100, 'and all of them at 16%, which is 40 of 255');
});

// ---- frames and their times ----

test('the frame at a second is the last one that starts at or before it', () => {
  const times = timesAt(10, 10, 2);
  assert.equal(F.frameAt(times, 2), 0);
  assert.equal(F.frameAt(times, 2.05), 0);
  assert.equal(F.frameAt(times, 2.1), 1);
  assert.equal(F.frameAt(times, 2.95), 9);
  assert.equal(F.frameAt(times, 99), 9);
  assert.equal(F.frameAt(times, 0), 0, 'the first frame for anything earlier');
  assert.equal(F.frameAt([], 1), -1);
});

test('a loop is as long as its frames, the last one\'s own time included', () => {
  const times = timesAt(100, 25);
  assert.ok(Math.abs(F.loopSeconds(times, 0, 24) - 1) < 1e-9, '25 frames at 25 a second');
  assert.ok(Math.abs(F.loopSeconds(times, 10, 99) - 3.6) < 1e-9, 'the last frame read takes what the one before it took');
  // Frames that are not evenly apart: each by its own time.
  const uneven = [0, 0.04, 0.1, 0.14, 0.2];
  assert.ok(Math.abs(F.loopSeconds(uneven, 1, 3) - 0.16) < 1e-9);
});

// ---- the suggestions ----

test('from a set start, the suggestions are the frames each round ends on, the shortest first', () => {
  const frames = film(160, (i) => i);
  const found = measure(frames, 5, 'start');
  const list = F.suggest(found, { max: 5, need: 100, least: 0.2 });
  assert.deepEqual(list.map((x) => x.frame), [20, 36, 52, 68, 84], 'every sixteenth frame from frame 5 on');
  assert.ok(list.every((x) => x.s === 5 && x.e === x.frame));
  assert.ok(list.every((x) => x.score === 100));
  assert.ok(Math.abs(list[0].seconds - 16 / 30) < 1e-9);
});

test('from a set end, the suggestions are the frames to start on', () => {
  const frames = film(160, (i) => i);
  const found = measure(frames, 100, 'end');
  const list = F.suggest(found, { max: 3, need: 100, least: 0.2 });
  assert.deepEqual(list.map((x) => x.frame), [85, 69, 53], 'frame 101 is frame 85 again, and 69, and 53');
  assert.ok(list.every((x) => x.e === 100 && x.s === x.frame));
});

test('the minimum length, the search range and the number asked for each cut the list', () => {
  const frames = film(160, (i) => i);
  const found = measure(frames, 5, 'start');
  const least = F.suggest(found, { max: 5, need: 100, least: 1 });
  assert.equal(least[0].frame, 36, 'the round of 16 frames is shorter than a second');
  const ranged = F.suggest(found, { max: 5, need: 100, least: 0.2, to: found.times[60] });
  assert.deepEqual(ranged.map((x) => x.frame), [20, 36, 52]);
  const from = F.suggest(measure(frames, 100, 'end'), { max: 5, need: 100, least: 0.2, from: found.times[60] });
  assert.deepEqual(from.map((x) => x.frame), [85, 69]);
  assert.equal(F.suggest(found, { max: 2, need: 100, least: 0.2 }).length, 2);
  // Twenty rounds in the film, and no more than ten of them are ever offered.
  const long = measure(film(400, (i) => i), 5, 'start');
  assert.equal(F.suggest(long, { max: 99, need: 100, least: 0.2 }).length, 10, 'never more than ten');
  assert.equal(F.suggest(long, { need: 100, least: 0.2 }).length, 10, 'and ten when no number is asked for');
});

test('the requirement leaves out what does not match that well, and may leave nothing', () => {
  // A picture that only ever gets brighter never comes back: nothing closes.
  const found = measure(plain(Array.from({ length: 20 }, (_, i) => 20 + 10 * i)), 0, 'start');
  assert.equal(F.suggest(found, { max: 5, need: 90, least: 0 }).length, 0);
  assert.ok(F.suggest(found, { max: 5, need: 0, least: 0 }).length > 0, 'asked for anything at all, the least bad are offered');
});

test('one suggestion a dip: the frames next to a good one are not offered beside it', () => {
  const frames = film(160, (i) => i / 4, 1);
  const found = measure(frames, 0, 'start');
  const list = F.suggest(found, { max: 5, need: 0, least: 0.2 });
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      assert.ok(Math.abs(found.times[list[i].frame] - found.times[list[j].frame]) >= F.DIP_SECONDS - 1e-9);
    }
  }
});

test('the best first: the percentage to the hundredth, then the closer pictures, then the shorter loop', () => {
  const times = timesAt(200, 30);
  const { dist, within } = F.measureRoom(200);
  const set = (i, percent, d) => {
    dist[i] = d;
    within.fill(Math.round((percent / 100) * F.SHARE_FULL), i * F.OFFSET_STEPS, (i + 1) * F.OFFSET_STEPS);
  };
  // Well apart, so each is a suggestion of its own.
  set(40, 99.5, 1);
  set(70, 99.75, 3);
  set(100, 99.75, 2);
  set(130, 99.75, 2);
  set(160, 99.751, 9);
  const found = { mode: 'start', ref: 0, times, dist, within };
  const list = F.suggest(found, { need: 1, least: 0 });
  // 99.751 shows as 99.75 like the others; among those four the closer pictures first, and of 100 and 130 the shorter.
  assert.deepEqual(list.map((x) => x.frame), [100, 130, 70, 160, 40]);
  assert.deepEqual(list.map((x) => x.score.toFixed(2)), ['99.75', '99.75', '99.75', '99.75', '99.50']);
});

test('nothing measured gives no suggestions', () => {
  assert.deepEqual(F.suggest(null, { max: 3 }), []);
  assert.deepEqual(F.suggest({ mode: 'start', ref: 0 }, { max: 3 }), []);
  assert.deepEqual(F.suggest({ mode: 'start', ref: 0, times: timesAt(4), dist: new Float32Array(4) }, { max: 3 }), [], 'nor what has no shares');
});

// ---- the scan's command line ----

test('the scan seeks before the file, crops, and writes every frame once with its time', () => {
  const args = F.scanArgs({ file: 'C:/a b/clip.mp4', from: 12.5, seconds: 30, crop: { x: 10, y: 20, width: 640, height: 360 }, w: 64, h: 36 });
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.ok(args.indexOf('-ss') < args.indexOf('-i'), 'as the export opens it');
  assert.equal(at('-ss'), '12.500000');
  assert.equal(at('-t'), '30.000000');
  assert.equal(at('-i'), 'C:/a b/clip.mp4');
  assert.equal(at('-vf'), 'crop=640:360:10:20,scale=64:36:flags=area,showinfo=checksum=0');
  assert.equal(at('-fps_mode'), 'passthrough');
  assert.equal(at('-pix_fmt'), 'yuv410p');
  assert.equal(args[args.length - 1], 'pipe:1');
  assert.ok(args.includes('-an'));
  const whole = F.scanArgs({ file: 'a.mp4', from: 0, seconds: 1, crop: null, w: 64, h: 36 });
  assert.equal(whole[whole.indexOf('-vf') + 1], 'scale=64:36:flags=area,showinfo=checksum=0');
  assert.ok(!whole.includes('-frames:v'));
});

test('V5.6.2: a stretch that is not held is read for its times and a frame every so often, then for its pictures alone', () => {
  const vf = (job) => {
    const args = F.scanArgs({ file: 'a.mp4', from: 2, seconds: 60, crop: null, w: 1920, h: 1080, ...job });
    return args[args.indexOf('-vf') + 1];
  };
  assert.equal(vf({ every: 0.9375 }),
    "showinfo=checksum=0,select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.937500)',scale=1920:1080:flags=area",
    'every frame\'s time is said before the frames are thinned out, and only the kept ones are made the size');
  assert.equal(vf({ times: false }), 'scale=1920:1080:flags=area');
  const few = F.scanArgs({ file: 'a.mp4', from: 2, seconds: 3, crop: null, w: 1920, h: 1080, most: 6 });
  assert.equal(few[few.indexOf('-frames:v') + 1], '6');
  assert.ok(few.indexOf('-frames:v') > few.indexOf('-i'));
});

// ---- V5.6.2: the comparing on threads ----

const Pool = require('../src/loopPool');

/** A search's comparing run through the pool on `threads` threads. */
async function pooled(frames, ref, mode, bg, threads, near = null) {
  const room = F.measureRoom(frames.count);
  const run = Pool.comparer({
    w: frames.w, h: frames.h, count: frames.count, mode, ref, bg, dist: room.dist, within: room.within,
    // `near`: only the frames at the set one are there to be asked for, as in a stretch that is not held.
    frame: (i) => (near && (i < near[0] || i > near[1]) ? null : { data: frames.data, at: i * BYTES }),
  }, threads);
  let waited = 0;
  for (let j = 0; j < frames.count; j++) {
    const wait = run.push(j, frames.data, j * BYTES);
    if (wait) {
      waited += 1;
      await wait;
    }
  }
  await run.done();
  return { ...room, waited, threads: run.threads };
}

test('compared on threads, a search comes to the very same figures', async () => {
  const frames = film(240, (i) => i / 2, 2);
  const bg = F.background(frames);
  for (const [mode, ref] of [['start', 5], ['end', 200]]) {
    const one = F.measureRoom(240);
    F.measure(frames, ref, mode, one.dist, one.within, 0, 240, bg);
    for (const threads of [0, 1, 3]) {
      const two = await pooled(frames, ref, mode, bg, threads);
      assert.equal(two.threads, threads);
      assert.deepEqual(two.within, one.within, mode + ' on ' + threads);
      for (let i = 0; i < 240; i++) {
        if (Number.isNaN(one.dist[i])) assert.ok(Number.isNaN(two.dist[i]), 'frame ' + i);
        else assert.ok(Math.abs(one.dist[i] - two.dist[i]) < 1e-4, 'frame ' + i);
      }
    }
  }
});

test('a frame pushed while every thread is busy waits its turn, and none is lost', async () => {
  const frames = film(400, (i) => i / 3, 1);
  const bg = F.background(frames);
  const one = F.measureRoom(400);
  F.measure(frames, 9, 'start', one.dist, one.within, 0, 400, bg);
  const two = await pooled(frames, 9, 'start', bg, 2);
  assert.ok(two.waited > 0, 'there was not always room');
  assert.deepEqual(two.within, one.within);
});

test('with only the frames at the set one to hand, as for a stretch that is not held, the figures are the same', async () => {
  const frames = film(200, (i) => i / 2, 2);
  const bg = F.background(frames);
  for (const [mode, ref] of [['start', 40], ['end', 150]]) {
    const one = F.measureRoom(200);
    F.measure(frames, ref, mode, one.dist, one.within, 0, 200, bg);
    const two = await pooled(frames, ref, mode, bg, 3, [ref - F.SEAM_REACH, ref + F.SEAM_REACH + 1]);
    assert.deepEqual(two.within, one.within, mode);
  }
});

test('a comparing that is stopped ends, and says so', async () => {
  const frames = film(300, (i) => i, 1);
  const room = F.measureRoom(300);
  const run = Pool.comparer({
    w: W, h: H, count: 300, mode: 'start', ref: 0, bg: null, dist: room.dist, within: room.within,
    frame: (i) => ({ data: frames.data, at: i * BYTES }),
  }, 2);
  for (let j = 0; j < 50; j++) {
    const wait = run.push(j, frames.data, j * BYTES);
    if (wait) await wait;
  }
  run.stop();
  await assert.rejects(run.done(), (err) => err.stopped === true);
  assert.equal(run.push(60, frames.data, 60 * BYTES), null, 'and takes nothing more');
});

test('a frame\'s time is read off showinfo\'s line and no other', () => {
  const line = '[Parsed_showinfo_1 @ 000001e5c0a6f8c0] n:   3 pts:   3003 pts_time:0.125125 duration:   1001 duration_time:0.0417083 fmt:yuv420p';
  assert.equal(F.showinfoTime(line), 0.125125);
  assert.equal(F.showinfoTime('[Parsed_showinfo_2 @ 0x1] n:   0 pts:      0 pts_time:0       duration:    512'), 0);
  assert.equal(F.showinfoTime('[Parsed_showinfo_1 @ 0x1] config in time_base: 1/24000, frame_rate: 24000/1001'), null);
  assert.equal(F.showinfoTime('frame=  120 fps=0.0 q=-0.0 size=     300KiB time=00:00:05.00'), null);
  assert.equal(F.showinfoTime(''), null);
});

// ---- Confirm: the track cut down, or the loop copied ----

const video = (id, extra = {}) => M.createLayer({
  id, type: 'video', src: 'film.mp4', start: 2, sourceIn: 1, duration: 10, sourceDuration: 60, lane: 0, ...extra,
});
const sound = (id, extra = {}) => M.createLayer({
  id, type: 'audio', src: 'film.mp4', start: 2, sourceIn: 1, duration: 10, sourceDuration: 60, lane: 0, ...extra,
});
const byId = (layers, id) => layers.find((l) => l.id === id);
const near = (a, b) => Math.abs(a - b) < 1e-6;

test('only a video file\'s track can be looped, and not a piece of a join', () => {
  assert.equal(M.loopable(video('v')), true);
  assert.equal(M.loopable(sound('a')), false);
  assert.equal(M.loopable(video('j', { joinId: 'j1' })), false);
  assert.equal(M.loopable(M.createLayer({ id: 'i', kind: 'image', src: 'p.png' })), false);
  assert.equal(M.loopable(M.createLayer({ id: 't', kind: 'gen', gen: { form: 'text' } })), false);
  assert.equal(M.loopable(null), false);
});

test('the loop\'s place on the timeline follows from where it is in the file', () => {
  const span = M.loopSpan(video('v'), 3.5, 2);
  assert.deepEqual(span, { start: 4.5, end: 6.5, sourceIn: 3.5, duration: 2 });
  const fast = M.loopSpan(video('v', { speed: 2, duration: 5 }), 3, 4);
  assert.deepEqual(fast, { start: 3, end: 5, sourceIn: 3, duration: 2 }, 'at twice the speed half as long on the timeline');
  assert.equal(M.loopSpan(video('v'), 3.5, 0.01), null, 'shorter than a clip can be');
  const held = M.loopSpan(video('v'), 10, 9);
  assert.ok(near(held.end, 12), 'held inside the track');
});

test('Cut original cuts the track down to the loop where it stands, its sound with it', () => {
  const layers = M.arrangeLanes([video('v', { groupId: 'g' }), sound('a', { groupId: 'g' }), video('other', { src: 'b.mp4', lane: 1 })]);
  const next = M.loopCut(layers, 'v', 3.5, 2);
  const v = byId(next, 'v');
  assert.ok(near(v.start, 4.5) && near(v.duration, 2) && near(v.sourceIn, 3.5));
  const a = byId(next, 'a');
  assert.ok(near(a.start, 4.5) && near(a.duration, 2) && near(a.sourceIn, 3.5));
  assert.equal(byId(next, 'other'), byId(layers, 'other'), 'another track is not touched');
  assert.equal(next.length, 3, 'nothing is added and nothing split off');
  assert.equal(v.groupId, 'g');
});

test('the cut lands on the very second it was given', () => {
  const layers = [video('v', { sourceIn: 0.333333, start: 0.1 })];
  const from = 2.836167;
  const v = byId(M.loopCut(layers, 'v', from, 2.669333), 'v');
  assert.equal(v.sourceIn, from);
  assert.equal(v.duration, 2.669333);
});

test('a cut end carries no fade and no transition, an end left alone keeps its own', () => {
  const faded = { fadeIn: 1, fadeOut: 1, fadeInCurve: 'slow', fadeOutTransition: { kind: 'wipe' } };
  const middle = byId(M.loopCut([video('v', faded)], 'v', 3.5, 2), 'v');
  assert.equal(middle.fadeIn, 0);
  assert.equal(middle.fadeOut, 0);
  assert.equal(middle.fadeInCurve, 'linear');
  assert.equal(middle.fadeOutTransition, null);
  const fromStart = byId(M.loopCut([video('v', faded)], 'v', 1, 2), 'v');
  assert.equal(fromStart.fadeIn, 1, 'the loop starts where the track did');
  assert.equal(fromStart.fadeOut, 0);
});

test('keyframes stay where they were on the timeline when the start is cut', () => {
  const keyed = video('v', { keyframes: [{ id: 'k', t: 4, crop: null, render: { x: 0, y: 0, width: 100, height: 100 } }] });
  const v = byId(M.loopCut([keyed], 'v', 3.5, 2), 'v');
  assert.ok(near(v.keyframes[0].t, 1.5), 'four seconds in was 2.5 after the old start, and the start moved by that');
});

test('Copy from original leaves the track as it is and puts the loop on a new row straight above', () => {
  const layers = M.arrangeLanes([video('top', { src: 'b.mp4', lane: 0, start: 0, duration: 3 }), video('v', { lane: 1 })]);
  const out = M.loopCopy(layers, 'v', 3.5, 2);
  const copy = byId(out.layers, out.id);
  assert.ok(copy && copy.id !== 'v');
  assert.ok(near(copy.start, 4.5) && near(copy.duration, 2) && near(copy.sourceIn, 3.5));
  assert.equal(copy.src, 'film.mp4');
  const v = byId(out.layers, 'v');
  assert.ok(near(v.start, 2) && near(v.duration, 10) && near(v.sourceIn, 1), 'the original is untouched');
  assert.equal(copy.lane, v.lane - 1, 'straight above it');
  assert.equal(byId(out.layers, 'top').lane, 0, 'the row over them stays the top one');
  assert.equal(out.layers.filter((l) => l.type === 'video' && l.lane === copy.lane).length, 1, 'on a row of its own');
});

test('the copy takes its sound along as a group of their own, the sound on a new row under the original\'s', () => {
  const layers = M.arrangeLanes([video('v', { groupId: 'g' }), sound('a', { groupId: 'g' }), sound('music', { src: 'm.mp3', lane: 1 })]);
  const out = M.loopCopy(layers, 'v', 3.5, 2);
  const copy = byId(out.layers, out.id);
  const copies = out.layers.filter((l) => l.groupId === copy.groupId);
  assert.equal(copies.length, 2);
  assert.ok(copy.groupId && copy.groupId !== 'g');
  const voice = copies.find((l) => l.type === 'audio');
  assert.ok(near(voice.start, 4.5) && near(voice.duration, 2) && near(voice.sourceIn, 3.5));
  assert.equal(voice.lane, byId(out.layers, 'a').lane + 1);
  assert.equal(byId(out.layers, 'music').lane, 2, 'the row that was under it moved down one');
  assert.equal(byId(out.layers, 'a').groupId, 'g');
  assert.equal(out.layers.length, 5);
});

test('with no such stretch, or on what cannot be looped, nothing changes', () => {
  const layers = [video('v'), sound('a')];
  assert.equal(M.loopCut(layers, 'v', 3.5, 0), layers);
  assert.equal(M.loopCut(layers, 'a', 3.5, 2), layers);
  assert.equal(M.loopCut(layers, 'nobody', 3.5, 2), layers);
  const out = M.loopCopy(layers, 'a', 3.5, 2);
  assert.equal(out.layers, layers);
  assert.equal(out.id, null);
});

test('a partner on a locked row is left as it is', () => {
  const layers = M.arrangeLanes([video('v', { groupId: 'g' }), sound('a', { groupId: 'g', locked: true })]);
  const next = M.loopCut(layers, 'v', 3.5, 2);
  assert.ok(near(byId(next, 'a').duration, 10));
  assert.ok(near(byId(next, 'v').duration, 2));
  assert.equal(M.loopCopy(layers, 'v', 3.5, 2).layers.length, 3, 'and is not copied');
});
