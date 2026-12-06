'use strict';

// The encoder graph for advanced mode: N video layers and M audio layers on one
// timeline, composited into one file. trimmer.js does the same job for simple
// mode's single source and stays untouched.
//
// Everything about where a picture lands comes from geometry.js and everything
// about when it appears comes from timeline.js, so this module decides nothing
// about the composition. It only says it in ffmpeg.
//
// Two behaviours here were measured against real ffmpeg rather than reasoned
// about, because a wrong filter graph does not throw, it produces a wrong video:
//
//   overlay repeats its last frame forever once its input ends. A layer running
//   3s to 6s on a 10s timeline was still painted at 8s. Both enable= and
//   eof_action=pass stop that on their own; both are used, because enable is
//   the honest statement of when the layer exists and eof_action covers an
//   input that turns out shorter than the layer claims.
//
//   A layer that has not started yet needs no such guard. overlay passes the
//   frame below straight through while it waits, in every variant tried.

const fs = require('fs');
const path = require('path');
const tempFiles = require('./tempFiles');
const {
  videoTrackArgs, videoAudioTrackArgs, audioFileArgs, discardPartial, MIN_SPAN,
} = require('./trimmer');
const geometry = require('./geometry');
const timeline = require('./timeline');
const vfxOps = require('./vfxOps');
const colorSpace = require('./colorSpace');
const gravity = require('./gravity');
const toolPaths = require('./toolPaths');
const exportWindow = require('./exportWindow');
const progress = require('./progress');
const { runProcess, ProcessCancelledError } = require('./processRunner');

// Matches timeline.js. A layer covers its start but not its end, so the moment
// one clip ends is the moment the next begins and nothing is drawn twice.
// between() is inclusive at both ends and would overlap by a frame.
function enableExpr(start, end) {
  return "enable='gte(t," + fixed(start) + ")*lt(t," + fixed(end) + ")'";
}

