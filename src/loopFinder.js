'use strict';

// V5.6. The Loop Editor's sums: which frame of a video track looks most like
// another one, so that the track cut between the two plays round without a
// jump.
//
// The user: "Lets say I select a startframe (or if none is set, take the
// tracks 1st frame), then press "find best looping frame", it checks every
// frame from startframe + min_loop_duration onwards to find the best matching
// frame to end on and presents that to the user as suggested loop end frame."
//
// How: ffmpeg plays the stretch once into very small pictures (loopScan.js),
// and everything after that is arithmetic on those. A loop from frame s to
// frame e plays e and then s again, so it is seamless when s looks like the
// frame that would have come after e. That is what is measured: frame s
// against frame e + 1, and a few frames either side of both against each
// other, so that a pendulum passing the same place the other way round does
// not count as the same moment.
//
// What "looks like" means is the user's: "Matching pixel requirement" is the
// share of the picture's pixels that match, and a pixel matches when its
// colour is no further off than the "Per pixel color offset". "With both
// combined matching pixel requirement 100% and color offset 0% it must be the
// exact same picture to be found, but with matching pixel requirement 90% and
// color offset 5% there is a much wider range of possible frames." So for
// every frame the share of matching pixels is kept for each offset from 0 to
// 100%, and the window's two sliders pick from that with nothing measured
// again.
//
// V5.6.1. Two things were added to that. The user: "Objects (static) should be
// determined fast across frames that never change (like black/white bars, a
// logo never or barely changing/moving position). An item in the start frame
// should be kinda recognized (rough shape or pixels it colorized in a matching
// size/direction) in the end-of-loop frame as well." So the stretch is looked
// over once for the colour every pixel has most of the time, its usual picture
// (background), and a pixel is an item in a frame where it is further off
// that than the colour offset. Only the pixels where one of the two frames
// has an item are counted: Matching is the share of those that match. A wall,
// a sky, bars and a logo no longer vote for two frames whose moving things
// are somewhere else.
//
// And the size the pictures are compared at is the user's to choose,
// "Comparison Fidelity": "Rough estimate" at 64 by 36 up to "Exact match" at
// 512 by 288, never finer than the cropped picture itself.
//
// V5.6.2. And from there on, the user's "increase the steps up to the source
// image quality (max 4k at 3840x2160)": 720p, 1080p, 1440p and 2160p, and the
// cropped picture's own size where it is none of those. A stretch at such a
// size is too large to hold, a minute of 4K being 17 gigabytes, so it is
// compared while ffmpeg reads it, a frame at a time, by several threads
// (loopScan.js, loopPool.js).
//
// Pure, no Electron and no DOM: the main process measures with it and the
// window picks the suggestions with it, so both load this one file.

