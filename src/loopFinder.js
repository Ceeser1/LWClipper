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
// Pure, no Electron and no DOM: the main process measures with it and the
// window picks the suggestions with it, so both load this one file.

const loopFinder = (() => {
  // The small picture: about this many pixels, in the shape of the crop.
  const THUMB_PIXELS = 64 * 36;
  // Past this many frames the pictures are made a quarter the size, which
  // keeps an hour of video under a few hundred megabytes while it is held.
  const THUMB_MANY = 150000;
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

  /**
   * The small picture's size for a crop of `cropW` by `cropH` source pixels
   * and about `frames` frames to hold. Both sides a multiple of four, which
   * is what the colour planes of yuv410p are a quarter of.
   */
  function thumbSize(cropW, cropH, frames = 0) {
    const ratio = cropW > 0 && cropH > 0 ? cropW / cropH : 16 / 9;
    const pixels = frames > THUMB_MANY ? THUMB_PIXELS / 4 : THUMB_PIXELS;
    const four = (n) => Math.max(8, Math.round(n / 4) * 4);
    const w = four(Math.sqrt(pixels * clamp(ratio, 0.1, 10)));
    const h = four(pixels / w);
    return { w, h };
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

  const seamBins = new Uint32Array(256);

  /**
   * The share of pixels that match across the seam of a loop from frame `s`
   * to frame `e`, for every offset: OFFSET_STEPS values written into `out`
   * from index `at` on, each 0 to SHARE_FULL. Over the same pairs seam()
   * takes, all of their pixels counted together. Returns whether there was a
   * pair at all.
   */
  function seamShares(frames, s, e, out, at) {
    const n = frames.count;
    seamBins.fill(0);
    let pairs = 0;
    for (let k = -SEAM_REACH; k <= SEAM_REACH; k++) {
      const a = s + k;
      const b = e + 1 + k;
      if (a < 0 || b < 0 || a >= n || b >= n) continue;
      pixelOffsets(frames, a, b, seamBins);
      pairs += 1;
    }
    if (!pairs) {
      for (let p = 0; p < OFFSET_STEPS; p++) out[at + p] = 0;
      return false;
    }
    const all = pairs * frames.w * frames.h;
    let level = 0;
    let within = seamBins[0];
    for (let p = 0; p < OFFSET_STEPS; p++) {
      const to = offsetLevel(p);
      while (level < to) {
        level += 1;
        within += seamBins[level];
      }
      out[at + p] = within >= all ? SHARE_FULL : Math.min(SHARE_FULL - 1, Math.round((within / all) * SHARE_FULL));
    }
    return true;
  }

  /**
   * What a search measures of `frames` for the frame `ref` set as the loop's
   * start (`mode` 'start') or its end ('end'), for the frames `from` up to
   * but not `to`: `dist[i]` and the shares in `within` for frame i as the
   * other end. Both arrays are made by measureRoom.
   */
  function measure(frames, ref, mode, dist, within, from = 0, to = frames.count) {
    const start = mode !== 'end';
    for (let i = Math.max(0, from); i < to && i < frames.count; i++) {
      if (start ? i <= ref : i >= ref) continue;
      const s = start ? ref : i;
      const e = start ? i : ref;
      dist[i] = seam(frames, s, e);
      seamShares(frames, s, e, within, i * OFFSET_STEPS);
    }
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
   */
  function scanArgs(job) {
    const chain = [];
    if (job.crop) {
      chain.push('crop=' + [job.crop.width, job.crop.height, job.crop.x, job.crop.y].join(':'));
    }
    chain.push('scale=' + job.w + ':' + job.h + ':flags=area', 'showinfo=checksum=0');
    return [
      '-hide_banner', '-loglevel', 'info', '-nostdin',
      '-ss', Number(job.from).toFixed(6), '-t', Number(job.seconds).toFixed(6), '-i', job.file,
      '-map', '0:v:0', '-an', '-sn', '-dn',
      '-vf', chain.join(','),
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
    THUMB_PIXELS, THUMB_MANY, SEAM_REACH, DIP_SECONDS, SUGGEST_MOST,
    OFFSET_STEPS, OFFSET_DEFAULT, SHARE_FULL,
    thumbSize, frameBytes, distance, seam, offsetLevel, pixelOffsets, seamShares,
    measure, measureRoom, scoreAt, scoreShown,
    frameAt, frameSpan, loopSeconds, suggest, scanArgs, showinfoTime,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = loopFinder;