// ffmpeg parses its own expressions, so a number must never reach it in
// exponential notation, which is what String(0.0000005) produces.
function fixed(v) {
  return (Math.round(Number(v) * 1e6) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
}

function msFixed(v) {
  return String(Math.max(0, Math.round(Number(v) * 1000)));
}

function chain(parts) {
  return parts.filter(Boolean).join(',');
}

/**
 * V5.4. A layer's picture as the graph first takes it: its input, and for a
 * video that names no colour matrix the one the preview reads it in, said
 * before anything converts it (see colorSpace.js).
 */
function pictureOf(input, source) {
  const said = colorSpace.headFilters(source, vfxOps.filterPath);
  return '[' + input + ':v]' + (said.length ? said.join(',') + ',' : '');
}

// ---- V3.8.1. A fade that is not a straight line ----
//
// ffmpeg's fade filter only draws straight lines, and afade only has the curves
// it has been given, none of which is the quad in-out. So a layer with a curved
// fade is faded by the same sum the window does, written as an expression:
//
//   a sound   aeval, which multiplies every sample by the gain at its own time
//   a picture a 16x16 grey square whose brightness is the gain at each frame's
//             time (geq on 256 pixels costs nothing), scaled to the picture,
//             multiplied into its alpha by blend, and put back with alphamerge
//
// A layer whose fades are all straight keeps the fade and afade filters it has
// always had, so a project without curves exports exactly as before.

/** ffmpeg parses a comma in an expression as the end of the filter. */
function escapeExpr(expr) {
  return expr.replace(/,/g, '\\,');
}

// V4.10. Every fade in here is read through alphaFadesOf: an end that has a
// transition is not faded at all, the transition being what happens there.

/** Whether a layer has a fade that is not linear, and so needs the expression. */
function hasCurvedFade(l) {
  const fades = timeline.alphaFadesOf(l);
  const curves = timeline.fadeCurvesOf(l);
  return (fades.in > 0 && curves.in !== 'linear') || (fades.out > 0 && curves.out !== 'linear');
}

/**
 * Both of a layer's fades as one gain between 0 and 1, an expression of `time`,
 * the seconds into the layer. The window's fadeAlphaAt, in ffmpeg's words.
 */
function fadeGainExpr(l, time) {
  const fades = timeline.alphaFadesOf(l);
  const curves = timeline.fadeCurvesOf(l);
  const parts = [];
  if (fades.in > 0) {
    parts.push(timeline.fadeCurveExpr(curves.in, 'clip(' + time + '/' + fixed(fades.in) + ',0,1)'));
  }
  if (fades.out > 0) {
    parts.push('(1-' + timeline.fadeCurveExpr(curves.out,
      'clip((' + time + '-' + fixed(l.duration - fades.out) + ')/' + fixed(fades.out) + ',0,1)') + ')');
  }
  return parts.join('*') || '1';
}

/**
 * Fades a picture's alpha by a curve. `input` is the picture's label with its
 * brackets, `tail` the filters that follow the fade on the same chain, and the
 * result is left in `label`. The ramp is laid on the layer's own timeline
 * position, like the picture, so the two meet frame for frame.
 */
function curvedFade(graph, l, n, input, fps, tail, label) {
  const k = String(n);
  graph.push(input + 'split[fs' + k + '][fb' + k + ']');
  graph.push('[fb' + k + ']alphaextract[fx' + k + ']');
  graph.push('color=c=white:s=16x16:r=' + fps + ':d=' + fixed(l.duration)
    + ",format=gray,geq=lum='255*(" + escapeExpr(fadeGainExpr(l, 'T'))
    + ")',setpts=PTS-STARTPTS+" + fixed(l.start) + '/TB[fr' + k + ']');
  graph.push('[fr' + k + '][fx' + k + ']scale2ref[fq' + k + '][fy' + k + ']');
  graph.push('[fy' + k + '][fq' + k + ']blend=all_mode=multiply:shortest=1[fm' + k + ']');
  graph.push('[fs' + k + '][fm' + k + ']' + chain(['alphamerge', ...tail]) + '[' + label + ']');
}

// ---- V3.3. A picture that moves between keyframes ----
//
// crop cannot do it: its width and height are worked out once, when the graph
// is built, and so is drawbox's box. Measured on 2026-11-03 with the bundled
// ffmpeg, and so was the obvious second try, sendcmd with one command per frame,
// which raced: overlay looks a frame ahead and took the next frame's place,
// scale held some values for two frames. What does work is the expressions
// scale and overlay evaluate on every frame, against that frame's own t:
//
//   1. the source cut once to the rect every keyframe's crop lies inside, a
//      fixed crop like any other, so a deep zoom does not scale the whole frame
//   2. scaled per frame so the moment's crop comes out the moment's size
//   3. laid on a clear canvas per frame so that crop lands where it goes
//   4. everything outside the moment's destination masked off, by a white
//      square scaled and laid the same way on black, through alphamerge
//
// Against the fixed crop, scale and overlay at the same numbers that gave SSIM
// 0.98 to 0.99 between keyframes and an identical first frame. The canvases are
// only as big as the frame the picture ever covers and only as long as the
// clip, so a small moving inset costs a small amount.

/**
 * A drawn frame sequence held still before its first frame and after its last,
 * for as long as the clip runs on either side of the move. Null when it covers
 * the whole clip.
 */
//
// V4.10. `gaps` are stretches in the middle the sequence does not cover
// either, each `{ after, frames }`: once `after` of its frames have gone by,
// the last of them is held for `frames` more. A clip with a transition at
// each end is drawn for the two transitions and held between them. The
// frames' own times are moved on past each gap, and fps fills what that
// leaves with the frame before it. `fps` is the project's rate.
function holdFrames(frames, fps) {
  const lead = Math.max(0, Number(frames.lead) || 0);
  const tail = Math.max(0, Number(frames.tail) || 0);
  const gaps = (Array.isArray(frames.gaps) ? frames.gaps : [])
    .filter((g) => g && Number(g.after) > 0 && Number(g.frames) > 0);
  const parts = [];
  if (gaps.length && fps) {
    const skipped = gaps.map((g) => Math.round(g.frames) + '*gte(N\\,' + Math.round(g.after) + ')').join('+');
    parts.push("setpts='(N+" + skipped + ')/(' + fps + "*TB)'", 'fps=' + fps);
  }
  if (lead || tail) {
    parts.push('tpad=' + [
      lead ? 'start_mode=clone:start_duration=' + fixed(lead) : null,
      tail ? 'stop_mode=clone:stop_duration=' + fixed(tail) : null,
    ].filter(Boolean).join(':'));
  }
  return parts.length ? parts.join(',') : null;
}

// How many moments are still written one `if` inside the other.
const PIECEWISE_CHAIN = 60;

/** V5.5.2. timeline.js keyEase as an expression of the share `u` (itself an expression). */
function easeExpr(kind, u) {
  if (kind === 'out') return '(' + u + '*' + u + ')';
  if (kind === 'in') return '(' + u + '*(2-' + u + '))';
  if (kind === 'both') return '(' + u + '*' + u + '*(3-2*' + u + '))';
  return u;
}

/** An ffmpeg expression of t: the values at the times, blended between them. */
//
// V5.5.2. `keys`, when given, are the moments themselves, each of which may
// ease in or out (timeline.js keyEase): a stretch whose ends ease is bent by
// the very curve the preview bends it by, said in the expression itself.
function piecewise(times, values, keys = null) {
  const num = (v) => fixed(v);
  // V4.10. One number the whole way is that number: a slide to the right
  // never changes its height, and a transition's dozen moments would
  // otherwise say it a dozen times in every expression that uses it.
  if (values.every((v) => v === values[0])) return '(' + num(values[0]) + ')';
  const seg = (i) => {
    const a = values[i];
    const b = values[i + 1];
    if (a === b) return num(a);
    const span = times[i + 1] - times[i];
    const u = 'clip((t-' + num(times[i]) + ')/' + num(span) + '\\,0\\,1)';
    return '(' + num(a) + '+' + num(b - a) + '*' + easeExpr(keys ? timeline.easeKind(keys[i], keys[i + 1]) : null, u) + ')';
  };
  // Gravity (5.3.0). A fall is a moment for every bend of its path, hundreds
  // of them, and the one `if` inside the other below is refused by the
  // encoder somewhere between 90 and 120 deep (measured, 2026-11-19). A long
  // list is asked by halves instead, which is never deeper than a dozen and
  // picks the very same piece for every t: 3601 moments rendered as fast as
  // two. A short list keeps the form it always had, to the letter.
  if (values.length > PIECEWISE_CHAIN) {
    const half = (lo, hi) => {
      if (hi - lo <= 1) return seg(lo);
      const mid = (lo + hi) >> 1;
      return 'if(lt(t\\,' + num(times[mid]) + ')\\,' + half(lo, mid) + '\\,' + half(mid, hi) + ')';
    };
    return '(' + half(0, values.length - 1) + ')';
  }
  let expr = seg(values.length - 2);
  for (let i = values.length - 3; i >= 0; i -= 1) {
    expr = 'if(lt(t\\,' + num(times[i + 1]) + ')\\,' + seg(i) + '\\,' + expr + ')';
  }
  return '(' + expr + ')';
}

// ---- V3.6. Masks ----
//
// A mask arrives as the window drew it, white where the picture shows and
// black where it does not, the size of the picture or of the largest the
// picture gets: one PNG, or the frames of the stretch where the mask itself
// changes, held at either end like a moving generated layer's. It is the
// picture's own shape, so it is scaled to the picture as it is placed, on
// every frame where the picture moves, and becomes the picture's alpha
// before the turn, the fades and the ceiling, which all act on that alpha.

// ---- V4.12. A still decoded once ----
//
// A still used to come in as `-loop 1 -framerate F -t D -i file`, which has
// the demuxer hand the same file over for every frame of the clip, and the
// decoder open and decode it every time: a text, which is a PNG the size of
// the project, cost a PNG decode and a conversion out of RGBA for each frame
// it was on screen. Measured with the bundled ffmpeg on 60 seconds of 1080p:
// 5.9 s for the video alone, 10.1 s with one text over it.
//
// Now the file is read once (`-framerate F -i file`, one frame) and that one
// frame is held for as long as the clip is by the loop filter, which keeps
// the decoded picture and hands it on again. Everything that is the same on
// every frame (the cut, the size, the pixel format) is done before the hold,
// so it is done once as well. The same 60 seconds: 6.4 s, and the file frame
// for frame the one the old graph wrote (PSNR infinite over 1440 frames).
//
// The three stills an export has all take it: a picture layer (an image, or
// a text, shape or bar as the window drew it), a mask's PNG, and the PNG of
// where an Obscure or Pixelate acts. A sequence of drawn frames is not a
// still and comes in as it did.

/** The input flags of a still: read once, its one frame at the project's rate. */
function stillInput(src, fps) {
  return ['-framerate', String(fps), '-i', src];
}

/** One decoded frame handed on again and again for `duration` seconds. */
function holdStill(duration) {
  return 'loop=loop=-1:size=1:start=0,trim=duration=' + fixed(duration);
}

/** Whether a layer's own input is one still picture (not a sequence of drawn frames). */
function oneStill(l) {
  return timeline.isStill(l) && !l.frames;
}

/**
 * The mask's input, on the timeline's clock and in grey. `scale`, when given,
 * is the filter that brings it to the picture's size where that size is the
 * same the whole clip long.
 *
 * V4.12. A mask that is one PNG is made grey and sized once and then held;
 * the frames of a mask that changes are converted one by one as before.
 */
//
// V4.13. `k`, when given, is how many frames of the clip are left out at its
// start (see "A selection without what is before it"): a mask that is one PNG
// is held from there, as its picture is.
function maskSource(l, input, fps, scale = null, k = 0) {
  const shift = 'setpts=PTS-STARTPTS+' + (k ? k + '+' : '') + fixed(l.start) + '/TB';
  if (!l.maskFile.frames) {
    return '[' + input + ':v]' + chain(['format=gray', scale, holdStill(l.duration - k / fps), 'fps=' + fps, shift]);
  }
  return '[' + input + ':v]' + chain([
    holdFrames(l.maskFile.frames, fps),
    'fps=' + fps,
    shift,
    'format=gray',
    scale,
  ]);
}

/**
 * Whether the picture has an alpha of its own that the mask must keep: a
 * PNG's, which alphamerge would otherwise replace. A video has none, and its
 * picture is opaque wherever the mask does not cut it.
 */
// V5.2. And a picture one of whose VFX leaves parts of it see-through, a
// Corner Pin: from its VFX on it has an alpha like a PNG's, and everything
// after them treats it as one.
function ownAlpha(l) {
  return (l.kind === 'image' && timeline.seeThrough(l)) || vfxGiveAlpha(l);
}

/** Whether one of the VFX a layer is handed over with gives its picture an alpha. */
function vfxGiveAlpha(l) {
  return l.type === 'video' && Array.isArray(l.vfxFiles)
    && l.vfxFiles.some((f) => !!f && !!VFX_FILTERS[f.kind] && !!VFX_FILTERS[f.kind].gives);
}

// ---- V5.0. VFX (V4.7 and V4.8: Obscure and Pixelate) ----
//
// Every VFX is done to the layer's picture as the file has it, before it is
// cropped, scaled, placed or turned, so nothing after this point has to know
// about them, the moving layers included, and one after the other in the
// track's order, each on what the one before it left. The window hands over,
// for each, the part of the source it touches and a PNG of where it acts in
// that part (export.js exportVfx). That part is cut out, filtered, given the
// PNG as its alpha and laid back where it came from.
//
// A picture with an alpha of its own, a PNG, cannot be done that way: the
// filtered part laid over the picture would add its see-through to the
// picture's, and come out more solid than either (measured: 90 over 90 gave
// 148). There the whole picture is filtered and the two are blended by the
// PNG, maskedmerge, alpha and all, at 4:4:4 where one grey plane can stand
// for all four. A PNG is a still, so the whole frame costs nothing to speak of.
//
// Measured with the bundled ffmpeg on 2026-11-12: gblur on 4:2:0 blurs the
// colour twice as far as the brightness, since it takes one sigma for planes
// of two sizes, so the blur is made at 4:4:4; and at its default one step it
// is not a Gaussian, the ramp of an edge coming out a fifth narrower than
// the sigma says. Six steps is within three percent, which is what the
// preview's blur is. pixelize takes an odd block one smaller on 4:2:0, so
// the block always arrives even (timeline.js pixelateBlock).
//
// V5.0. A setting that changes by keyframes, the user's "the amount of
// pixelation should be able to change animated between start- and
// end-keyframe". Neither filter takes its figure as an expression, and
// sendcmd, which could tell it one frame by frame, raced and held a value
// for two frames when the keyframes were built (see "Constraints" in the
// notes). What every filter here does take is `enable`, worked out on each
// frame's own time. So the window hands over the figure in `steps`: each a
// figure and the stretches of frames it holds for, and each becomes a filter
// of its own that is on for exactly those frames, one behind the other, a
// frame passing through the others untouched. Strength is a whole number, so
// a ramp is at most a hundred of them. Where a VFX is off no filter is on,
// and `on` says so for the overlay too, which then hands the picture on
// without a copy: fifty VFX at fifty different times cost one at a time.
//
// Pixelate's blocks are counted from the picture's corner. One block size
// can have its part cut on its own grid; several cannot share a cut, so a
// Pixelate whose block changes (`whole`) is made of the whole picture and
// its part cut out afterwards.

// V5.0. More than two VFX on a track go into filter graphs of their own, a
// few to a graph, each graph handing its picture to the next by a label
// (ffmpeg 7.1 and later run several graphs, each on its own thread with a
// queue between them). Not for tidiness: every VFX is a split whose two
// halves meet again in an overlay, and ffmpeg's cost for such steps one
// behind the other in ONE graph doubles with each. Measured with the bundled
// ffmpeg on six seconds of 1080p, the steps alone and nothing else: 8 in a
// row 1.0 s, 14 in 2.9 s, 16 in 9 s, 18 in 33 s, and the fifty the user asked
// for ("if you have 50 same vfx in a track ... it should still export") did
// not write a frame in ten minutes. No filter put between the steps and no
// option of the overlay changed that; it is the one graph's scheduling. In
// graphs of four chained by their labels the same steps cost what they add up
// to: 18 in 3 s, 50 in 6.5 s, and the file is the same file.
//
// Up to VFX_INLINE_MAX they stay in the layer's own graph, which is the graph
// V4.7 and V4.8 wrote and proved.
const VFX_INLINE_MAX = 2;
const VFX_PER_GRAPH = 4;

/** The frames `ranges` as an `enable` on each frame's time, or nothing for always. */
function framesOn(ranges, fps) {
  if (!Array.isArray(ranges)) return '';
  const live = ranges.filter((r) => Array.isArray(r) && r[1] >= r[0]);
  // Never on: a moment before the first frame.
  if (!live.length) return ":enable='lt(t,-1)'";
  // Half a frame either side, so no frame's time lands on an edge.
  const one = (r) => 'between(t,' + fixed((r[0] - 0.5) / fps) + ',' + fixed((r[1] + 0.5) / fps) + ')';
  return ":enable='" + live.map(one).join('+') + "'";
}

// What each kind's filter is for one figure. A new kind is a new row.
//
// V5.1. Every later kind but Tilt-Shift is written from its ops (vfxOps.js):
// `ops: true`, and `format` what its filters work on. The colours are done
// on red, green and blue, as the preview does them; grain, lines and the
// one-way blur on the picture's own brightness and colour planes. `straight`
// is for a picture with an alpha of its own: a colour is changed as it is,
// not weighed by how much of it shows.
const RGB_OPS = { format: 'gbrp', ops: true, straight: true };
const YUV_OPS = { format: 'yuv444p', ops: true, straight: false };
// The kinds worked out pixel by pixel (a warp): on the picture as it comes,
// 4:2:0, where the two colour planes are a quarter of the size and the whole
// costs half of what it does at 4:4:4 (measured: a wave on 1080p 71 ms a
// frame at 4:4:4, 37 at 4:2:0).
const OWN_OPS = { format: 'yuv420p', ops: true, straight: false };
const VFX_FILTERS = {
  obscure: {
    // The blur is made at 4:4:4, see above.
    format: 'yuv444p',
    filter: (step) => 'gblur=sigma=' + fixed(Math.min(1024, Math.max(0.1, Number(step.sigma) || 0.1))) + ':steps=6',
  },
  pixelate: {
    format: null,
    filter: (step) => {
      const block = Math.max(2, Math.round(Number(step.block) || 2));
      return 'pixelize=w=' + block + ':h=' + block;
    },
  },
  dirblur: { ...YUV_OPS },
  tiltshift: {
    format: 'yuv444p',
    filter: (step) => 'gblur=sigma=' + fixed(Math.min(1024, Math.max(0.1, Number(step.sigma) || 0.1))) + ':steps=6',
  },
  brightness: { ...RGB_OPS },
  exposure: { ...RGB_OPS },
  levels: { ...RGB_OPS },
  huesat: { ...RGB_OPS },
  temperature: { ...RGB_OPS },
  rgb: { ...RGB_OPS },
  mono: { ...RGB_OPS },
  sepia: { ...RGB_OPS },
  colorize: { ...RGB_OPS },
  duotone: { ...RGB_OPS },
  colorpass: { ...RGB_OPS },
  look: { ...RGB_OPS },
  invert: { ...RGB_OPS },
  glow: { ...RGB_OPS },
  sharpen: { ...RGB_OPS },
  vignette: { ...RGB_OPS },
  grain: { ...YUV_OPS },
  scanlines: { ...YUV_OPS },
  rgbsplit: { ...RGB_OPS },
  posterize: { ...RGB_OPS },
  threshold: { ...RGB_OPS },
  solarize: { ...RGB_OPS },
  edges: { ...RGB_OPS },
  emboss: { ...RGB_OPS },
  nightvision: { ...RGB_OPS },
  thermal: { ...RGB_OPS },
  lens: { ...RGB_OPS },
  flip: { ...RGB_OPS },
  shadows: { ...RGB_OPS },
  splittone: { ...RGB_OPS },
  channels: { ...RGB_OPS },
  clarity: { ...RGB_OPS },
  dream: { ...RGB_OPS },
  oldfilm: { ...RGB_OPS },
  vhs: { ...RGB_OPS },
  crt: { ...RGB_OPS },
  bars: { ...YUV_OPS },
  offset: { ...RGB_OPS },
  comic: { ...RGB_OPS },
  border: { ...RGB_OPS },
  rotate: { ...RGB_OPS },
  zoom: { ...OWN_OPS },
  wave: { ...OWN_OPS },
  ripple: { ...OWN_OPS },
  swirl: { ...OWN_OPS },
  shake: { ...OWN_OPS },
  glitch: { ...OWN_OPS },
  haze: { ...OWN_OPS },
  tile: { ...YUV_OPS },
  kaleido: { ...OWN_OPS },
  perspective: { ...OWN_OPS },
  bulge: { ...OWN_OPS },
  lut: { ...RGB_OPS },
  // V5.2. `gives`: it leaves parts of the picture see-through that were not,
  // so the picture is carried with an alpha (ownAlpha). Its filter writes
  // the alpha itself, on the colours as they are.
  cornerpin: { ...OWN_OPS, straight: true, gives: true },
  polar: { ...OWN_OPS },
  vibrance: { ...RGB_OPS },
  halftone: { ...YUV_OPS },
  curves: { ...RGB_OPS },
  // V5.4. A key leaves the picture see-through where its colour was (`gives`).
  chromakey: { ...RGB_OPS, gives: true },
  lumakey: { ...RGB_OPS, gives: true },
  strobe: { ...RGB_OPS },
  // V5.5.1. On the planes the picture comes in, where it costs least.
  echo: { ...OWN_OPS },
  // Gravity (5.3.0). It has no filter: it is where the picture is laid
  // (gravity.js keysOf), and is never handed over as a VFX's file.
  gravity: { ...OWN_OPS },
};

/**
 * A VFX's filters, one behind the other, each on for the frames its step
 * names. V5.1. `tag` names the labels of a kind that forks the picture
 * inside itself; `forks` is how many times it does.
 */
function vfxFilterGraph(f, fps, tag, alpha = false) {
  const kind = VFX_FILTERS[f.kind];
  const steps = Array.isArray(f.steps) && f.steps.length ? f.steps : [f];
  if (kind.ops) return vfxOps.filtersOf(steps, (ranges) => framesOn(ranges, fps), tag, alpha);
  return { text: steps.map((step) => kind.filter(step) + framesOn(step.ranges, fps)).join(','), forks: 0 };
}

function vfxFilters(f, fps) {
  return vfxFilterGraph(f, fps, 'x').text;
}

/**
 * What a layer's chain starts from: its input as it is, or with VFX the
 * label of the picture with them laid on, at the project's rate. `inputs` is
 * each VFX's PNG input, in their order. `pre`, when given, takes the graphs
 * that go before the layer's own when it has more VFX than stay in it.
 */
function vfxHead(graph, l, n, input, fps, inputs, source, pre = null) {
  // V4.11. At the layer's speed from the very start, VFX and all.
  // V4.12. A still has no speed; it is its one frame, held for the clip.
  const plain = pictureOf(input, source) + (oneStill(l) ? holdStill(l.duration) + ',' : speedHead(l, fps));
  const files = (Array.isArray(l.vfxFiles) && l.type === 'video' ? l.vfxFiles : [])
    .map((f, i) => ({ ...f, input: inputs && inputs[i] }))
    .filter((f) => {
      const r = f.region;
      if ((f.input === undefined && !f.full) || !r || !VFX_FILTERS[f.kind]) return false;
      // One written from its ops with none to write changes nothing.
      if (VFX_FILTERS[f.kind].ops && !vfxFilterGraph(f, fps, 'x').text) return false;
      const whole = [r.x, r.y, r.width, r.height].every((v) => Number.isInteger(v) && v >= 0);
      if (!whole || r.width < 2 || r.height < 2) return false;
      // Never past a source this module knows the size of.
      return !source || !(source.width > 0)
        || (r.x + r.width <= source.width && r.y + r.height <= source.height);
    });
  if (!files.length) return plain;
  const alpha = ownAlpha(l);
  let cur = 'cv' + n + 's';
  const head = plain + chain(['fps=' + fps, 'format=' + (alpha ? 'yuva420p' : 'yuv420p')]) + '[' + cur + ']';
  const blended = alpha && source && source.width > 0 && source.height > 0;
  // Each VFX's own part of the graph, kept apart so they can be shared out.
  // V5.1. `weights`: how many times each forks the picture, which is what
  // the sharing out goes by.
  const steps = [];
  const weights = [];
  // V5.1. The planes the picture is in as it stands, 4:2:0 to begin with. A
  // change to other planes and back is always written with the scaler told
  // to round (vfxOps.TO_PLANES), never left to the encoder to put in.
  const base = alpha ? 'yuva420p' : 'yuv420p';
  let held = base;
  const planes = (to) => (to === 'rgb' ? (alpha ? 'gbrap' : 'gbrp') : (alpha ? 'yuva444p' : 'yuv444p'));
  const into = (to) => (held === to ? [] : [vfxOps.TO_PLANES, 'format=' + to]);
  files.forEach((f, i) => {
    const step = [];
    steps.push(step);
    const r = f.region;
    const t = 'cv' + n + 'x' + i;
    const made = vfxFilterGraph(f, fps, t, alpha);
    const filters = made.text;
    const row = VFX_FILTERS[f.kind];
    if (f.full) {
      // V5.1. All of the picture, the whole clip long: its filters straight
      // on it, with no cutting out and no laying back. Left in the planes its
      // filters work on: brought back to 4:2:0 after each, the colour lost a
      // little every time, and five in a row read 3.6 of 255 off the preview
      // where one reads 0.9 (measured). It goes back once, after the last.
      weights.push(made.forks);
      const on = row.format === 'yuv420p' ? base : planes(row.format === 'gbrp' ? 'rgb' : 'yuv');
      const lead = alpha && !row.straight ? ['premultiply=inplace=1'] : [];
      const tail = alpha && !row.straight ? ['unpremultiply=inplace=1'] : [];
      step.push('[' + cur + ']' + chain([...into(on), ...lead, filters, ...tail]) + '[' + t + 'o]');
      cur = t + 'o';
      held = made.ends ? planes(made.ends) : on;
      return;
    }
    weights.push(1 + made.forks);
    // One cut out and laid back starts from 4:2:0 again.
    const back = held === base ? '' : chain(into(base)) + ',';
    held = base;
    // What its filters leave it in: red, green and blue for a kind that works
    // on those, unless its ops end on the other planes.
    const rgb = !!row.ops && row.format === 'gbrp';
    const endsRgb = made.ends ? made.ends === 'rgb' : rgb;
    // V4.8. Where it acts as one PNG, or with an area that moves as the frames
    // of the stretch where it does, held at either end like a moving mask's.
    // Both this and the picture count from the clip's first frame here, the
    // layer's place on the timeline being given to it further down.
    // V4.12. The one PNG is made grey and sized once, and then held.
    const moving = !!(f.frames && f.frames.pattern);
    const where = '[' + f.input + ':v]' + chain(moving
      ? [holdFrames(f.frames, fps), 'fps=' + fps, 'format=gray', 'scale=' + r.width + ':' + r.height]
      : ['format=gray', 'scale=' + r.width + ':' + r.height, holdStill(l.duration), 'fps=' + fps]);
    if (blended) {
      step.push('[' + cur + ']' + back + 'format=yuva444p,split[' + t + 'a][' + t + 'b]');
      // V4.8. Premultiplied round the filter, as the preview's canvas is: a
      // blur or a block that takes in both solid and see-through pixels must
      // weigh each colour by how much of it shows. Filtered plane by plane,
      // colour apart from alpha, the colour under a see-through part came
      // through at full weight (measured on a PNG half solid and half at 35%:
      // a blurred edge up to 44 of 255 off the preview, 12 this way; a block
      // across that edge 23 off, 6 this way).
      // V5.1. A kind that changes colours does it on red, green and blue, and
      // on the colours as they are.
      step.push('[' + t + 'b]' + chain([
        ...(rgb ? [vfxOps.TO_PLANES, 'format=gbrap'] : []),
        row.straight ? null : 'premultiply=inplace=1',
        filters,
        row.straight ? null : 'unpremultiply=inplace=1',
        ...(endsRgb ? [vfxOps.TO_PLANES, 'format=yuva444p'] : []),
      ]) + '[' + t + 'c]');
      step.push(where + ',pad=' + Math.round(source.width) + ':' + Math.round(source.height) + ':' + r.x + ':' + r.y
        + ':black,mergeplanes=0x00000000:yuva444p[' + t + 'm]');
      step.push('[' + t + 'a][' + t + 'c][' + t + 'm]maskedmerge,format=yuva420p[' + t + 'o]');
      cur = t + 'o';
      return;
    }
    const cut = 'crop=' + r.width + ':' + r.height + ':' + r.x + ':' + r.y;
    const format = VFX_FILTERS[f.kind].format;
    step.push('[' + cur + ']' + back + 'split[' + t + 'a][' + t + 'b]');
    // V5.1. To red, green and blue and back with the scaler told to round;
    // the first two kinds' own planes need no such change and are as they were.
    const to = rgb ? [vfxOps.TO_PLANES, 'format=gbrp'] : [format ? 'format=' + format : null];
    const from = endsRgb ? [vfxOps.TO_PLANES, 'format=yuv444p'] : [];
    step.push('[' + t + 'b]' + (f.whole
      ? chain([...to, filters, ...from, cut])
      : chain([cut, ...to, filters, ...from])) + '[' + t + 'c]');
    step.push(where + '[' + t + 'm]');
    step.push('[' + t + 'c][' + t + 'm]alphamerge[' + t + 'h]');
    step.push('[' + t + 'a][' + t + 'h]overlay=x=' + r.x + ':y=' + r.y + ':format=yuv420'
      + framesOn(f.on, fps) + '[' + t + 'o]');
    cur = t + 'o';
  });
  if (held !== base) {
    steps[steps.length - 1].push('[' + cur + ']' + chain(into(base)) + '[' + cur + 'z]');
    cur += 'z';
  }
  // V5.1. Counted by how often the picture is forked, not by how many VFX
  // there are: one put straight on the picture forks nothing, a glow forks
  // twice.
  const total = weights.reduce((sum, x) => sum + x, 0);
  if (!pre || total <= VFX_INLINE_MAX) {
    graph.push(head, ...steps.flat());
    return '[' + cur + ']';
  }
  // A few to a graph, the first with the layer's input, the layer's own graph
  // taking the last one's label as it would have taken the input.
  let part = [head];
  let load = 0;
  steps.forEach((step, i) => {
    if (load > 0 && load + weights[i] > VFX_PER_GRAPH) {
      pre.push(part.join(';'));
      part = [];
      load = 0;
    }
    part.push(...step);
    load += weights[i];
  });
  if (part.length) pre.push(part.join(';'));
  return '[' + cur + ']';
}

/**
 * V4.10. The two inputs a moving layer's alphamerge takes: its picture laid
 * on its canvas, and where the picture shows. A picture with an alpha of its
 * own, a PNG, has that multiplied into where it shows first, or the merge
 * would put the plain rectangle in its place and the see-through parts would
 * come out solid. Found with a PNG sliding in; a PNG moved by keyframes took
 * the same road and lost its alpha the same way.
 */
//
// Both are brought to the full range before they are multiplied. An alpha is
// 0 to 255, but where the picture shows is a grey video made from a colour
// source, which is 16 to 235, and ffmpeg matches the two by squeezing the
// alpha into that as well: measured with the bundled ffmpeg, a solid part of
// a PNG then came out at 0.91 and a half see-through one at 0.45, and over a
// video worse, 0.74 and 0.37 with a faint veil over everything the picture
// travels across. Multiplied at the full range they come out 1 and 0.5.
function keepOwnAlpha(graph, l, tag) {
  if (!ownAlpha(l)) return '[' + tag('mp') + '][' + tag('mm') + ']';
  graph.push('[' + tag('mp') + ']split[' + tag('mq') + '][' + tag('mr') + ']');
  graph.push('[' + tag('mr') + ']alphaextract,scale=out_range=full[' + tag('ma') + ']');
  graph.push('[' + tag('mm') + ']scale=out_range=full[' + tag('mn') + ']');
  graph.push('[' + tag('ma') + '][' + tag('mn') + ']blend=all_mode=multiply[' + tag('mb') + ']');
  return '[' + tag('mq') + '][' + tag('mb') + ']';
}

// ---- V4.11. Speed ----
//
// A layer at another speed shows the same part of its source in more or less
// time (timeline.js "Speed"). The input is read for as long as that part is,
// and its frames' times are divided by the speed before anything else looks
// at them, so from there on the layer is as long as it is on the timeline and
// every later filter, the frame rate first, finds it at its own pace. A sound
// is stretched by atempo, which keeps its pitch, as the preview's player
// does. atempo takes a half to a hundred, and above two it drops samples
// rather than blending them, so a speed outside a half to two goes in steps.

/**
 * What goes first on a picture's chain to bring it to the layer's speed: its
 * frames' times divided by the speed, and the project's rate taken from them
 * there and then. Rounded up, which gives each frame of the output the last
 * frame of the source that had begun by its own moment: the frame the
 * preview shows with the playhead on it. Left to round to the nearest, as it
 * does at the source's own speed where the two are the same, the file ran up
 * to a source frame ahead of the preview at a speed like 1.37 (measured).
 */
function speedHead(l, fps) {
  const speed = timeline.speedOf(l);
  return speed === 1 ? '' : 'setpts=(PTS-STARTPTS)/' + fixed(speed) + ',fps=' + fps + ':round=up,';
}

/** The atempo filters that bring a sound to a speed, none for 1. */
function tempoFilters(speed) {
  const out = [];
  let left = speed;
  if (!(left > 0) || Math.abs(left - 1) < 1e-9) return out;
  while (left > 2 + 1e-9) {
    out.push('atempo=2.0');
    left /= 2;
  }
  while (left < 0.5 - 1e-9) {
    out.push('atempo=0.5');
    left /= 0.5;
  }
  if (Math.abs(left - 1) > 1e-9) out.push('atempo=' + fixed(left));
  return out;
}

const evenDown = (v) => Math.floor(v / 2) * 2;
const evenUp = (v) => Math.ceil(v / 2) * 2;

function unionOf(rects) {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * The filters for one moving layer, composited onto `prev`. Hands back the
 * label of what it made, the next layer's `prev`.
 */
function movingLayer(graph, l, n, motion, prev, { input, fps, source, projW, projH, mask, head, from }) {
  const times = motion.map((k) => l.start + k.t);
  const at = (pick) => piecewise(times, motion.map(pick), motion);
  // 1. The fixed cut. Every crop is even and inside the source already, so
  // their union is too.
  const cut = unionOf(motion.map((k) => k.src));
  const whole = source && cut.x === 0 && cut.y === 0
    && cut.width >= evenDown(Number(source.width)) && cut.height >= evenDown(Number(source.height));
  // The part of the frame the picture ever covers, which is all the canvases
  // need to be. Even, for yuva420p.
  const reach = unionOf(motion.map((k) => k.dest));
  const bx = Math.max(0, evenDown(reach.x));
  const by = Math.max(0, evenDown(reach.y));
  const bw = Math.max(2, Math.min(projW, evenUp(reach.x + reach.width)) - bx);
  const bh = Math.max(2, Math.min(projH, evenUp(reach.y + reach.height)) - by);

  const sx = at((k) => k.src.x);
  const sy = at((k) => k.src.y);
  const sw = at((k) => k.src.width);
  const sh = at((k) => k.src.height);
  const dx = at((k) => k.dest.x);
  const dy = at((k) => k.dest.y);
  const dw = at((k) => k.dest.width);
  const dh = at((k) => k.dest.height);
  const kx = '(' + dw + '/' + sw + ')';
  const ky = '(' + dh + '/' + sh + ')';

  const shift = 'setpts=PTS-STARTPTS+' + fixed(l.start) + '/TB';
  // A source as long as the clip and on the timeline's clock, which is what the
  // expressions read t against.
  const canvas = (colour, w, h, format) => 'color=c=' + colour + ':s=' + w + 'x' + h
    + ':r=' + fps + ':d=' + fixed(l.duration) + ',' + shift + ',format=' + format;
  const tag = (s) => s + n;

  // 2 and 3. The picture, scaled for the moment and laid where its crop goes.
  graph.push((head || pictureOf(input, source)) + chain([
    'fps=' + fps,
    whole ? null : 'crop=' + cut.width + ':' + cut.height + ':' + cut.x + ':' + cut.y,
    shift,
    'format=yuva420p',
    "scale=w='max(2\\,round(" + cut.width + '*' + kx + "))':h='max(2\\,round(" + cut.height + '*' + ky
      + "))':eval=frame",
  ]) + '[' + tag('mv') + ']');
  graph.push(canvas('black@0', bw, bh, 'yuva420p') + '[' + tag('mc') + ']');
  graph.push('[' + tag('mc') + '][' + tag('mv') + "]overlay=x='" + dx + '-' + bx + '-(' + sx + '-' + cut.x + ')*' + kx
    + "':y='" + dy + '-' + by + '-(' + sy + '-' + cut.y + ')*' + ky
    + "':eval=frame:eof_action=pass:format=yuv420[" + tag('mp') + ']');
  // 4. The mask: the moment's destination, white on black. V3.6. Or the
  // layer's own mask, scaled the same way, so it moves with the picture.
  graph.push((mask === undefined ? canvas('white', 16, 16, 'gray') : maskSource(l, mask, fps))
    + ",scale=w='max(1\\,round(" + dw + "))':h='max(1\\,round(" + dh + "))':eval=frame[" + tag('mw') + ']');
  graph.push(canvas('black', bw, bh, 'gray') + '[' + tag('md') + ']');
  graph.push('[' + tag('md') + '][' + tag('mw') + "]overlay=x='round(" + dx + '-' + bx + ")':y='round(" + dy + '-' + by
    + ")':eval=frame:eof_action=pass[" + tag('mm') + ']');

  // Then the fades and the ceiling, the same as a still picture's, on the alpha
  // the mask has just given it.
  const fades = timeline.alphaFadesOf(l);
  const alpha = timeline.alphaOf(l);
  const label = 'v' + n;
  const merge = keepOwnAlpha(graph, l, tag);
  if (hasCurvedFade(l)) {
    graph.push(merge + 'alphamerge[' + tag('mf') + ']');
    curvedFade(graph, l, n, '[' + tag('mf') + ']', fps,
      [alpha < 1 ? 'colorchannelmixer=aa=' + fixed(alpha) : null], label);
  } else {
    graph.push(merge + chain([
      'alphamerge',
      fades.in > 0 ? 'fade=t=in:st=' + fixed(l.start) + ':d=' + fixed(fades.in) + ':alpha=1' : null,
      fades.out > 0
        ? 'fade=t=out:st=' + fixed(l.start + l.duration - fades.out) + ':d=' + fixed(fades.out) + ':alpha=1'
        : null,
      alpha < 1 ? 'colorchannelmixer=aa=' + fixed(alpha) : null,
    ]) + '[' + label + ']');
  }
  const next = 'bg' + n;
  graph.push('[' + prev + '][' + label + ']overlay=' + bx + ':' + by
    + ':eof_action=pass:' + enableExpr(from === undefined ? l.start : from, timeline.endOf(l)) + '[' + next + ']');
  return next;
}

/**
 * V3.4. A picture that moves between keyframes and turns as it does.
 *
 * rotate turns about the middle of what it is handed, and the picture's middle
 * travels, so the reach canvas movingLayer lays the picture on will not do.
 * Here each frame's picture is laid, cut and masked the same way, but on a
 * square centred on the moment's destination and big enough for it at any
 * turn, which is the longest diagonal any keyframe gives it. The square is
 * turned by the moment's angle, an expression of t like every other number of
 * the move, with what it uncovers left clear, and laid on the frame with its
 * middle on the moment's middle.
 */
function movingTurnedLayer(graph, l, n, motion, prev, { input, fps, source, mask, head, from }) {
  const times = motion.map((k) => l.start + k.t);
  const at = (pick) => piecewise(times, motion.map(pick), motion);
  const cut = unionOf(motion.map((k) => k.src));
  const whole = source && cut.x === 0 && cut.y === 0
    && cut.width >= evenDown(Number(source.width)) && cut.height >= evenDown(Number(source.height));
  // A multiple of four, so its half is even: overlay rounds an odd position on
  // a subsampled picture to an even one, which measured two pixels high.
  const side = Math.ceil(Math.max(...motion.map((k) => Math.hypot(k.dest.width, k.dest.height))) / 4) * 4 + 4;
  // Gravity (5.3.0) found: an even half is not enough. The picture is laid
  // in the square at the half less half the picture, and where half the
  // picture's width or height is odd that is an odd place again, cut down to
  // an even one, and so is the place the square then goes on the frame. A
  // picture 160 by 90 came to rest two pixels above where the preview had
  // it, and exactly on its place sideways (measured, 2026-11-19). So each
  // way the square is a pixel wider either side when that makes its half and
  // the picture's of one kind, by the size the picture ends with.
  const ends = motion[motion.length - 1].dest;
  const odd = (v) => Math.abs(Math.round(v)) % 2 === 1;
  const halfX = side / 2 + (odd(side / 2 - ends.width / 2) ? 1 : 0);
  const halfY = side / 2 + (odd(side / 2 - ends.height / 2) ? 1 : 0);

  const sx = at((k) => k.src.x);
  const sy = at((k) => k.src.y);
  const sw = at((k) => k.src.width);
  const sh = at((k) => k.src.height);
  const dx = at((k) => k.dest.x);
  const dy = at((k) => k.dest.y);
  const dw = at((k) => k.dest.width);
  const dh = at((k) => k.dest.height);
  const turn = at((k) => k.turn * Math.PI / 180);
  const kx = '(' + dw + '/' + sw + ')';
  const ky = '(' + dh + '/' + sh + ')';

  const shift = 'setpts=PTS-STARTPTS+' + fixed(l.start) + '/TB';
  const canvas = (colour, w, h, format) => 'color=c=' + colour + ':s=' + w + 'x' + h
    + ':r=' + fps + ':d=' + fixed(l.duration) + ',' + shift + ',format=' + format;
  const tag = (s) => s + n;

  graph.push((head || pictureOf(input, source)) + chain([
    'fps=' + fps,
    whole ? null : 'crop=' + cut.width + ':' + cut.height + ':' + cut.x + ':' + cut.y,
    shift,
    'format=yuva420p',
    "scale=w='max(2\\,round(" + cut.width + '*' + kx + "))':h='max(2\\,round(" + cut.height + '*' + ky
      + "))':eval=frame",
  ]) + '[' + tag('mv') + ']');
  graph.push(canvas('black@0', 2 * halfX, 2 * halfY, 'yuva420p') + '[' + tag('mc') + ']');
  graph.push('[' + tag('mc') + '][' + tag('mv') + "]overlay=x='" + halfX + '-' + dw + '/2-(' + sx + '-' + cut.x + ')*' + kx
    + "':y='" + halfY + '-' + dh + '/2-(' + sy + '-' + cut.y + ')*' + ky
    + "':eval=frame:eof_action=pass:format=yuv420[" + tag('mp') + ']');
  graph.push((mask === undefined ? canvas('white', 16, 16, 'gray') : maskSource(l, mask, fps))
    + ",scale=w='max(1\\,round(" + dw + "))':h='max(1\\,round(" + dh + "))':eval=frame[" + tag('mw') + ']');
  graph.push(canvas('black', 2 * halfX, 2 * halfY, 'gray') + '[' + tag('md') + ']');
  graph.push('[' + tag('md') + '][' + tag('mw') + "]overlay=x='round(" + halfX + '-' + dw + "/2)':y='round(" + halfY + '-' + dh
    + "/2)':eval=frame:eof_action=pass[" + tag('mm') + ']');

  const fades = timeline.alphaFadesOf(l);
  const alpha = timeline.alphaOf(l);
  const label = 'v' + n;
  const turnFilter = "rotate=a='" + turn + "':ow=" + 2 * halfX + ':oh=' + 2 * halfY + ':c=none';
  const merge = keepOwnAlpha(graph, l, tag);
  if (hasCurvedFade(l)) {
    graph.push(merge + 'alphamerge[' + tag('mf') + ']');
    curvedFade(graph, l, n, '[' + tag('mf') + ']', fps,
      [alpha < 1 ? 'colorchannelmixer=aa=' + fixed(alpha) : null, turnFilter], label);
  } else {
    graph.push(merge + chain([
      'alphamerge',
      fades.in > 0 ? 'fade=t=in:st=' + fixed(l.start) + ':d=' + fixed(fades.in) + ':alpha=1' : null,
      fades.out > 0
        ? 'fade=t=out:st=' + fixed(l.start + l.duration - fades.out) + ':d=' + fixed(fades.out) + ':alpha=1'
        : null,
      alpha < 1 ? 'colorchannelmixer=aa=' + fixed(alpha) : null,
      turnFilter,
    ]) + '[' + label + ']');
  }
  const next = 'bg' + n;
  graph.push('[' + prev + '][' + label + "]overlay=x='round(" + dx + '+' + dw + '/2-' + halfX + ")':y='round("
    + dy + '+' + dh + '/2-' + halfY + ")':eval=frame:eof_action=pass:"
    + enableExpr(from === undefined ? l.start : from, timeline.endOf(l))
    + '[' + next + ']');
  return next;
}

// ---- V4.13. A selection without what is before it ----
//
// exportWindow.js says how much of the project before the selection can be
// left out, and why that takes the file's real frame times. Here is what the
// graph does with it, each piece so that the frames from the selection on
// carry the timestamps and the pictures they did the long way:
//
//   the black frame is made from frame `cut` on and its frames are numbered
//   from there (setpts=PTS+cut);
//
//   a still is held for `k` frames less, and its first frame is stamped `k`
//   frames into the clip;
//
//   a file is read from `ss`, its first frame is put where it stood on the
//   old count (`raw` seconds after the old start of reading, to the tick),
//   so the frame rate filter sorts every frame into the slot it had, the
//   slots before `k` are cut off, and the clip's start is taken off by the
//   number the old first slot had (`q0`) where STARTPTS used to stand.
//
// The sums are written so that ffmpeg adds the same numbers in the same order
// as it did: `PTS-STARTPTS+k+start/TB` and not a start moved by k frames,
// which as floating point can fall a frame the other side of a whole number.
//
// Proved on real files, old graph against new, frame for frame, see
// memory.md "V4.13.0".

/**
 * The skip a layer takes from the window's plan, or null: only a picture that
 * is placed once and whose every frame is its own, since anything counted
 * from the clip's first frame (drawn frames, a mask or areas that move, a
 * transition, keyframes, a curved fade's ramp) would have to be counted from
 * somewhere else, and that is not done here.
 */
function windowSkip(l, win, sources, project) {
  const skip = win && win.skips && win.skips[l.id];
  if (!skip || !(skip.k >= 1) || l.type !== 'video' || l.frames) return null;
  if (Array.isArray(l.vfxFiles) && l.vfxFiles.length) return null;
  if (l.maskFile && l.maskFile.frames) return null;
  if (hasCurvedFade(l)) return null;
  if (l.kind !== 'gen' && timeline.transitionSteps(l).length) return null;
  // Gravity (5.3.0). A fall is counted from its keyframe.
  if (timeline.gravityOf(l)) return null;
  if (geometry.motionOf(l, sources[l.src] || null, project)) return null;
  if (timeline.isStill(l)) return { k: skip.k, still: true };
  if (timeline.speedOf(l) !== 1 || !(skip.ss > l.sourceIn) || typeof skip.raw !== 'string') return null;
  return skip;
}

/**
 * Works out the span of timeline the output covers. `trim` is the project's in
 * and out markers; without them the output is everything up to the last layer's
 * end.
 *
 * **V2.8 item 3: the end may be past the last layer**, and then the output runs
 * on into black. Nothing else in here had to change for that, which is the
 * happy part: the video is already composited onto a black frame built to the
 * output's length, and the audio is already padded to it, so a span that
 * reaches past the material produces exactly what it should. It was only ever
 * this one Math.min that forbade it.
 *
 * Still bounded, by timeline.trimCeiling, so a .lwc with a silly number in it
 * cannot ask ffmpeg for an hour of black past an hour of black.
 */
function outputSpan(layers, trim) {
  const total = timeline.totalDuration(layers);
  const start = Math.max(0, Number(trim && trim.start) || 0);
  const rawEnd = trim && Number.isFinite(Number(trim.end)) ? Number(trim.end) : total;
  const end = Math.min(timeline.trimCeiling(layers), Math.max(start, rawEnd));
  return { start, end, duration: end - start };
}

/**
 * The whole argv, ready for runProcess.
 *
 * `sources` maps a layer's src path to its probed dimensions, because the
 * geometry cannot be worked out without knowing how big the source frame is and
 * this module does not probe anything itself.
 */
function buildComposeArgs({
  layers = [],
  project,
  trim = null,
  output,
  format = 'mp4',
  compression = null,
  sources = {},
  encoder = 'cpu',
  window = null,
}) {
  const all = layers.filter((l) => l.enabled && l.src && l.duration > 0);
  const span = outputSpan(all, trim);
  const fps = Math.max(1, Number(project && project.fps) || 30);
  // V4.13. What is left out before a selection, see windowSkip. Without a
  // plan, and for a selection from the very start, the graph is the one it
  // always was.
  const win = window && window.cut >= 1 && span.start > 0 ? window : null;
  const left = new Set(win && Array.isArray(win.drop) ? win.drop : []);
  // V5.5. A sound that starts at or after the selection's end is not heard in
  // it and is left out: delayed past the end, it kept amix waiting for a
  // sample that never came, and the audio encoder got none at all (measured:
  // "Could not open encoder before EOF", no file).
  const live = all.filter((l) => !(l.type === 'video' && left.has(l.id))
    && !(l.type === 'audio' && l.start >= span.end - 1e-6));
  const videoLayers = live.filter((l) => l.type === 'video');
  const audioLayers = live.filter((l) => l.type === 'audio');
  // Whether the file has a picture, which a layer being left out does not
  // change: a selection in a gap is still black frames.
  const hasVideo = all.some((l) => l.type === 'video');
  const skipOf = new Map();
  if (win) {
    for (const l of videoLayers) {
      const skip = windowSkip(l, win, sources, project);
      if (skip) skipOf.set(l.id, skip);
    }
  }

  // The same flags the trim opens with, for the same reasons: errors only, no
  // stdin to block on, and overwrite because the dialog already asked.
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
  const inputs = [];

  // One input per layer, even when two layers share a file. A grouped video and
  // its sound are two layers of one file and could share a decode, but the
  // index juggling that saves is exactly the kind of cleverness that produces a
  // silently wrong graph.
  const indexOf = new Map();
  // V3.6. Each masked picture's mask is an input of its own, after its layer's.
  const maskIndexOf = new Map();
  const addMask = (l) => {
    if (!l.maskFile || l.type !== 'video') return;
    maskIndexOf.set(l.id, inputs.length);
    inputs.push(null);
    if (l.maskFile.frames) {
      args.push('-framerate', String(fps), '-start_number', '0', '-i', l.maskFile.frames.pattern);
    } else {
      // V4.12. Read once and held in the graph, see "A still decoded once".
      args.push(...stillInput(l.maskFile.src, fps));
    }
  };
  // V4.7. And each VFX's picture of where it acts, after those.
  const vfxInputsOf = new Map();
  const addVfx = (l) => {
    if (!Array.isArray(l.vfxFiles) || l.type !== 'video') return;
    vfxInputsOf.set(l.id, l.vfxFiles.map((f) => {
      // V4.8. One whose area moves comes as numbered frames, like a moving mask.
      const frames = f && f.frames && f.frames.pattern ? f.frames : null;
      // V5.1. One that is all of the picture has no drawing of where it acts.
      if (f && f.full) return undefined;
      if (!f || (!f.src && !frames)) return undefined;
      inputs.push(null);
      if (frames) args.push('-framerate', String(fps), '-start_number', '0', '-i', frames.pattern);
      else args.push(...stillInput(f.src, fps));
      return inputs.length - 1;
    }));
  };
  for (const l of live) {
    indexOf.set(l.id, inputs.length);
    inputs.push(l);
    // V2.3. A still is one frame, so there is nothing to seek into and nothing
    // that runs out. -ss would be meaningless here and -framerate is set so
    // the frame arrives at the project's rate rather than at the demuxer's
    // own default of 25.
    // V4.12. It is read once and held in the graph for as long as the clip
    // is (holdStill), where `-loop 1 ... -t` had it decoded again for every
    // frame.
    //
    // V3. A generated layer arrives here as the PNG the window drew it into,
    // at the project's size, so it is a still like any image from this point.
    // V3.3. A generated layer that moves between keyframes arrives as the
    // frames the window drew it into, numbered from 0, covering only the
    // stretch where it changes. tpad below holds the first and the last of
    // them for the rest of the clip.
    if (l.frames) {
      args.push('-framerate', String(fps), '-start_number', '0', '-i', l.frames.pattern);
    } else if (timeline.isStill(l)) {
      args.push(...stillInput(l.src, fps));
    } else {
      // V4.11. As much of the source as the layer shows, which at another
      // speed is not as long as the layer is.
      const skip = skipOf.get(l.id);
      if (skip) {
        // V4.13. From just before the selection, to where the clip ends.
        args.push('-ss', fixed(skip.ss), '-t', fixed(l.sourceIn + l.duration - skip.ss), '-i', l.src);
      } else {
        args.push('-ss', fixed(l.sourceIn), '-t', fixed(l.duration * timeline.speedOf(l)), '-i', l.src);
      }
    }
    addMask(l);
    addVfx(l);
  }

  const graph = [];
  // V5.0. The graphs that go before it: a track's VFX when it has many, see
  // VFX_PER_GRAPH.
  const vfxGraphs = [];
  const maps = [];

  if (hasVideo) {
    const projW = Number(project.width);
    const projH = Number(project.height);

    // A black frame the length of the output, which every layer is composited
    // onto. Without an explicit duration this source never ends.
    // V4.13. From just before a selection where there is a plan for one, its
    // frames numbered as they were.
    const cut = win ? win.cut : 0;
    graph.push('color=c=black:s=' + projW + 'x' + projH + ':r=' + fps
      + ':d=' + fixed(span.end - cut / fps) + (cut ? ',setpts=PTS+' + cut : '') + '[base]');

    // Back to front. The layer array is top first, so Video 1 is composited
    // last and lands on top.
    const order = videoLayers.slice().reverse();
    let prev = 'base';
    order.forEach((l, n) => {
      // V3.3. A picture that moves between keyframes takes the road of its
      // own below. One that does not is placed once, as it always was, from
      // its keyframe when it has a single one.
      // V4.10. Or through a slide or a zoom: the same kind of list, from the
      // same sum the preview draws by. A generated layer's transition is in
      // the frames the window drew, so it is not placed again here.
      // Gravity (5.3.0). Or as it falls: the same kind of list again, with
      // whatever moved the picture before the fall at its head.
      const steps = l.kind === 'gen' ? [] : timeline.transitionSteps(l);
      const motion = gravity.keysOf(l, sources[l.src] || null, project)
        || (steps.length && geometry.shownKeys(l, sources[l.src] || null, project, steps))
        || geometry.motionOf(l, sources[l.src] || null, project);
      // V4.7. What the layer's chain starts from, its VFX laid on.
      const from = vfxHead(graph, l, n, indexOf.get(l.id), fps, vfxInputsOf.get(l.id), sources[l.src] || null, vfxGraphs);
      if (motion) {
        // V3.4. One that also turns takes the square road above.
        const mover = motion.some((k) => k.turn) ? movingTurnedLayer : movingLayer;
        prev = mover(graph, l, n, motion, prev, {
          input: indexOf.get(l.id), fps, source: sources[l.src] || null, projW, projH, mask: maskIndexOf.get(l.id),
          head: from,
          // At the very start of a slide or a zoom in there is nothing of the
          // picture yet, where the smallest it can be scaled to is two pixels.
          from: steps.length && steps[0].half === 'in' ? l.start + 0.001 : l.start,
        });
        return;
      }
      const placement = geometry.placementAt(l, 0, sources[l.src] || null, project);
      const parts = geometry.filterParts(placement, sources[l.src] || null);
      const label = 'v' + n;

      // fps first: dropping frames before cropping and scaling means the work
      // is not done on frames that are about to be thrown away.
      //
      // Step 22a. The fades come last, and they fade the **alpha** rather than
      // the picture. A plain fade=t=in fades to black, which on a layer sitting
      // over another one paints black across it and punches a hole in the
      // composite for the length of the fade. Fading the alpha lets overlay
      // blend it instead, so a fade reveals whatever is underneath, which is
      // what the user asked for and is also what turns two overlapping layers
      // into a crossfade for nothing. On the bottom layer it comes to the same
      // thing anyway, because the base this is all composited onto is black.
      //
      // After the setpts, and that matters: only once the timestamps have been
      // shifted are they the layer's timeline positions, which is what st is
      // measured in here. The audio side below is the other way round.
      const fades = timeline.alphaFadesOf(l);
      const alpha = timeline.alphaOf(l);
      // V3.4. A still turn: rotate on the placed picture, into the box round
      // it with what the turn uncovers left clear, laid with its middle on the
      // picture's middle. Even sides, for yuva420p.
      const turn = placement ? placement.rotation || 0 : 0;
      let rotate = null;
      let turnedXY = null;
      if (turn && placement) {
        const d = placement.dest;
        const room = geometry.turnedSize(d.width, d.height, turn);
        // Even sides, and two more when that leaves the corner on an odd
        // pixel: overlay rounds an odd position on a subsampled picture to an
        // even one, a pixel off the middle.
        const cx = d.x + d.width / 2;
        const cy = d.y + d.height / 2;
        // A millionth off first: cos 90 is not quite 0 in floating point, and
        // 360.0000001 must not come out as a wider box.
        const fit = (need, c) => {
          const side = evenUp(Math.ceil(need - 1e-6));
          return Math.round(c - side / 2) % 2 ? side + 2 : side;
        };
        const ow = fit(room.width, cx);
        const oh = fit(room.height, cy);
        rotate = 'rotate=a=' + fixed(turn * Math.PI / 180) + ':ow=' + ow + ':oh=' + oh + ':c=none';
        turnedXY = Math.round(cx - ow / 2) + ':' + Math.round(cy - oh / 2);
      }
      // V2.4. An alpha channel is now wanted for two reasons rather than one,
      // so the name says what it is for rather than which of them asked.
      // V3.6. A mask is a third.
      const maskInput = placement ? maskIndexOf.get(l.id) : undefined;
      const needsAlpha = fades.in > 0 || fades.out > 0 || alpha < 1 || !!rotate || maskInput !== undefined;
      // V4.12. A still with nothing laid on it is cut, sized and converted
      // once, and only then held for the clip. The format is always said
      // here: it is the one the overlay below takes a picture in anyway, and
      // saying it before the hold is what makes that conversion happen once
      // instead of on every frame.
      const bare = pictureOf(indexOf.get(l.id), sources[l.src] || null);
      const once = oneStill(l) && from === bare + holdStill(l.duration) + ',';
      // V4.13. Read or held from just before the selection, see windowSkip.
      const skip = skipOf.get(l.id) || null;
      const picture = once
        ? bare + chain([
          parts && parts.crop,
          parts && parts.scale,
          'format=yuva420p',
          holdStill(l.duration - (skip ? skip.k / fps : 0)),
          'fps=' + fps,
          'setpts=PTS-STARTPTS+' + (skip ? skip.k + '+' : '') + fixed(l.start) + '/TB',
        ])
        : skip && !skip.still
        ? bare + chain([
          // Where this frame stood on the count from the old start of reading.
          "setpts='PTS-STARTPTS+round(" + skip.raw + "/TB)'",
          'fps=' + fps,
          // The slots before the first one kept, half a slot of room.
          'trim=start=' + fixed((skip.k + skip.q0 - 0.5) / fps),
          parts && parts.crop,
          parts && parts.scale,
          'setpts=PTS-' + skip.q0 + '+' + fixed(l.start) + '/TB',
          needsAlpha ? 'format=yuva420p' : null,
        ])
        : from + chain([
          l.frames ? holdFrames(l.frames, fps) : null,
          'fps=' + fps,
          parts && parts.crop,
          parts && parts.scale,
          'setpts=PTS-STARTPTS+' + fixed(l.start) + '/TB',
          // Only when something wants one: an alpha channel every layer
          // carried would be a conversion on every frame of every project to
          // no end.
          needsAlpha ? 'format=yuva420p' : null,
        ]);
      // V3.6. The mask scaled to the picture as it is placed and made its
      // alpha, multiplied into the alpha a PNG already has rather than put in
      // its place. Then on through the turn and the fades as any picture.
      let head = picture;
      if (maskInput !== undefined) {
        const d = placement.dest;
        graph.push(picture + '[mp' + n + ']');
        graph.push(maskSource(l, maskInput, fps, 'scale=' + d.width + ':' + d.height, skip ? skip.k : 0) + '[mk' + n + ']');
        if (ownAlpha(l)) {
          graph.push('[mp' + n + ']split[mq' + n + '][mr' + n + ']');
          graph.push('[mr' + n + ']alphaextract[ma' + n + ']');
          graph.push('[ma' + n + '][mk' + n + ']blend=all_mode=multiply[mb' + n + ']');
          head = '[mq' + n + '][mb' + n + ']alphamerge';
        } else {
          head = '[mp' + n + '][mk' + n + ']alphamerge';
        }
      }
      // V2.4. The layer's maximum alpha, last, because it is the ceiling the
      // two ramps rise to rather than a third ramp of its own.
      // colorchannelmixer multiplies the alpha it is handed rather than
      // replacing it, so a layer at 60% that fades in arrives at 60% and not at
      // 100%. That is the same multiply layerAlphaAt does in the preview, which
      // is what keeps the file and the window one picture.
      const ceiling = alpha < 1 ? 'colorchannelmixer=aa=' + fixed(alpha) : null;
      if (hasCurvedFade(l)) {
        // V3.8.1. A fade with a curve: the picture so far, then the curved fade.
        graph.push(chain([head, rotate]) + '[fh' + n + ']');
        curvedFade(graph, l, n, '[fh' + n + ']', fps, [ceiling], label);
      } else {
        graph.push(chain([
            head,
            rotate,
            fades.in > 0
              ? 'fade=t=in:st=' + fixed(l.start) + ':d=' + fixed(fades.in) + ':alpha=1'
              : null,
            fades.out > 0
              ? 'fade=t=out:st=' + fixed(l.start + l.duration - fades.out)
                + ':d=' + fixed(fades.out) + ':alpha=1'
              : null,
            ceiling,
          ])
          + '[' + label + ']');
      }

      const next = 'bg' + n;
      const xy = turnedXY || (parts ? parts.overlay.slice('overlay='.length) : '0:0');
      graph.push('[' + prev + '][' + label + ']overlay=' + xy
        + ':eof_action=pass:' + enableExpr(l.start, timeline.endOf(l))
        + '[' + next + ']');
      prev = next;
    });

    // The project's in and out markers. Skipped when they select everything,
    // since a trim that trims nothing is still a filter and still a copy.
    if (span.start > 0) {
      graph.push('[' + prev + ']trim=start=' + fixed(span.start)
        + ':end=' + fixed(span.end) + ',setpts=PTS-STARTPTS[vout]');
      prev = 'vout';
    }
    // V5.4. Named as BT.709 all through, see colorSpace.js.
    graph.push('[' + prev + ']' + colorSpace.OUTPUT_FILTER + '[vsaid]');
    prev = 'vsaid';
    maps.push('-map', '[' + prev + ']');
  }

  // V5.0. The sound's part of the graph, kept apart: it goes into a graph of
  // its own when a track's VFX are in graphs of theirs, see below.
  const sound = [];
  if (audioLayers.length) {
    const labels = [];
    audioLayers.forEach((l, n) => {
      const label = 'a' + n;
      labels.push('[' + label + ']');
      const fades = timeline.alphaFadesOf(l);
      // V5.8. The sound track the layer names, where it is not the file's
      // first: a recording with the microphone on a track of its own has two,
      // and "a" alone is always the first. Left as "a" for the first so every
      // graph written before this reads as it did.
      const track = timeline.audioStreamOf(l);
      sound.push('[' + indexOf.get(l.id) + (track ? ':a:' + track : ':a') + ']'
        + chain([
          'asetpts=PTS-STARTPTS',
          // V4.11. Its speed first, so the fades after it are in the
          // timeline's seconds like everything else about the layer.
          ...tempoFilters(timeline.speedOf(l)),
          l.volume !== 1 ? 'volume=' + fixed(l.volume) : null,
          // Step 22a, and the opposite placement to the video above. adelay has
          // to stay last, so the fades go before it, which means they are still
          // in the layer's own timebase: a fade in starts at 0 here, where on
          // the video side it starts at the layer's timeline position.
          // V3.8.1. A curved fade is a gain per sample instead, in the layer's
          // own time like the afade it replaces. val(ch) is the sample of each
          // channel in turn, so a stereo layer stays stereo.
          ...(hasCurvedFade(l)
            ? ["aeval='val(ch)*" + escapeExpr(fadeGainExpr(l, 't')) + "':c=same"]
            : [
              fades.in > 0 ? 'afade=t=in:st=' + fixed(0) + ':d=' + fixed(fades.in) : null,
              fades.out > 0
                ? 'afade=t=out:st=' + fixed(l.duration - fades.out)
                  + ':d=' + fixed(fades.out)
                : null,
            ]),
          // adelay pads the front with silence, which is how a layer lands at
          // its timeline position. Nothing may reset the timestamps after it.
          l.start > 0 ? 'adelay=' + msFixed(l.start) + ':all=1' : null,
        ])
        + '[' + label + ']');
    });

    let prev;
    if (labels.length > 1) {
      // normalize=0 or amix divides by the number of inputs and every layer
      // gets quieter as the project grows, which is not what a mixer does.
      sound.push(labels.join('') + 'amix=inputs=' + labels.length
        + ':normalize=0:duration=longest[amixed]');
      prev = 'amixed';
    } else {
      prev = 'a0';
    }

    // Audio that ends before the picture does leaves a file whose streams
    // disagree about how long it is. Pad to the output length first, then cut.
    sound.push('[' + prev + ']apad=whole_dur=' + fixed(span.end)
      + ',atrim=start=' + fixed(span.start) + ':end=' + fixed(span.end)
      + ',asetpts=PTS-STARTPTS[aout]');
    maps.push('-map', '[aout]');
  }

  if (vfxGraphs.length) {
    // A track's VFX in graphs of their own, the layers' own graph after them,
    // and the sound in one of its own as well. With the sound left in the
    // layers' graph the export never finished (measured: three VFX and a sound
    // track wrote 5 MB and then stood still): that graph waits for the VFX
    // graphs' picture while the file's sound, read by the same demuxer as the
    // picture, piles up in front of it. On its own the sound runs on.
    for (const text of vfxGraphs) args.push('-filter_complex', text);
    if (graph.length) args.push('-filter_complex', graph.join(';'));
    if (sound.length) args.push('-filter_complex', sound.join(';'));
  } else {
    args.push('-filter_complex', [...graph, ...sound].join(';'));
  }
  args.push(...maps);

  if (hasVideo) {
    args.push(...videoTrackArgs(format, compression, encoder));
    // V5.4. Always BT.709 in TV range, and named so in the file: what reaches
    // the end of the graph in another matrix or range is converted by ffmpeg.
    args.push(...colorSpace.OUTPUT_TAGS);
    args.push('-r', String(fps));
  } else {
    args.push('-vn');
  }
  if (audioLayers.length) {
    // With no picture the output is an audio file, and an audio file wants the
    // codec for its own container. videoAudioTrackArgs would put aac in an mp3.
    args.push(...(hasVideo
      ? videoAudioTrackArgs(format)
      : audioFileArgs(format, compression)));
  } else {
    args.push('-an');
  }

  args.push('-t', fixed(span.duration));
  // Inside the built argv rather than added by whatever runs it, so the command
  // the tests read is the command that runs.
  args.push('-progress', 'pipe:1', '-nostats', output);
  return args;
}

// V4.10. Windows will not start a process whose command line is longer than
// 32,767 characters, and the filter graph is one argument of it. A picture
// that moves is said in expressions of t, every number of its move once for
// each stretch between two moments, so a few clips eased through a slide can
// reach that. Past this length the graph goes to ffmpeg in a file instead,
// which it reads with the same parser.
const GRAPH_ARG_MAX = 24000;

/**
 * The argv with its filter graph taken out into `graphFile` when the whole
 * command would be too long: `{ args, graph }`, `graph` being the text to
 * write there, or null when the argv is handed back as it was.
 */
//
// V5.0. There may be several graphs, a track's VFX before the layers' own.
// Then each goes into a file of its own, `files` naming every one with its
// text: the last graph, the layers' own, in `graphFile` as it always was, the
// ones before it in `graphFile` with their number after it.
function spillGraph(args, graphFile, limit = GRAPH_ARG_MAX) {
  const at = args.indexOf('-filter_complex');
  const length = args.reduce((n, a) => n + String(a).length + 3, 0);
  if (at < 0 || length <= limit) return { args, graph: null, files: [] };
  const next = args.slice();
  const places = [];
  next.forEach((a, i) => {
    if (a === '-filter_complex') places.push(i);
  });
  const files = places.map((i, k) => ({
    file: k === places.length - 1 ? graphFile : graphFile + '.' + k,
    text: next[i + 1],
  }));
  places.forEach((i, k) => next.splice(i, 2, '-/filter_complex', files[k].file));
  return { args: next, graph: files[files.length - 1].text, files };
}

/**
 * How big each source's frame is, keyed by path.
 *
 * The layers carry it, because describeMedia probes a file the moment it is
 * opened and the layer keeps what it said. Taking it from there rather than
 * probing again is what keeps the crop meaning one rectangle: the same number
 * reaches the filmstrip, the preview and this.
 *
 * `probe` is the fallback for a layer that has none, which is a project written
 * before Step 11 added the fields. Passed in rather than required, so this
 * module still touches no filesystem.
 */
/**
 * V5.4. The same list with what the export has to know of each video file's
 * colours (`colour`, see colorSpace.js). Asked of the file when the export
 * starts, so a project from before 5.4 needs nothing new in it. A still or a
 * drawn layer is red, green and blue and has nothing to say.
 */
function sourceColours(layers, sizes, probe) {
  const out = { ...sizes };
  const asked = new Set();
  for (const l of layers) {
    // A text, shape or bar is a PNG the window drew: red, green and blue already.
    if (!l || l.type !== 'video' || !l.src || asked.has(l.src) || l.frames || l.kind === 'gen') continue;
    asked.add(l.src);
    const colour = colorSpace.describe(probe(l.src), { still: timeline.isStill(l) });
    if (colour.assume || colour.hdr || colour.convert || colour.rgb) {
      out[l.src] = { ...(out[l.src] || { width: 0, height: 0 }), colour };
    }
  }
  return out;
}

function sourceSizes(layers, probe = null) {
  const sizes = {};
  for (const l of layers) {
    if (!l.src || sizes[l.src]) continue;
    if (l.sourceWidth > 0 && l.sourceHeight > 0) {
      sizes[l.src] = { width: l.sourceWidth, height: l.sourceHeight };
    } else if (probe) {
      const info = probe(l.src) || {};
      sizes[l.src] = { width: info.width || 0, height: info.height || 0 };
    }
  }
  return sizes;
}

/**
 * Renders the timeline to a file. The composite half of trimmer.trim(), and
 * deliberately shaped like it: same arguments in the same order, same progress
 * callback, same cancel token, same thrown Error on a bad exit.
 *
 * The tail here comes from stderr, not stdout. ffmpeg writes its diagnostics to
 * stderr and its -progress blocks to stdout, and a filter graph that will not
 * build says so in one long paragraph on the first of those. Reading the wrong
 * stream is how a failed render reports nothing but an exit code.
 */
async function render({
  layers = [],
  project,
  trim = null,
  output,
  format = 'mp4',
  compression = null,
  sources = {},
  encoder = 'cpu',
}, onProgress, cancelToken) {
  const ffmpeg = toolPaths.findFfmpeg();
  if (!ffmpeg) throw new Error('ffmpeg.exe was not found alongside the app.');

  const live = layers.filter((l) => l.enabled && l.src && l.duration > 0);
  if (!live.length) throw new Error('There is nothing on the timeline to write.');

  const out = path.resolve(output);
  // Writing over a file the graph is reading from truncates it before ffmpeg
  // has finished with it, which loses the source rather than producing a bad
  // export. Cheaper to refuse than to explain afterwards.
  if (live.some((l) => path.resolve(l.src).toLowerCase() === out.toLowerCase())) {
    throw new Error('Pick a destination that is not one of the files on the timeline.');
  }

  const span = outputSpan(live, trim);
  if (span.duration < MIN_SPAN) throw new Error('The selected range is empty.');

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // V4.13. What can be left out before the selection. Anything going wrong
  // in working that out means the long way, which is always right.
  let window = null;
  try {
    window = exportWindow.plan({
      layers: live, span, fps: Math.max(1, Number(project && project.fps) || 30), probe: exportWindow.probeFrames,
    });
  } catch {
    window = null;
  }
  // V5.4. An HDR source's table, written beside the graph for as long as the
  // export runs (colorSpace.js). One file for each of HLG and PQ, whatever
  // number of clips are in it.
  // V5.7.1. In the app's own temp folder (tempFiles.js), and every one of them
  // is listed for the finally below before it is written, so a write that
  // fails halfway, a graph that cannot be built, an error or a cancel all
  // leave nothing behind. Until 5.7.1 they were written before the try began.
  const lutFiles = [];
  const graphFiles = [];
  let result;
  try {
    const withLuts = { ...sources };
    for (const [src, source] of Object.entries(sources)) {
      const hdr = source && source.colour && source.colour.hdr;
      if (!hdr) continue;
      let made = lutFiles.find((f) => f.kind === hdr);
      if (!made) {
        made = { kind: hdr, file: tempFiles.file(String(hdr).toLowerCase().replace(/[^a-z0-9]/g, '') || 'hdr', '.cube') };
        lutFiles.push(made);
        fs.writeFileSync(made.file, colorSpace.hdrCube(hdr));
      }
      withLuts[src] = { ...source, colour: { ...source.colour, lut: made.file } };
    }
    const built = buildComposeArgs({
      layers, project, trim, output: out, format, compression, sources: withLuts, encoder, window,
    });
    // V4.10. A graph too long for a command line is read from a file.
    const { args, graph, files } = spillGraph(built, tempFiles.file('graph', '.txt'));
    if (graph !== null) {
      graphFiles.push(...files);
      for (const g of files) fs.writeFileSync(g.file, g.text);
    }

    const reader = progress.ffmpegProgress(span.duration);
    try {
      result = await runProcess(ffmpeg, args, (line) => {
        const update = reader.line(line);
        if (update && onProgress) onProgress(update.frac, update.text);
      }, cancelToken);
    } catch (e) {
      // The same answer the trim gives, from the same function, because a render
      // cancelled two minutes in leaves a far bigger piece of a file than a trim
      // ever does and it is no more finished for that.
      if (e instanceof ProcessCancelledError) discardPartial(out);
      throw e;
    }
  } finally {
    // Still held is the one way one stays: the start-up sweep takes it later.
    for (const g of [...graphFiles, ...lutFiles]) tempFiles.remove(g.file);
  }

  if (result.exitCode !== 0) {
    const detail = result.stderrTail.length
      ? result.stderrTail.join('\n')
      : 'exit code ' + result.exitCode;
    throw new Error('ffmpeg failed:\n' + detail);
  }
  if (onProgress) onProgress(1.0, 'Saved.');
  return out;
}

/**
 * V5.8. The enabled sounds that name a sound track their file does not have:
 * a file put back under the same name with fewer tracks than it had. Asked
 * before the export starts, because what ffmpeg says of it ("Stream specifier
 * ':a:1' in filtergraph description ... matches no streams") names neither
 * the clip nor the cure. `probe` is trimmer.probeMedia. Only a later track is
 * asked about; the first is read as it always was.
 */
function missingSoundTracks(layers, probe) {
  const counts = new Map();
  const missing = [];
  for (const l of layers || []) {
    if (!l || l.type !== 'audio' || !l.enabled || !l.src || !(l.duration > 0)) continue;
    const track = timeline.audioStreamOf(l);
    if (!track) continue;
    if (!counts.has(l.src)) {
      const info = probe(l.src) || {};
      counts.set(l.src, Array.isArray(info.audioStreams) ? info.audioStreams.length : 0);
    }
    if (track >= counts.get(l.src)) missing.push({ id: l.id, name: l.name || path.basename(l.src), track });
  }
  return missing;
}

module.exports = {
  buildComposeArgs, outputSpan, enableExpr, sourceSizes, sourceColours, render, spillGraph, GRAPH_ARG_MAX, tempoFilters, windowSkip,
  missingSoundTracks,
  piecewise, PIECEWISE_CHAIN,
};