const loopFinder = (() => {
  // The sizes the pictures can be compared at, coarsest first, each as its
  // size for a 16:9 picture: any other shape gets as many pixels in its own
  // shape. The names and the colours are the user's: "Tint "Rough estimate
  // (64x36) light green, going through green "Loose comparison" (128x72)
  // which will be the detault, over "Close comparison" as yellow, from then
  // onwards it goes uphill with pixels: 720p as orange, 1080p as red, 1440p as
  // deeper red, 2160p as even deeper red almost black". The colours between
  // the ones they named are mine.
  const LEVELS = [
    { id: 'rough', name: 'Rough estimate', w: 64, h: 36, tint: '#c9f5c0' },
    { id: 'estimate', name: 'Estimate', w: 96, h: 54, tint: '#93e38c' },
    { id: 'loose', name: 'Loose comparison', w: 128, h: 72, tint: '#4cc85a' },
    { id: 'plain', name: 'Comparison', w: 192, h: 108, tint: '#a9d84b' },
    { id: 'close', name: 'Close comparison', w: 256, h: 144, tint: '#f2d94a' },
    { id: 'near', name: 'Near exact match', w: 384, h: 216, tint: '#f6c043' },
    { id: 'exact', name: 'Exact match', w: 512, h: 288, tint: '#f7a63b' },
    { id: 'p720', name: '720p', w: 1280, h: 720, tint: '#f2841c' },
    { id: 'p1080', name: '1080p', w: 1920, h: 1080, tint: '#de3226' },
    { id: 'p1440', name: '1440p', w: 2560, h: 1440, tint: '#a31616' },
    { id: 'p2160', name: '2160p', w: 3840, h: 2160, tint: '#470909' },
  ];
  // The user: ""Loose comparison" (128x72) which will be the detault".
  const LEVEL_DEFAULT = 'loose';
  // The finest level there is to choose.
  const LEVEL_MOST = 'p2160';
  // The cropped picture's own size, where no level is that size.
  const LEVEL_OWN = 'own';
  // A level with more than this share of the picture's own pixels is the
  // picture itself, pixel for pixel, and not a picture a hair smaller.
  const OWN_SHARE = 0.8;
  // The small picture of the default level: about this many pixels.
  const THUMB_PIXELS = 128 * 72;
  // The most the pictures of one stretch may take while they are held, in
  // bytes. A stretch that would take more is not held: it is compared while
  // it is read, and read again for every search.
  const HOLD_BYTES = 1024 * 1024 * 1024;
  // What the frames the usual picture of such a stretch is taken from may
  // take, and the fewest of them there are whatever their size.
  const SAMPLE_BYTES = 512 * 1024 * 1024;
  const SAMPLE_LEAST = 9;
  // The usual picture is taken from at most this many frames, spread over
  // the stretch.
  const SAMPLE_MOST = 64;
  // The fewest pixels a share is taken of, as a share of all of them: where
  // hardly anything is an item, one pixel does not swing the result from all
  // to nothing.
  const ITEM_FLOOR = 1 / 400;
  // Frames compared either side of the seam, the seam's own pair included:
  // up to 2 * SEAM_REACH + 1 pairs.
  const SEAM_REACH = 2;
  // Two suggestions are never closer together than this many seconds: the
  // frames next to a good one are nearly as good, and are the same loop.
  const DIP_SECONDS = 0.5;
  // The offsets a share of matching pixels is kept for: 0 to 100%, whole.
  const OFFSET_STEPS = 101;
  // The offset the window opens with: the user's "default at 5%".
  const OFFSET_DEFAULT = 5;
  // A share as it is kept, in a Uint16: this for every pixel matching, and
  // less for anything less, so 100% is only ever said of all of them.
  const SHARE_FULL = 65535;
  // The most loops ever suggested. The user: "Show up to the highest 10
  // matching frames by default".
  const SUGGEST_MOST = 10;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const levelById = (id) => LEVELS.find((l) => l.id === id) || null;
  const four = (n) => Math.max(8, Math.round(n / 4) * 4);

  /**
   * The size the pictures are compared at: for a crop of `cropW` by `cropH`
   * source pixels at the level `id`. As many pixels as the level has, in the
   * shape of the crop, both sides a multiple of four (which is what the
   * colour planes of yuv410p are a quarter of); and the crop's own size,
   * whatever it is, where the level is that fine or the crop's own size is
   * what was asked for. Never larger than the crop.
   */
  function thumbSize(cropW, cropH, id = LEVEL_DEFAULT) {
    const known = cropW > 0 && cropH > 0;
    const ratio = known ? cropW / cropH : 16 / 9;
    const own = known ? Math.round(cropW) * Math.round(cropH) : Infinity;
    const finest = LEVELS[LEVELS.length - 1];
    const level = id === LEVEL_OWN ? null : (levelById(id) || levelById(LEVEL_DEFAULT));
    // The crop's own size, unless it is larger than the finest level is.
    const pixels = level ? level.w * level.h : (own <= (finest.w * finest.h) / OWN_SHARE ? own : finest.w * finest.h);
    if (known && pixels > own * OWN_SHARE) return { w: Math.round(cropW), h: Math.round(cropH) };
    let w = four(Math.sqrt(pixels * clamp(ratio, 0.1, 10)));
    let h = four(pixels / w);
    if (known) {
      w = Math.min(w, Math.round(cropW));
      h = Math.min(h, Math.round(cropH));
    }
    return { w, h };
  }

  /** The colour between two, `at` from 0 (the first) to 1, as '#rrggbb'. */
  function tintBetween(one, two, at) {
    const part = (hex, n) => parseInt(hex.slice(1 + 2 * n, 3 + 2 * n), 16);
    let out = '#';
    for (let n = 0; n < 3; n++) {
      const v = Math.round(part(one, n) + (part(two, n) - part(one, n)) * clamp(at, 0, 1));
      out += v.toString(16).padStart(2, '0');
    }
    return out;
  }

  /** The colour for a picture of `pixels` pixels: its level's, or between the two levels it lies between. */
  function tintAt(pixels) {
    const sizes = LEVELS.map((l) => l.w * l.h);
    if (pixels <= sizes[0]) return LEVELS[0].tint;
    for (let n = 1; n < LEVELS.length; n++) {
      if (pixels > sizes[n]) continue;
      const at = Math.log(pixels / sizes[n - 1]) / Math.log(sizes[n] / sizes[n - 1]);
      return tintBetween(LEVELS[n - 1].tint, LEVELS[n].tint, at);
    }
    return LEVELS[LEVELS.length - 1].tint;
  }

  /** Whether writing on a colour is read better dark (true) than light. */
  function tintIsLight(tint) {
    const part = (n) => parseInt(tint.slice(1 + 2 * n, 3 + 2 * n), 16);
    return 0.299 * part(0) + 0.587 * part(1) + 0.114 * part(2) > 140;
  }

  /**
   * The levels there are to choose for a crop of `cropW` by `cropH` source
   * pixels, coarsest first: each { id, name (null for the crop's own size),
   * w, h, own: whether that is the crop pixel for pixel, tint, dark: whether
   * its writing is dark }. The user: "the selectable compare-quality options
   * must be limited be the source tracks quality itself. A 720p track should
   * not get the option to scan for loop frames at 4k". So none with more
   * pixels than the crop has, and where the last one is still coarser than
   * the crop, the crop's own size after it. `most` is the finest level
   * offered.
   */
  function levelsFor(cropW, cropH, most = LEVEL_MOST) {
    const known = cropW > 0 && cropH > 0;
    const own = known ? Math.round(cropW) * Math.round(cropH) : Infinity;
    const top = Math.max(0, LEVELS.findIndex((l) => l.id === most));
    const out = [];
    const entry = (id, name) => {
      const size = thumbSize(cropW, cropH, id);
      const tint = id === LEVEL_OWN ? tintAt(size.w * size.h) : levelById(id).tint;
      return {
        id, name, w: size.w, h: size.h,
        own: known && size.w === Math.round(cropW) && size.h === Math.round(cropH),
        tint, dark: tintIsLight(tint),
      };
    };
    for (let n = 0; n <= top; n++) {
      const l = LEVELS[n];
      if (l.w * l.h > own) break;
      out.push(entry(l.id, l.name));
    }
    const last = out[out.length - 1];
    const next = LEVELS[out.length];
    // The crop's own size after them: where it is smaller than the next
    // level would be, or there is no next one, and it is no finer than the
    // finest that may be offered.
    if (known && (!last || !last.own) && (!next || own < next.w * next.h)) {
      const size = thumbSize(cropW, cropH, LEVEL_OWN);
      const whole = size.w === Math.round(cropW) && size.h === Math.round(cropH);
      if (whole && own <= (LEVELS[top].w * LEVELS[top].h) / OWN_SHARE) out.push(entry(LEVEL_OWN, null));
    }
    return out;
  }

  /** The level of `list` (what levelsFor gave) to use for one asked for by `id`: that one, or the finest there is that is no finer. */
  function levelAmong(list, id) {
    if (!list.length) return null;
    const found = list.find((l) => l.id === id);
    if (found) return found;
    const rank = (x) => (x === LEVEL_OWN ? Infinity : LEVELS.findIndex((l) => l.id === x));
    const want = rank(id);
    if (want < 0) return list.find((l) => l.id === LEVEL_DEFAULT) || list[list.length - 1];
    let best = list[0];
    for (const l of list) {
      if (rank(l.id) <= want) best = l;
    }
    return best;
  }

  /** Whether a stretch of about `frames` frames at `size` is held while the window is open, and not read again for every search. */
  function holds(size, frames) {
    return frames * frameBytes(size.w, size.h) <= HOLD_BYTES;
  }

  /** How many frames the usual picture of a stretch that is not held is taken from, at `size`. */
  function sampleRoom(size) {
    return clamp(Math.floor(SAMPLE_BYTES / frameBytes(size.w, size.h)), SAMPLE_LEAST, SAMPLE_MOST);
  }

  /** Bytes one small picture takes as yuv410p: the brightness, then two colour planes a quarter the size each way. */
  function frameBytes(w, h) {
    return w * h + 2 * (Math.ceil(w / 4) * Math.ceil(h / 4));
  }

  /**
   * How different two frames of `frames` ({ data, w, h, count }) are, 0 for
   * the same picture up to 255. The root of the mean square, so a small thing
   * in another place counts for more than grain spread over the whole
   * picture; brightness counts twice what colour does.
   */
  function distance(frames, a, b) {
    const { data, w, h } = frames;
    const luma = w * h;
    const size = frameBytes(w, h);
    let pa = a * size;
    let pb = b * size;
    let sumY = 0;
    for (let i = 0; i < luma; i++) {
      const d = data[pa + i] - data[pb + i];
      sumY += d * d;
    }
    pa += luma;
    pb += luma;
    const chroma = size - luma;
    let sumC = 0;
    for (let i = 0; i < chroma; i++) {
      const d = data[pa + i] - data[pb + i];
      sumC += d * d;
    }
    return Math.sqrt((2 * sumY / luma + sumC / chroma) / 3);
  }

  /**
   * How well a loop from frame `s` to frame `e` closes: frame s against
   * frame e + 1, with the pairs up to SEAM_REACH either side of them, as
   * many as the frames at hand allow. NaN when not one pair is there, which
   * is a loop from the very first frame to the very last.
   */
  function seam(frames, s, e) {
    const n = frames.count;
    let sum = 0;
    let pairs = 0;
    for (let k = -SEAM_REACH; k <= SEAM_REACH; k++) {
      const a = s + k;
      const b = e + 1 + k;
      if (a < 0 || b < 0 || a >= n || b >= n) continue;
      sum += distance(frames, a, b);
      pairs += 1;
    }
    return pairs ? sum / pairs : NaN;
  }

  /** The most a pixel's colour may be off to match at an offset of `percent`, of 255. */
  function offsetLevel(percent) {
    return Math.floor((clamp(Number(percent) || 0, 0, 100) * 255) / 100 + 1e-9);
  }

  /**
   * How far off each pixel of frame `a` is from the same pixel of frame `b`,
   * counted into `bins` (256 of them, one for each distance). A pixel's
   * distance is the largest of its three: its brightness, and the two colour
   * values of the block of 4 by 4 it lies in.
   */
  function pixelOffsets(frames, a, b, bins) {
    const { data, w, h } = frames;
    const luma = w * h;
    const cw = Math.ceil(w / 4);
    const plane = cw * Math.ceil(h / 4);
    const size = frameBytes(w, h);
    const ya = a * size;
    const yb = b * size;
    const ua = ya + luma;
    const ub = yb + luma;
    const va = ua + plane;
    const vb = ub + plane;
    let i = 0;
    for (let y = 0; y < h; y++) {
      const row = (y >> 2) * cw;
      for (let x = 0; x < w; x++, i++) {
        const c = row + (x >> 2);
        let d = data[ya + i] - data[yb + i];
        if (d < 0) d = -d;
        let e = data[ua + c] - data[ub + c];
        if (e < 0) e = -e;
        if (e > d) d = e;
        e = data[va + c] - data[vb + c];
        if (e < 0) e = -e;
        if (e > d) d = e;
        bins[d] += 1;
      }
    }
  }

  // ---- the usual picture ----

  /**
   * The frames the usual picture is taken from: all of `count` where there
   * are no more than `most`, and otherwise `most` of them spread over the
   * stretch. Spread by the golden ratio and not in even steps, so that a
   * picture coming round every so many frames is not met at the same place
   * of its round every time.
   */
  function sampleFrames(count, most = SAMPLE_MOST) {
    const n = Math.max(0, Math.floor(count));
    if (n <= most) return Array.from({ length: n }, (_, i) => i);
    const seen = new Set();
    for (let k = 0; k < most; k++) seen.add(Math.min(n - 1, Math.floor((((k + 0.5) * 0.6180339887498949) % 1) * n)));
    return [...seen].sort((a, b) => a - b);
  }

  /**
   * The usual picture of `frames`: for every value of the small picture (its
   * brightness and its two colour planes) the middle one of what the frames
   * `picked` have there. frameBytes long. What stands still is itself in it,
   * and what something passes over is as it is with nothing on it, as long as
   * it is free more often than not.
   */
  function background(frames, picked = sampleFrames(frames.count)) {
    const { data, w, h } = frames;
    const size = frameBytes(w, h);
    const out = new Uint8Array(size);
    const n = picked.length;
    if (!n) return out;
    const at = picked.map((i) => i * size);
    const col = new Uint8Array(n);
    const mid = n >> 1;
    for (let p = 0; p < size; p++) {
      // Sorted as they come in: mostly the same value again, which costs nothing.
      for (let s = 0; s < n; s++) {
        const v = data[at[s] + p];
        let j = s;
        while (j > 0 && col[j - 1] > v) {
          col[j] = col[j - 1];
          j -= 1;
        }
        col[j] = v;
      }
      out[p] = col[mid];
    }
    return out;
  }

  /**
   * How far each pixel of the frame at `at` in `data` is off the usual
   * picture `bg`, into `out`, one value a pixel: the largest of its
   * brightness and its block's two colour values, as pixelOffsets has it.
   * `tmp` is room for a colour plane.
   */
  function offUsual(data, at, bg, w, h, out, tmp) {
    const luma = w * h;
    const cw = Math.ceil(w / 4);
    const plane = cw * Math.ceil(h / 4);
    const u = at + luma;
    const v = u + plane;
    for (let c = 0; c < plane; c++) {
      let d = data[u + c] - bg[luma + c];
      if (d < 0) d = -d;
      let e = data[v + c] - bg[luma + plane + c];
      if (e < 0) e = -e;
      tmp[c] = e > d ? e : d;
    }
    let i = 0;
    for (let y = 0; y < h; y++) {
      const row = (y >> 2) * cw;
      for (let x = 0; x < w; x++, i++) {
        let d = data[at + i] - bg[i];
        if (d < 0) d = -d;
        const e = tmp[row + (x >> 2)];
        out[i] = e > d ? e : d;
      }
    }
  }

  // ---- matching pixels ----

  /**
   * What is counted of the pairs of frames across one seam: `pairs` how
   * many, `far` the sum of their distances, `top` the furthest any pixel is
   * off, `items[m]` the pixels whose further frame is m off the usual
   * picture, and `match` such that its sum up to a level is the pixels that
   * are items at that level and match at it. `frame` is whose seam it is.
   */
  function seamCount() {
    return { frame: -1, pairs: 0, far: 0, top: 0, items: new Uint32Array(256), match: new Int32Array(256) };
  }

  function seamCountClear(acc, frame) {
    acc.frame = frame;
    acc.pairs = 0;
    acc.far = 0;
    acc.top = 0;
    acc.items.fill(0);
    acc.match.fill(0);
  }

  /**
   * One pair of frames counted into `acc`: the frame at `a` in `A` against
   * the one at `b` in `B`, `offA` and `offB` being how far each of their
   * pixels is off the usual picture (offUsual). A pixel is an item at a
   * level where one of the two is further off the usual picture than that
   * level, and it matches where the two are no further from each other than
   * it.
   */
  function countPair(A, a, offA, B, b, offB, w, h, acc, tmp) {
    const luma = w * h;
    const cw = Math.ceil(w / 4);
    const plane = cw * Math.ceil(h / 4);
    const ua = a + luma;
    const ub = b + luma;
    const va = ua + plane;
    const vb = ub + plane;
    let sumC = 0;
    for (let c = 0; c < plane; c++) {
      let d = A[ua + c] - B[ub + c];
      let e = A[va + c] - B[vb + c];
      sumC += d * d + e * e;
      if (d < 0) d = -d;
      if (e < 0) e = -e;
      tmp[c] = e > d ? e : d;
    }
    const items = acc.items;
    const match = acc.match;
    let top = acc.top;
    let sumY = 0;
    let i = 0;
    for (let y = 0; y < h; y++) {
      const row = (y >> 2) * cw;
      for (let x = 0; x < w; x++, i++) {
        let d = A[a + i] - B[b + i];
        sumY += d * d;
        if (d < 0) d = -d;
        const e = tmp[row + (x >> 2)];
        if (e > d) d = e;
        const p = offA[i];
        const q = offB[i];
        const m = q > p ? q : p;
        items[m] += 1;
        if (d < m) {
          match[d] += 1;
          match[m] -= 1;
        }
        if (d > top) top = d;
      }
    }
    acc.top = top;
    acc.pairs += 1;
    acc.far += Math.sqrt((2 * sumY / luma + sumC / (2 * plane)) / 3);
  }

  /**
   * The share of matching pixels for every offset, out of what `acc`
   * counted of `all` pixels: OFFSET_STEPS values written into `out` from
   * index `at` on, each 0 to SHARE_FULL.
   *
   * At each offset: of the pixels that are items there, the share that
   * match. SHARE_FULL only where every pixel of the picture matches, an
   * item or not, so 100% is still only said of all of them. Where fewer
   * than ITEM_FLOOR of the pixels are items the share is taken of that
   * many, so that in a picture with next to nothing moving one pixel does
   * not decide between all and nothing.
   */
  function sharesOut(acc, all, out, at) {
    const floor = Math.max(1, Math.ceil(all * ITEM_FLOOR));
    let level = 0;
    let usual = acc.items[0];
    let matched = acc.match[0];
    for (let p = 0; p < OFFSET_STEPS; p++) {
      const to = offsetLevel(p);
      while (level < to) {
        level += 1;
        usual += acc.items[level];
        matched += acc.match[level];
      }
      if (acc.top <= level) {
        out[at + p] = SHARE_FULL;
        continue;
      }
      const items = all - usual;
      const of = items > floor ? items : floor;
      out[at + p] = Math.min(SHARE_FULL - 1, Math.round(((of - (items - matched)) / of) * SHARE_FULL));
    }
  }

  // Room for one seam counted on its own (seamShares), kept between calls.
  let seamRoom = null;

  function roomFor(w, h) {
    if (seamRoom && seamRoom.w === w && seamRoom.h === h) return seamRoom;
    const luma = w * h;
    seamRoom = {
      w, h,
      acc: seamCount(),
      tmp: new Uint8Array(Math.ceil(w / 4) * Math.ceil(h / 4)),
      offA: new Uint8Array(luma),
      offB: new Uint8Array(luma),
      // With no usual picture every pixel is an item, at any offset short of all.
      all: new Uint8Array(luma).fill(255),
    };
    return seamRoom;
  }

  /**
   * The share of matching pixels across the seam of a loop from frame `s`
   * to frame `e`, for every offset: OFFSET_STEPS values written into `out`
   * from index `at` on, each 0 to SHARE_FULL. Over the same pairs seam()
   * takes, all of their pixels counted together. `bg` is the usual picture
   * (background); without one every pixel counts, which is the share of the
   * whole picture that matches. Returns whether there was a pair at all.
   */
  function seamShares(frames, s, e, out, at, bg = null) {
    const { data, w, h, count } = frames;
    const size = frameBytes(w, h);
    const room = roomFor(w, h);
    const acc = room.acc;
    seamCountClear(acc, 0);
    for (let k = -SEAM_REACH; k <= SEAM_REACH; k++) {
      const a = s + k;
      const b = e + 1 + k;
      if (a < 0 || b < 0 || a >= count || b >= count) continue;
      if (bg) {
        offUsual(data, a * size, bg, w, h, room.offA, room.tmp);
        offUsual(data, b * size, bg, w, h, room.offB, room.tmp);
      }
      countPair(data, a * size, bg ? room.offA : room.all, data, b * size, bg ? room.offB : room.all, w, h, acc, room.tmp);
    }
    if (!acc.pairs) {
      for (let p = 0; p < OFFSET_STEPS; p++) out[at + p] = 0;
      return false;
    }
    sharesOut(acc, acc.pairs * w * h, out, at);
    return true;
  }

  /**
   * What a search measures of `frames` for the frame `ref` set as the loop's
   * start (`mode` 'start') or its end ('end'), for the frames `from` up to
   * but not `to`: `dist[i]` and the shares in `within` for frame i as the
   * other end. Both arrays are made by measureRoom. `bg` is the usual
   * picture, see seamShares.
   *
   * One seam after the other, each counted on its own. A search goes through
   * measurer instead, which comes to the same figures and puts each frame
   * against the usual picture once only; this is what it is checked against.
   */
  function measure(frames, ref, mode, dist, within, from = 0, to = frames.count, bg = null) {
    const start = mode !== 'end';
    for (let i = Math.max(0, from); i < to && i < frames.count; i++) {
      if (start ? i <= ref : i >= ref) continue;
      const s = start ? ref : i;
      const e = start ? i : ref;
      dist[i] = seam(frames, s, e);
      seamShares(frames, s, e, within, i * OFFSET_STEPS, bg);
    }
  }

  // ---- a search's measuring, a frame at a time ----
  //
  // Every frame of the stretch is one side of up to 2 * SEAM_REACH + 1 pairs,
  // the other side of each being a frame at the set one. So the frames can be
  // gone through in any order, each once, with only the few at the set frame
  // kept: which is what lets a stretch too large to hold be compared while
  // ffmpeg reads it, and by several threads at once (V5.6.2, loopPool.js).

  /** Which frame the set frame's side of pair `k` is: frame ref + k where the start is set, and ref + 1 + k, the frames after the loop's last, where the end is. */
  function sideFrame(start, ref, k) {
    return start ? ref + k : ref + 1 + k;
  }

  /**
   * The set frame's side of each pair, for k from -SEAM_REACH to SEAM_REACH:
   * { data, at, off } or null where there is no such frame. `job`: { w, h,
   * count, mode, ref, bg, frame(i): frame i as { data, at }, or null }.
   * `off` is how far the frame's pixels are off the usual picture, and with
   * no usual picture that every pixel is an item.
   */
  function seamSides(job) {
    const { w, h, count, ref } = job;
    const bg = job.bg || null;
    const start = job.mode !== 'end';
    const luma = w * h;
    const tmp = new Uint8Array(Math.ceil(w / 4) * Math.ceil(h / 4));
    let all = null;
    const sides = [];
    for (let k = -SEAM_REACH; k <= SEAM_REACH; k++) {
      const i = sideFrame(start, ref, k);
      const f = i >= 0 && i < count ? job.frame(i) : null;
      if (!f) {
        sides.push(null);
        continue;
      }
      let off;
      if (bg) {
        off = new Uint8Array(luma);
        offUsual(f.data, f.at, bg, w, h, off, tmp);
      } else {
        if (!all) all = new Uint8Array(luma).fill(255);
        off = all;
      }
      sides.push({ data: f.data, at: f.at, off });
    }
    return sides;
  }

  /**
   * The frame whose seam pair `k` of stream frame `j` belongs to (the loop's
   * last frame where the start is set, its first where the end is), or -1
   * where there is no such seam.
   */
  function seamOf(start, ref, count, j, k) {
    const i = start ? j - 1 - k : j - k;
    if (i < 0 || i >= count || (start ? i <= ref : i >= ref)) return -1;
    return i;
  }

  /**
   * The pairs a frame of the stretch is in, counted one by one. `job`: { w,
   * h, count, mode, ref, bg, sides (seamSides) }. Returns pairs(j, data, at,
   * each): frame j, which is at `at` in `data`; `each(i, acc)` is called for
   * every pair it is in, with the frame whose seam the pair belongs to and
   * what was counted of that one pair (seamCount), which is only good for
   * the length of the call.
   */
  function pairing(job) {
    const { w, h, count, ref, sides } = job;
    const bg = job.bg || null;
    const start = job.mode !== 'end';
    const luma = w * h;
    const tmp = new Uint8Array(Math.ceil(w / 4) * Math.ceil(h / 4));
    const off = bg ? new Uint8Array(luma) : new Uint8Array(luma).fill(255);
    const acc = seamCount();
    return function pairs(j, data, at, each) {
      let made = false;
      for (let k = -SEAM_REACH; k <= SEAM_REACH; k++) {
        const i = seamOf(start, ref, count, j, k);
        const side = i < 0 ? null : sides[k + SEAM_REACH];
        if (!side) continue;
        if (!made) {
          if (bg) offUsual(data, at, bg, w, h, off, tmp);
          made = true;
        }
        seamCountClear(acc, i);
        countPair(side.data, side.at, side.off, data, at, off, w, h, acc, tmp);
        each(i, acc);
      }
    };
  }

  /**
   * The pairs put together into seams. `job`: { w, h, count, mode, ref, has:
   * for each k whether its side is there (seamSides, as booleans), dist,
   * within (measureRoom) }. Returns { add(i, acc): one pair of frame i's seam,
   * as pairing hands them out, in any order; finish(): after the last }. A
   * seam is written out when its last pair has come, so only the few that
   * are still open are kept.
   */
  function gather(job) {
    const { w, h, count, ref, has, dist, within } = job;
    const start = job.mode !== 'end';
    const luma = w * h;
    const open = new Map();
    const spare = [];
    // How many pairs frame i's seam has: for each k, the set frame's side and the stream's frame both there.
    const pairsOf = (i) => {
      let n = 0;
      for (let k = -SEAM_REACH; k <= SEAM_REACH; k++) {
        if (!has[k + SEAM_REACH]) continue;
        const j = start ? i + 1 + k : i + k;
        if (j >= 0 && j < count) n += 1;
      }
      return n;
    };
    const close = (slot) => {
      if (slot.pairs) {
        dist[slot.frame] = slot.far / slot.pairs;
        sharesOut(slot, slot.pairs * luma, within, slot.frame * OFFSET_STEPS);
      }
      open.delete(slot.frame);
      spare.push(slot);
    };
    function add(i, acc) {
      let slot = open.get(i);
      if (!slot) {
        slot = spare.pop() || seamCount();
        seamCountClear(slot, i);
        slot.need = pairsOf(i);
        open.set(i, slot);
      }
      slot.pairs += acc.pairs;
      slot.far += acc.far;
      if (acc.top > slot.top) slot.top = acc.top;
      const items = slot.items;
      const match = slot.match;
      for (let v = 0; v < 256; v++) {
        items[v] += acc.items[v];
        match[v] += acc.match[v];
      }
      if (slot.pairs >= slot.need) close(slot);
    }
    return { add, finish: () => [...open.values()].forEach(close) };
  }

  /**
   * A search's measuring in one: `job` as seamSides takes it, with dist and
   * within (measureRoom). Returns { push(j, data, at): frame j, which is at
   * `at` in `data`, to be called once for every frame; finish(): after the
   * last one }.
   */
  function measurer(job) {
    const sides = seamSides(job);
    const pairs = pairing({ ...job, sides });
    const seams = gather({ ...job, has: sides.map((side) => !!side) });
    return { push: (j, data, at) => pairs(j, data, at, seams.add), finish: seams.finish };
  }

  // What a search costs, measured on the machine this was written on (a
  // desktop with eight cores) and so only ever "about". Reading: the pixels
  // of the source ffmpeg decodes in a second, what a frame costs besides, and
  // the bytes of pictures it makes and hands over in a second. Comparing: the
  // nanoseconds one pixel of one pair of frames takes on one thread, how
  // much of a thread each further one is worth (measured: twelve threads on
  // eight cores do the work of 7.7), and what the threads take to start. The
  // usual picture: the nanoseconds a byte of the frames it is taken from
  // costs.
  const READ_PIXELS = 3.6e9;
  const READ_FRAME = 0.00016;
  const READ_BYTES = 1.2e9;
  const PAIR_NS = 3.5;
  const THREAD_WORTH = 0.6;
  const THREAD_START = 0.3;
  const USUAL_NS = 6;
  // A comparing this short, in seconds on one thread, is done on the spot:
  // threads take longer to start than it does to finish.
  const INLINE_SECONDS = 0.35;
  // Threads left to ffmpeg and to the app's windows, and the most ever used.
  const THREADS_SPARE = 2;
  const THREADS_MOST = 12;

  /** How many threads a comparing that would take `seconds` on one is given, of the `cores` the machine has: 0 for none of its own. */
  function threadsFor(seconds, cores) {
    if (!(seconds > INLINE_SECONDS)) return 0;
    const n = Math.min(THREADS_MOST, Math.floor(Number(cores) || 0) - THREADS_SPARE);
    return n >= 2 ? n : 0;
  }

  /**
   * About how long a search takes, in seconds: `frames` frames of a source
   * `srcW` by `srcH` pixels, compared at `w` by `h` on a machine of `cores`
   * cores. { learn, read, compare, threads, held }: `held` is whether the
   * stretch is kept (holds), `read` the reading of it, `learn` the reading
   * before that for the usual picture where it is not kept, `compare` the
   * comparing on `threads` threads. A first search is all three; one again
   * in the same stretch is the comparing alone where the stretch is held,
   * and the reading and the comparing where it is not.
   */
  function searchSeconds({ srcW, srcH, w, h, frames, cores }) {
    const source = srcW > 0 && srcH > 0 ? srcW * srcH : 1920 * 1080;
    const size = { w, h };
    const held = holds(size, frames);
    const decode = frames * (source / READ_PIXELS + READ_FRAME);
    const single = (frames * w * h * (2 * SEAM_REACH + 1) * PAIR_NS) / 1e9;
    const threads = threadsFor(single, cores);
    return {
      held,
      threads,
      learn: held ? 0 : decode + (sampleRoom(size) * frameBytes(w, h) * USUAL_NS) / 1e9,
      read: decode + (frames * frameBytes(w, h)) / READ_BYTES,
      compare: threads ? single / (1 + (threads - 1) * THREAD_WORTH) + THREAD_START : single,
    };
  }

  /** The two arrays measure fills, for `count` frames: nothing measured yet. */
  function measureRoom(count) {
    return { dist: new Float32Array(count).fill(NaN), within: new Uint16Array(count * OFFSET_STEPS) };
  }

  /**
   * The percentage the window shows for frame `i` of what a search found, at
   * an offset of `offset` percent: the share of pixels that match, 0 to 100.
   * Not rounded.
   */
  function scoreAt(found, i, offset) {
    if (!found || !found.within) return 0;
    const p = clamp(Math.round(Number(offset) || 0), 0, OFFSET_STEPS - 1);
    return (found.within[i * OFFSET_STEPS + p] * 100) / SHARE_FULL;
  }

  /**
   * The frame of `times` (ascending seconds) shown at second `t`: the last
   * one that starts at or before it, the first frame for anything earlier.
   */
  function frameAt(times, t) {
    let lo = 0;
    let hi = times.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (times[mid] <= t + 1e-7) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** How long frame `i` is shown: to the next frame, and for the last one what the one before it took. */
  function frameSpan(times, i) {
    const n = times.length;
    if (n < 2) return 0;
    if (i + 1 < n) return times[i + 1] - times[i];
    return times[n - 1] - times[n - 2];
  }

  /** How long a loop from frame `s` to frame `e` runs, the last frame's own time included. */
  function loopSeconds(times, s, e) {
    return times[e] - times[s] + frameSpan(times, e);
  }

  /**
   * A percentage as the window shows it, in hundredths of a percent: 8371
   * for "83.71%". 10000 only for every pixel matching, so a requirement of
   * 100% is not met by a frame that is a pixel short and rounds up to it.
   */
  function scoreShown(score) {
    return score >= 100 ? 10000 : Math.min(9999, Math.round(score * 100));
  }

  /**
   * The loops to suggest. `found` is what a search measured: { mode: 'start'
   * or 'end', ref: the frame the user set, times, dist: one difference for
   * each frame as the loop's other end (NaN where there is none), within:
   * its shares of matching pixels }.
   *
   * `opts`: `max` how many to suggest (SUGGEST_MOST when it is not given,
   * and never more), `need` the lowest percentage of matching pixels one may
   * have, `offset` how far off a pixel may be and still match, in percent
   * (OFFSET_DEFAULT when not given), `least` the shortest a loop may be in
   * source seconds, and `from` and `to` the source seconds the other end may
   * lie between.
   *
   * Never two out of the same dip: a frame is offered only when no frame
   * within DIP_SECONDS of it closes the loop better. Better is a higher
   * percentage as the window shows it, to the hundredth, and of those that
   * show the same the one whose pictures are closer; where that is the same
   * too, the shorter loop comes first. Each is { s, e, frame: the found end,
   * score, seconds }.
   */
  function suggest(found, opts) {
    if (!found || !found.times || !found.dist || !found.within) return [];
    const { times, dist, ref } = found;
    const start = found.mode !== 'end';
    const max = clamp(Math.round(Number(opts.max) || SUGGEST_MOST), 1, SUGGEST_MOST);
    // Asked of the percentage as it is shown: what reads 50.00% meets 50%.
    const need = Math.round((Number(opts.need) || 0) * 100);
    const offset = typeof opts.offset === 'number' && Number.isFinite(opts.offset) ? opts.offset : OFFSET_DEFAULT;
    const least = Math.max(0, Number(opts.least) || 0);
    const from = Number.isFinite(opts.from) ? opts.from : -Infinity;
    const to = Number.isFinite(opts.to) ? opts.to : Infinity;
    const open = [];
    for (let i = 0; i < times.length; i++) {
      if (!Number.isFinite(dist[i])) continue;
      if (times[i] < from - 1e-7 || times[i] > to + 1e-7) continue;
      const s = start ? ref : i;
      const e = start ? i : ref;
      if (e <= s) continue;
      const seconds = loopSeconds(times, s, e);
      if (seconds < least - 1e-7) continue;
      const score = scoreAt(found, i, offset);
      open.push({ s, e, frame: i, seconds, d: dist[i], score, shown: scoreShown(score) });
    }
    const better = (a, b) => a.shown > b.shown || (a.shown === b.shown && a.d < b.d);
    // The top of each rise: nothing before it within reach is as good, and
    // nothing after it within reach is better.
    const dips = [];
    for (let k = 0; k < open.length; k++) {
      const one = open[k];
      const at = times[one.frame];
      let best = true;
      for (let j = k - 1; best && j >= 0 && at - times[open[j].frame] < DIP_SECONDS; j--) {
        if (!better(one, open[j])) best = false;
      }
      for (let j = k + 1; best && j < open.length && times[open[j].frame] - at < DIP_SECONDS; j++) {
        if (better(open[j], one)) best = false;
      }
      if (!best) continue;
      if (one.shown < need) continue;
      dips.push(one);
    }
    dips.sort((a, b) => (b.shown - a.shown) || (a.d - b.d) || (a.seconds - b.seconds));
    return dips.slice(0, max).map((one) => ({ s: one.s, e: one.e, frame: one.frame, score: one.score, seconds: one.seconds }));
  }

  /**
   * The argv that plays `job.file` from source second `job.from` for
   * `job.seconds` into small pictures on stdout, one after the other, with
   * each frame's own time on stderr. `job.crop` is { x, y, width, height } in
   * source pixels or null, `job.w` and `job.h` the small picture's size.
   *
   * -ss before -i, as the export opens the same file, so the first picture
   * here is the first frame the export would show from that second on.
   * Every frame once and none made up: the times say where each one stands.
   *
   * V5.6.2. `job.every` seconds: only a frame every so often is written, for
   * the usual picture of a stretch that is not held, while every frame's
   * time is still said. `job.times` false: no times, the pictures only.
   * `job.most`: no more frames than that.
   */
  function scanArgs(job) {
    const chain = [];
    if (job.crop) {
      chain.push('crop=' + [job.crop.width, job.crop.height, job.crop.x, job.crop.y].join(':'));
    }
    const scale = 'scale=' + job.w + ':' + job.h + ':flags=area';
    if (job.every > 0) {
      // Every frame's time, and of the frames only one every so often: the
      // first, and then each that is at least `every` seconds on from the
      // one before it.
      chain.push('showinfo=checksum=0', "select='isnan(prev_selected_t)+gte(t-prev_selected_t," + Number(job.every).toFixed(6) + ")'", scale);
    } else {
      chain.push(scale);
      if (job.times !== false) chain.push('showinfo=checksum=0');
    }
    return [
      '-hide_banner', '-loglevel', 'info', '-nostdin',
      '-ss', Number(job.from).toFixed(6), '-t', Number(job.seconds).toFixed(6), '-i', job.file,
      '-map', '0:v:0', '-an', '-sn', '-dn',
      '-vf', chain.join(','),
      ...(job.most > 0 ? ['-frames:v', String(Math.round(job.most))] : []),
      '-fps_mode', 'passthrough', '-pix_fmt', 'yuv410p', '-f', 'rawvideo', 'pipe:1',
    ];
  }

  /** A frame's time off one line of showinfo's, in seconds from where the scan began, or null for any other line. */
  function showinfoTime(line) {
    const m = /Parsed_showinfo[^\]]*\]\s+n:\s*\d+\s.*?pts_time:\s*(-?[\d.]+)/.exec(String(line || ''));
    if (!m) return null;
    const t = Number(m[1]);
    return Number.isFinite(t) ? t : null;
  }

  return {
    LEVELS, LEVEL_DEFAULT, LEVEL_MOST, LEVEL_OWN, THUMB_PIXELS, HOLD_BYTES, SAMPLE_MOST, SAMPLE_LEAST, ITEM_FLOOR,
    INLINE_SECONDS, THREADS_MOST,
    SEAM_REACH, DIP_SECONDS, SUGGEST_MOST, OFFSET_STEPS, OFFSET_DEFAULT, SHARE_FULL,
    thumbSize, tintAt, levelsFor, levelAmong, holds, sampleRoom, threadsFor, frameBytes,
    distance, seam, offsetLevel, pixelOffsets, sampleFrames, background, seamShares,
    measure, seamSides, pairing, gather, measurer, measureRoom, searchSeconds, scoreAt, scoreShown,
    frameAt, frameSpan, loopSeconds, suggest, scanArgs, showinfoTime,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = loopFinder;
