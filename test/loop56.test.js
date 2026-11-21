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
  assert.deepEqual(F.thumbSize(1920, 1080), { w: 64, h: 36 });
  const tall = F.thumbSize(1080, 1920);
  assert.ok(tall.h > tall.w);
  assert.equal(tall.w % 4, 0);
  assert.equal(tall.h % 4, 0);
  assert.ok(Math.abs(tall.w * tall.h - F.THUMB_PIXELS) < F.THUMB_PIXELS * 0.2);
  const many = F.thumbSize(1920, 1080, F.THUMB_MANY + 1);
  assert.ok(many.w * many.h < 64 * 36 / 3, 'a very long stretch is held at a quarter the size');
  assert.deepEqual(F.thumbSize(0, 0), { w: 64, h: 36 }, 'a size nobody measured is taken as 16:9');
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
