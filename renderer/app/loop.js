'use strict';

// V5.6. The Loop Editor: the window Loop... on a video track's right click
// menu opens.
//
// The user: "I am planning to implement a "Loop" feature for Video tracks
// (right click "Loop..." opens a window where you can select a startframe or
// endframe, min loop duration ...). Lets say I select a startframe (or if
// none is set, take the tracks 1st frame), then press "find best looping
// frame", it checks every frame from startframe + min_loop_duration onwards
// to find the best matching frame to end on and presents that to the user as
// suggested loop end frame."
//
// The layout is theirs, top to bottom: the settings (how many of a frame's
// pixels have to match, how far off a pixel's colour may be and still match,
// and whether the end frame is the one set and the start the one looked
// for), the track's picture at the white handle with Play under it, the four
// moments as boxes with the minimum loop length under them, the track as a
// timeline of its own with a handle for each moment and one for the minimum
// (green start, red end, white now, blue search range, and an orange one with
// its number for each frame found), the search button that becomes a progress
// bar and then says how many it found, the found frames as cards, and at the
// bottom Cancel, Cut original or Copy from original, and Confirm.
//
// Their answers: "the source track but with crop applied is the track that
// should be shown as timeline/preview"; "A suggested frame is chosen by
// clicking on it. Then its borders turn green, the number and its matching
// timeline handle turn yellow"; the search range "is how the user can limit
// what part of the track should be included to search for matching frames";
// the minimum loop length runs from 1.0 s to the room between the set frame
// and the search range; a crossfade suggestion is left out "for now".
//
// The search itself is the main process's (src/loopScan.js) and the sums are
// src/loopFinder.js: this window sets it going, keeps what it measured, and
// picks the suggestions from that, so the requirement, the colour offset and
// the minimum length change the list at once and nothing is decoded again.
//
// Every moment here is a second of the source file, the start of a frame.
// Before a search the frames are counted off by the file's frame rate; where
// a search has been, they are the frames ffmpeg read, each with its own time,
// and what Confirm cuts is cut on those.

const loopModal = el('loopModal');
const loopPool = el('loopPool');
const loopTitle = el('loopTitle');
const loopNeedSlider = el('loopNeedSlider');
const loopNeedBox = el('loopNeedBox');
const loopOffsetSlider = el('loopOffsetSlider');
const loopOffsetBox = el('loopOffsetBox');
const loopFromEnd = el('loopFromEnd');
const loopLevel = el('loopLevel');
const loopLevelHint = el('loopLevelHint');
const loopStage = el('loopStage');
const loopCanvas = el('loopCanvas');
const loopPlayBtn = el('loopPlayBtn');
const loopStartBox = el('loopStartBox');
const loopEndBox = el('loopEndBox');
const loopNowBox = el('loopNowBox');
const loopRangeBox = el('loopRangeBox');
const loopStartNo = el('loopStartNo');
const loopEndNo = el('loopEndNo');
const loopNowNo = el('loopNowNo');
const loopRangeNo = el('loopRangeNo');
const loopLeastSlider = el('loopLeastSlider');
const loopLeastBox = el('loopLeastBox');
const loopLeastRow = el('loopLeastRow');
const loopRangeRow = el('loopRangeRow');
const loopTimeline = el('loopTimeline');
const loopFlags = el('loopFlags');
const loopRuler = el('loopRuler');
const loopStrip = el('loopStrip');
const loopArea = el('loopArea');
const loopOut = el('loopOut');
const loopSpan = el('loopSpan');
const loopHandles = el('loopHandles');
const loopFineHint = el('loopFineHint');
const loopSearchBtn = el('loopSearchBtn');
const loopProgress = el('loopProgress');
const loopProgressFill = el('loopProgressFill');
const loopProgressText = el('loopProgressText');
const loopStopBtn = el('loopStopBtn');
const loopFound = el('loopFound');
const loopFoundText = el('loopFoundText');
const loopRerunBtn = el('loopRerunBtn');
const loopCards = el('loopCards');
const loopModeBox = el('loopMode');
const loopCancelBtn = el('loopCancelBtn');
const loopConfirmBtn = el('loopConfirmBtn');

// The shortest loop, in seconds of the timeline: the user's "from 1.0s".
const LOOP_LEAST = 1;
// The user: "Show up to the highest 10 matching frames by default and remove
// the "max frames to suggest" slider."
const LOOP_MAX = loopFinder.SUGGEST_MOST;
// The user: "Set the default matching pixel requirement down to 1% since it
// scans every frame for matching pixels anways and only shows the highest
// within the area."
const LOOP_NEED_DEFAULT = 1;
// The user: "below "Matching pixel requirement" add a new slider "Per pixel
// color offset" ranging from 0-100% ... (default at 5%)".
const LOOP_OFFSET_DEFAULT = loopFinder.OFFSET_DEFAULT;
// The user: "5 frames should fit into one row at the windows default width.
// Add a scroll bar below if more than 5 are matching." A card is a fifth of
// the row, and never narrower than its lines of text need.
const LOOP_CARDS_ACROSS = 5;
const LOOP_CARD_LEAST = 150;
// The row's own padding and the gap between two cards, as style.css has them,
// and what a card's border and padding take of its width.
const LOOP_CARDS_PAD = 8;
const LOOP_CARDS_GAP = 8;
const LOOP_CARD_EDGE = 20;
// A search shows its bar for at least this long, in milliseconds. One over
// frames it still holds is done in a twentieth of a second, and a press on
// Rerun search that changes nothing to see "feels like ... did nothing".
const LOOP_SEARCH_SHOWN = 400;
// The user: "Let the window be scrollable so that the preview takes up to 80%
// window width, as well as the settings." The picture and the settings take
// this share of the window's width, and the window scrolls for the rest. A
// tall picture is held to this share of the screen's height, or a track
// cropped upright would be several screens long.
const LOOP_STAGE_SHARE = 0.8;
const LOOP_STAGE_TALL = 0.6;
// The timeline's room either side, so a handle at an end is not cut off.
const LOOP_PAD = 10;
// A found frame's picture on its card.
const LOOP_CARD_HEIGHT = 84;

// The open window's state, null while it is closed.
let loopS = null;

/** The window open as a conflict confirmPopoutConflict can name. */
function loopWindowConflict() {
  if (loopModal.hidden) return null;
  return {
    message: t('The Loop Editor is open. Going on closes it and discards what it has found.'),
    close: cancelLoop,
  };
}

/** Whether the Loop Editor is open on a track. */
function loopOpenOn(layerId) {
  return !loopModal.hidden && !!loopS && loopS.layerId === layerId;
}

/** What of a track the window is built on: a change to any of it closes the window. */
function loopFacts(layer) {
  const source = { width: layer.sourceWidth, height: layer.sourceHeight };
  const placed = source.width > 1 && source.height > 1
    ? layerGeometry.placementAt(layer, 0, source, projectFrame())
    : null;
  const r = placed && placed.src;
  const whole = !r || (r.x === 0 && r.y === 0 && r.width >= source.width - 1 && r.height >= source.height - 1);
  return {
    src: layer.src,
    speed: timelineModel.speedOf(layer),
    clipFrom: layer.sourceIn,
    clipTo: layer.sourceIn + layer.duration * timelineModel.speedOf(layer),
    crop: whole ? null : { x: r.x, y: r.y, width: r.width, height: r.height },
    srcW: source.width,
    srcH: source.height,
  };
}

/** A moment as the boxes show it: minutes, seconds and thousandths of the track's own time on the timeline. */
function loopClock(seconds) {
  const v = Math.max(0, seconds);
  const m = Math.floor(v / 60);
  return m + ':' + (v - m * 60).toFixed(3).padStart(6, '0');
}

/** A source second as the track's own time on the timeline. */
function loopLocal(at) {
  return (at - loopS.clipFrom) / loopS.speed;
}

/**
 * The number of the frame at a source second, the track's first being 1.
 * Counted in whole frames from the track's start, so the first frame a
 * search read is 1 as well when the track starts part of the way into it.
 */
function loopFrameNo(at) {
  return Math.floor((at - loopS.clipFrom) * loopS.fps + 1e-3) + 1;
}

/** The start of the track's last frame. */
function loopLastFrame() {
  const s = loopS;
  const f = s.found;
  const nominal = s.clipFrom + (s.frames - 1) / s.fps;
  // Where a search reached the track's end, the last frame it read.
  if (f && f.times.length && f.times[f.times.length - 1] > nominal - s.fd / 2) return f.times[f.times.length - 1];
  return nominal;
}

/**
 * The start of the frame a source second lies in: one of the frames a search
 * read where it read that far, and otherwise counted off by the frame rate.
 */
function loopSnap(at) {
  const s = loopS;
  const f = s.found;
  if (f && f.times.length) {
    const last = f.times.length - 1;
    if (at >= f.times[0] - 1e-7 && at < f.times[last] + loopFinder.frameSpan(f.times, last)) {
      return f.times[loopFinder.frameAt(f.times, at)];
    }
  }
  const n = Math.max(0, Math.min(s.frames - 1, Math.floor((at - s.clipFrom) * s.fps + 1e-6)));
  return s.clipFrom + n / s.fps;
}

/** How long the frame at a source second is shown. */
function loopFrameSpan(at) {
  const s = loopS;
  const f = s.found;
  if (f && f.times.length) {
    const i = loopFinder.frameAt(f.times, at + 1e-6);
    if (Math.abs(f.times[i] - at) < 1e-6) return loopFinder.frameSpan(f.times, i) || s.fd;
  }
  return s.fd;
}

/** The frame set by the user, start or end by the tick, and the one looked for. */
function loopSetKey() {
  return loopS.fromEnd ? 'endAt' : 'startAt';
}
function loopFoundKey() {
  return loopS.fromEnd ? 'startAt' : 'endAt';
}

/**
 * How long a loop from the set frame can be at most, in seconds of the
 * timeline: to the track's end, or back to its start with the tick. What
 * the Minimum loop length runs up to. It was the room up to the search
 * range, until the user let the search range go nearer than the minimum:
 * "Let the user drag the search range slider beyong the minimum loop length".
 */
function loopRoom() {
  const s = loopS;
  const set = s[loopSetKey()];
  if (set === null) return 0;
  const span = s.fromEnd ? set + s.fd - s.clipFrom : loopLastFrame() + s.fd - set;
  return Math.max(0, span / s.speed);
}

/**
 * The frame nearest to `from` that is at least `gap` source seconds from it,
 * later for a `dir` of 1 and earlier for -1, and the track's last or first
 * frame where the track ends sooner.
 */
function loopApart(from, gap, dir) {
  const s = loopS;
  const first = s.clipFrom;
  const last = loopLastFrame();
  let to = loopSnap(Math.min(last, Math.max(first, from + dir * gap)));
  // Snapped onto the frame just short of it: the next one.
  if (dir > 0 && to - from < gap - 1e-6 && to < last - 1e-6) to = loopSnap(to + loopFrameSpan(to) * 1.5);
  if (dir < 0 && from - to < gap - 1e-6 && to > first + 1e-6) to = loopSnap(to - s.fd / 2);
  return to;
}

/**
 * Where the minimum loop length reaches from the set frame: the frame the
 * shortest loop allowed ends on, or with the tick starts on, which is where
 * the first suggestion can stand. Null where the track ends before a loop
 * that long does.
 */
function loopLeastAt() {
  const s = loopS;
  const set = s[loopSetKey()];
  if (set === null) return null;
  const gap = s.least * s.speed;
  const dir = s.fromEnd ? -1 : 1;
  // A loop takes its last frame's own time as well, so the frame is one
  // frame's time nearer than the length.
  const at = loopApart(set, Math.max(0, gap - s.fd), dir);
  if (Math.abs(at - set) + s.fd < gap - 1e-6) return null;
  return at;
}

/**
 * Where the search range stands by the minimum loop length: 'out' further
 * from the set frame than it reaches, as it should be, 'on' right on it, and
 * 'in' nearer than it, where no loop fits.
 */
function loopRangeBy() {
  const s = loopS;
  const bar = loopLeastAt();
  if (bar === null || s.rangeAt === null) return 'in';
  const past = s.fromEnd ? bar - s.rangeAt : s.rangeAt - bar;
  if (past > 1e-6) return 'out';
  return past < -1e-6 ? 'in' : 'on';
}

/** The longest the Minimum loop length can be set to, in tenths of a second as its slider goes. */
function loopLeastMost() {
  return Math.max(LOOP_LEAST, Math.floor(loopRoom() * 10 + 1e-6) / 10);
}

/** The minimum loop length set, in seconds of the timeline, to the tenth and within its range. */
function setLoopLeast(seconds) {
  const s = loopS;
  const to = Math.min(loopLeastMost(), Math.max(LOOP_LEAST, Math.round(seconds * 10) / 10));
  if (to === s.least) return;
  s.least = to;
  refreshLoopList(null);
}

/** Whether a loop fits at all between the set frame and the search range. */
function loopCanSearch() {
  return loopRangeBy() !== 'in';
}

/**
 * The Loop Editor for a video track. The same one already open is brought
 * forward; open on another track, it asks first.
 */
function openLoop(layerId) {
  const layer = timelineModel.layerById(layers, layerId);
  if (!timelineModel.loopable(layer) || busy || !timelineDriving() || !modeAllows('loopEditor')) return;
  if (!loopModal.hidden) {
    if (loopOpenOn(layerId)) {
      focusPopOut(loopModal);
      return;
    }
    confirmPopoutConflict([loopWindowConflict()], () => openLoop(layerId));
    return;
  }
  selectLayer(layer.id);
  const facts = loopFacts(layer);
  const fps = layer.sourceFps > 0 ? layer.sourceFps : (projectFrame().fps || 30);
  const frames = Math.max(1, Math.floor((facts.clipTo - facts.clipFrom) * fps + 1e-6));
  loopS = {
    layerId,
    sig: JSON.stringify(facts),
    ...facts,
    cropW: facts.crop ? facts.crop.width : (facts.srcW || 16),
    cropH: facts.crop ? facts.crop.height : (facts.srcH || 9),
    // The Comparison Fidelity levels this track has, and the one chosen.
    levels: [],
    level: loopFinder.LEVEL_DEFAULT,
    sourceDuration: layer.sourceDuration,
    fps,
    fd: 1 / fps,
    frames,
    fromEnd: false,
    need: LOOP_NEED_DEFAULT,
    offset: LOOP_OFFSET_DEFAULT,
    least: LOOP_LEAST,
    startAt: facts.clipFrom,
    endAt: null,
    nowAt: facts.clipFrom,
    rangeAt: facts.clipFrom + (frames - 1) / fps,
    // What the last search measured, kept for as long as the window is
    // open; `listed` while the suggestions are of the frames now set.
    found: null,
    listed: false,
    searching: false,
    token: 0,
    note: '',
    list: [],
    // The chosen suggestion's frame, or 'hand' for a frame set by hand.
    pick: null,
    mode: 'copy',
    held: 'now',
    a: null,
    b: null,
    thumb: null,
    active: null,
    playing: '',
    loop: null,
    want: facts.clipFrom,
    strip: null,
    pictures: 0,
    showing: new Map(),
  };
  const s = loopS;
  // The user: "the selectable compare-quality options must be limited be the
  // source tracks quality itself". The level used last, or where this track
  // does not have it, the finest it has below that.
  s.levels = loopFinder.levelsFor(s.cropW, s.cropH);
  s.level = loopFinder.levelAmong(s.levels, loopLevelSaved()).id;
  buildLoopLevels();
  // The playhead's frame when it is on the track, so the window opens on
  // what the preview was showing.
  if (compositeAt >= layer.start && compositeAt < timelineModel.endOf(layer)) {
    s.nowAt = loopSnap(timelineModel.sourceTimeFor(layer, compositeAt));
  }
  loopTitle.textContent = editorTitle(t('Loop Editor'), layer);
  showLoopFineHint(1);
  loopCards.textContent = '';
  loopModal.hidden = false;
  makeLoopDecoders();
  showLoop(null);
  popOut(loopModal, 'loop', {
    title: loopTitle.textContent,
    cancel: cancelLoop,
    relayout: fitLoopWindow,
    preview: watchLoopTrack,
    noDock: true,
  }, true);
  fitLoopWindow();
  loadLoopStrip();
}

/** The three decoders: two that take turns playing a loop, and one for the cards' pictures. */
function makeLoopDecoders() {
  const s = loopS;
  const make = () => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    loopPool.appendChild(v);
    return v;
  };
  s.a = make();
  s.b = make();
  s.thumb = make();
  s.active = s.a;
  for (const v of [s.a, s.b]) {
    v.addEventListener('loadeddata', () => loopPump(v));
    v.addEventListener('seeked', () => loopPump(v));
    v.addEventListener('ended', () => loopEnded(v));
    if (typeof v.requestVideoFrameCallback === 'function') {
      const onPicture = (_now, meta) => {
        if (loopS !== s) return;
        loopPicture(v, meta);
        v.requestVideoFrameCallback(onPicture);
      };
      v.requestVideoFrameCallback(onPicture);
    }
  }
  window.lwclipper.fileUrl(s.src).then((url) => {
    if (loopS !== s) return;
    for (const v of [s.a, s.b, s.thumb]) v.src = url;
  });
}

function dropLoopDecoders(s) {
  for (const v of [s.a, s.b, s.thumb]) {
    if (!v) continue;
    try {
      v.pause();
      v.removeAttribute('src');
      v.load();
    } catch {
      // Already gone.
    }
    v.remove();
  }
}

function closeLoop() {
  if (loopModal.hidden) return;
  const s = loopS;
  loopS = null;
  if (s) {
    if (s.searching && window.lwclipper.loopStop) window.lwclipper.loopStop();
    dropLoopDecoders(s);
  }
  if (window.lwclipper.loopRelease) window.lwclipper.loopRelease();
  popIn(loopModal);
  loopModal.hidden = true;
  loopCards.textContent = '';
}

function cancelLoop() {
  closeLoop();
}

/**
 * POPOUT_FPS times a second while the window is open: a track gone from
 * under it, or cut, sped up or cropped another way, takes the window with
 * it, since everything it found was of the track as it was.
 */
function watchLoopTrack() {
  const s = loopS;
  if (loopModal.hidden || !s) return;
  const live = timelineModel.layerById(layers, s.layerId);
  if (!live || !timelineModel.loopable(live) || JSON.stringify(loopFacts(live)) !== s.sig) cancelLoop();
}

// ---- the picture ----

/** The decoder's picture onto the window's canvas, through the track's crop. */
function drawLoopPicture(v, canvas) {
  const s = loopS;
  if (!s || !v || !(v.videoWidth > 0) || v.readyState < 2) return false;
  const kx = s.srcW > 0 ? v.videoWidth / s.srcW : 1;
  const ky = s.srcH > 0 ? v.videoHeight / s.srcH : 1;
  const c = s.crop || { x: 0, y: 0, width: s.srcW || v.videoWidth, height: s.srcH || v.videoHeight };
  const ctx = canvas.getContext('2d');
  ctx.drawImage(v, c.x * kx, c.y * ky, c.width * kx, c.height * ky, 0, 0, canvas.width, canvas.height);
  return true;
}

/**
 * The frame at the white handle shown, while nothing plays. One seek at a
 * time: a decoder asked for another frame while it is still fetching one is
 * asked again when that one has landed, never in the middle.
 */
function showLoopFrame() {
  const s = loopS;
  if (!s || s.playing) return;
  // The middle of the frame, so the decoder cannot land on the one before.
  s.want = Math.min(s.nowAt + loopFrameSpan(s.nowAt) / 2, Math.max(s.clipFrom, s.clipTo - 0.001));
  loopPump(s.a);
}

function loopPump(v) {
  const s = loopS;
  if (!s || v !== s.a || s.playing || v.readyState < 1 || v.seeking) return;
  if (Math.abs(v.currentTime - s.want) > 1e-4) {
    v.currentTime = s.want;
    return;
  }
  drawLoopPicture(v, loopCanvas);
}

/** A decoder has a new picture: while it is the one playing, the window follows it. */
function loopPicture(v, meta) {
  const s = loopS;
  if (!s) return;
  if (!s.playing) {
    if (v === s.a && !v.seeking) drawLoopPicture(v, loopCanvas);
    return;
  }
  const at = meta && Number.isFinite(meta.mediaTime) ? meta.mediaTime : v.currentTime;
  // The frame each decoder is showing, for the bridge to take over from.
  s.showing.set(v, at);
  if (v !== s.active) return;
  if (s.playing === 'loop') {
    const L = s.loop;
    if (L.phase !== 'run') return;
    // Nothing older than the last kept picture the bridge showed.
    if (at < L.floor) return;
    if (at > L.last + s.fd / 4) {
      // The frame after the loop's last: the loop's first again instead.
      bridgeLoop(v === s.a ? s.b : s.a, v);
      return;
    }
    L.floor = -Infinity;
  } else if (at >= s.clipTo - 1e-4) {
    stopLoopPlay();
    return;
  }
  drawLoopPicture(v, loopCanvas);
  s.nowAt = Math.max(s.clipFrom, Math.min(at, loopLastFrame()));
  showLoopNow();
}

function loopEnded(v) {
  const s = loopS;
  if (!s || v !== s.active) return;
  if (s.playing === 'loop' && s.loop.phase === 'run') bridgeLoop(v === s.a ? s.b : s.a, v);
  else if (s.playing === 'play') stopLoopPlay();
}

/** How fast the decoders play: the track's own speed, within what Chromium plays. */
function loopRate() {
  return Math.min(16, Math.max(0.0625, loopS.speed));
}

/** Play from the white handle to the track's end. */
function startLoopPlay() {
  const s = loopS;
  if (!s || !s.a || s.a.readyState < 1) return;
  stopLoopPlay();
  if (s.nowAt >= loopLastFrame() - 1e-6) s.nowAt = s.clipFrom;
  s.playing = 'play';
  s.active = s.a;
  s.a.currentTime = s.nowAt + s.fd / 4;
  s.a.playbackRate = loopRate();
  s.a.play().catch(() => {});
  showLoopPlaying();
}

// ---- a loop played round ----
//
// What Play Loop is for is the jump from the loop's last frame back to its
// first, so that jump has to be shown as the exported file will have it:
// the last frame for its own time, then the first. A decoder cannot do
// that. Seeked back it stands still for the length of the seek; and a second
// decoder waiting on the first frame, set playing at the jump, shows that
// frame for a quarter of a second before its pictures come and then leaves
// out the ones it missed (measured: 250 ms, six frames at 30 a second).
//
// So the jump is bridged. Before the loop plays, its first frames are read
// one by one and kept as pictures. At the jump those are shown by the
// clock, each for its own time, while the other decoder is set playing from
// the first frame and its speed is bent until it is where the clock is. When
// the kept pictures run out it is in step and takes over; the decoder that
// played goes back to the first frame and waits its turn.

// How long the kept pictures carry the loop at the jump, in seconds of the
// clock: a little more than a decoder takes to get going.
const LOOP_BRIDGE_SECONDS = 0.45;
// And the most of them there are, however fast the track runs.
const LOOP_BRIDGE_MOST = 45;
// How hard the coming decoder's speed is bent toward the clock, and how far.
const LOOP_BEND = { gain: 4, most: 0.5 };

/**
 * A loop played round until it is stopped: from the start of the frame at
 * source second `from` to the end of the frame that starts at `last`.
 * `frame` is the found frame whose card asked for it.
 */
async function playLoopRound(from, last, frame) {
  const s = loopS;
  if (!s || !s.a || s.a.readyState < 1 || !(last > from)) return;
  stopLoopPlay();
  const L = {
    from, last, frame, phase: 'keep', kept: [], seamAt: 0, shown: -1, floor: -Infinity, coming: null, bent: 0,
  };
  s.playing = 'loop';
  s.loop = L;
  s.active = s.a;
  showLoopPlaying();
  // The decoder that plays first, onto the first frame meanwhile.
  s.a.currentTime = from + s.fd / 4;
  // The loop's first frames, read one by one and kept.
  const count = Math.max(2, Math.min(LOOP_BRIDGE_MOST, Math.ceil(LOOP_BRIDGE_SECONDS * loopRate() * s.fps)));
  let at = from;
  for (let k = 0; k < count && at < last - 1e-6; k++) {
    const span = loopFrameSpan(at);
    await loopSeekTo(s.b, at + span / 2);
    if (loopS !== s || s.loop !== L) return;
    if (!drawLoopPicture(s.b, loopCanvas)) break;
    const copy = new OffscreenCanvas(loopCanvas.width, loopCanvas.height);
    copy.getContext('2d').drawImage(loopCanvas, 0, 0);
    L.kept.push({ at, picture: copy });
    s.nowAt = at;
    showLoopNow();
    at = loopSnap(at + span * 1.5);
  }
  if (L.kept.length < 2) {
    stopLoopPlay();
    return;
  }
  await loopSeekTo(s.a, from + s.fd / 4);
  if (loopS !== s || s.loop !== L) return;
  bridgeLoop(s.a, s.b);
}

/**
 * The jump back, and the loop's first start: the kept pictures are shown by
 * the clock from now, `coming` is set playing from the loop's first frame to
 * take over when they run out, and `leaving` goes back to the first frame.
 */
function bridgeLoop(coming, leaving) {
  const s = loopS;
  const L = s.loop;
  L.phase = 'bridge';
  L.seamAt = performance.now();
  L.shown = -1;
  L.coming = coming;
  L.bent = 0;
  coming.playbackRate = loopRate();
  coming.play().catch(() => {});
  leaving.pause();
  // After the pause has settled: a seek in the same moment as a pause is
  // the one that can get stuck.
  setTimeout(() => {
    if (loopS !== s || s.loop !== L || L.coming === leaving) return;
    leaving.currentTime = L.from + s.fd / 4;
  }, 80);
  loopBridgeStep();
}

/** One screen frame of the bridge: the kept picture the clock is on, and the coming decoder bent toward it. */
function loopBridgeStep() {
  const s = loopS;
  const L = s && s.loop;
  if (!L || s.playing !== 'loop' || L.phase !== 'bridge') return;
  const rate = loopRate();
  // How far into the loop the clock is, in seconds of the source.
  const into = ((performance.now() - L.seamAt) / 1000) * rate;
  const v = L.coming;
  // Ahead of the clock it is slowed, behind it hurried.
  const drift = v.currentTime - (L.from + into);
  const by = Math.round(Math.max(-LOOP_BEND.most, Math.min(LOOP_BEND.most, (-drift * LOOP_BEND.gain) / rate)) * 100) / 100;
  if (by !== L.bent) {
    L.bent = by;
    v.playbackRate = Math.min(16, Math.max(0.0625, rate * (1 + by)));
  }
  let k = L.kept.length;
  for (let i = 0; i < L.kept.length; i++) {
    const span = i + 1 < L.kept.length ? L.kept[i + 1].at - L.kept[i].at : loopFrameSpan(L.kept[i].at);
    if (L.from + into < L.kept[i].at + span - 1e-6) {
      k = i;
      break;
    }
  }
  if (k >= L.kept.length) {
    // The kept pictures have run out: the decoder goes on from here, at the
    // track's own speed again, with nothing shown that is older than they were.
    const lastKept = L.kept[L.kept.length - 1];
    L.phase = 'run';
    L.floor = lastKept.at + loopFrameSpan(lastKept.at) / 2;
    s.active = v;
    v.playbackRate = rate;
    // The frame it is showing this moment, when that is the next one: it
    // came up while the kept pictures still had the canvas, and would
    // otherwise be left out.
    const showing = s.showing.get(v);
    if (showing >= L.floor && showing <= L.last + s.fd / 4 && drawLoopPicture(v, loopCanvas)) {
      L.floor = -Infinity;
      s.nowAt = Math.min(showing, loopLastFrame());
      showLoopNow();
    }
    return;
  }
  if (k !== L.shown) {
    L.shown = k;
    const ctx = loopCanvas.getContext('2d');
    ctx.drawImage(L.kept[k].picture, 0, 0, loopCanvas.width, loopCanvas.height);
    s.nowAt = L.kept[k].at;
    showLoopNow();
  }
  hostWindowOf(loopCanvas).requestAnimationFrame(loopBridgeStep);
}

function stopLoopPlay() {
  const s = loopS;
  if (!s || !s.playing) return;
  s.playing = '';
  s.loop = null;
  s.a.pause();
  s.b.pause();
  s.a.playbackRate = loopRate();
  s.b.playbackRate = loopRate();
  s.active = s.a;
  s.nowAt = loopSnap(s.nowAt);
  showLoopPlaying();
  showLoop(null);
  // A moment for the pause to settle before the seek, as at the jump.
  setTimeout(() => {
    if (loopS === s && !s.playing) showLoopFrame();
  }, 80);
}

/** The Play buttons brought to what is playing. */
function showLoopPlaying() {
  const s = loopS;
  loopPlayBtn.textContent = s.playing ? t('Pause') : t('Play');
  for (const b of loopCards.querySelectorAll('.loop-card__play')) {
    const mine = s.playing === 'loop' && s.loop && Number(b.dataset.frame) === s.loop.frame;
    b.textContent = mine ? t('Stop Loop') : t('Play Loop');
    b.classList.toggle('btn--active', !!mine);
  }
}

// ---- the window brought to its state ----

/** The white handle and its box only, which is all that moves while it plays. */
function showLoopNow() {
  const s = loopS;
  if (hostWindowOf(loopNowBox).document.activeElement !== loopNowBox) loopNowBox.value = loopClock(loopLocal(s.nowAt));
  loopNowNo.textContent = '#' + loopFrameNo(s.nowAt);
  placeLoopHandle(loopHandles.querySelector('[data-handle="now"]'), s.nowAt);
}

/** Every control brought to the state. `except` is a box being typed in. */
function showLoop(except) {
  const s = loopS;
  if (!s) return;
  const put = (box, text) => {
    if (except !== box) box.value = text;
  };
  showLoopLevel();
  loopNeedSlider.value = String(s.need);
  put(loopNeedBox, String(s.need));
  loopOffsetSlider.value = String(s.offset);
  put(loopOffsetBox, String(s.offset));
  loopFromEnd.checked = s.fromEnd;

  const mark = (at, box, no) => {
    put(box, at === null ? '' : loopClock(loopLocal(at)));
    no.textContent = at === null ? '' : '#' + loopFrameNo(at);
  };
  mark(s.startAt, loopStartBox, loopStartNo);
  mark(s.endAt, loopEndBox, loopEndNo);
  mark(s.nowAt, loopNowBox, loopNowNo);
  mark(s.rangeAt, loopRangeBox, loopRangeNo);

  // The minimum loop length: from a second to the room there is, in tenths.
  const most = loopLeastMost();
  if (s.least > most) s.least = most;
  loopLeastSlider.min = String(LOOP_LEAST * 10);
  loopLeastSlider.max = String(Math.round(most * 10));
  loopLeastSlider.value = String(Math.round(s.least * 10));
  loopLeastSlider.disabled = most <= LOOP_LEAST;
  loopLeastBox.disabled = most <= LOOP_LEAST;
  put(loopLeastBox, s.least.toFixed(1));
  // The user: "if the slider drag or editbox goes onto/below that treshold,
  // highlight the min length row in red as well as the search range length
  // row until thats fixed". Both rows red while the search range is on the
  // minimum loop length or nearer than it.
  const tight = loopRangeBy() !== 'out';
  const why = tight ? t('Search until is on or inside the minimum loop length. Move it further out or lower the minimum loop length') : '';
  for (const row of [loopLeastRow, loopRangeRow]) {
    row.classList.toggle('loop-warn', tight);
    row.title = why;
  }

  // The search: the button, the bar while it runs, or what it found.
  const can = loopCanSearch();
  loopSearchBtn.hidden = s.searching || s.listed;
  loopSearchBtn.disabled = !can;
  loopSearchBtn.title = can ? '' : t('Search until is nearer to the set frame than the minimum loop length, so no loop fits.');
  loopProgress.hidden = !s.searching;
  loopFound.hidden = s.searching || !s.listed;
  if (s.listed) {
    loopFoundText.textContent = s.list.length
      ? t('Found frames within search area: {n}', { n: s.list.length })
      : t('Found frames within search area: 0. No frame matches by {n}% or more.', { n: s.need });
  }
  loopRerunBtn.disabled = !can;
  if (s.note && !s.searching && !s.listed) {
    loopFound.hidden = false;
    loopFoundText.textContent = s.note;
  }

  for (const card of loopCards.querySelectorAll('.loop-card')) {
    card.classList.toggle('loop-card--chosen', Number(card.dataset.frame) === s.pick);
  }
  loopCards.classList.toggle('loop-cards--waiting', s.searching);
  const ready = !!loopResult();
  for (const b of loopModeBox.querySelectorAll('button')) {
    b.classList.toggle('btn--active', b.dataset.mode === s.mode);
    b.disabled = !ready;
  }
  loopConfirmBtn.disabled = !ready;
  showLoopPlaying();
  drawLoopTimeline();
}

// ---- the timeline ----

/** Where a source second is across the timeline, in its own pixels. */
function loopX(at) {
  const s = loopS;
  const wide = Math.max(1, loopTimeline.clientWidth - 2 * LOOP_PAD);
  return LOOP_PAD + ((at - s.clipFrom) / Math.max(1e-6, s.clipTo - s.clipFrom)) * wide;
}

/** The source second under a pointer. */
function loopAtPointer(evt) {
  const s = loopS;
  const box = loopTimeline.getBoundingClientRect();
  const wide = Math.max(1, box.width - 2 * LOOP_PAD);
  const share = Math.min(1, Math.max(0, (evt.clientX - box.left - LOOP_PAD) / wide));
  return s.clipFrom + share * (s.clipTo - s.clipFrom);
}

function placeLoopHandle(node, at) {
  if (!node) return;
  node.hidden = at === null;
  if (at !== null) node.style.left = loopX(at) + 'px';
}

/** A step for the ruler's labels that keeps them apart. */
function loopRulerStep(seconds, wide) {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  for (const step of steps) {
    if ((step / Math.max(seconds, 1e-6)) * wide >= 64) return step;
  }
  return steps[steps.length - 1];
}

function drawLoopTimeline() {
  const s = loopS;
  if (!s) return;
  const win = hostWindowOf(loopTimeline);
  const ratio = Math.min(2, win.devicePixelRatio || 1);
  const wide = loopTimeline.clientWidth;
  if (!(wide > 2 * LOOP_PAD + 10)) return;
  const inner = wide - 2 * LOOP_PAD;
  const seconds = (s.clipTo - s.clipFrom) / s.speed;

  // The ruler: the track's own seconds.
  const rh = loopRuler.clientHeight || 20;
  loopRuler.width = Math.round(wide * ratio);
  loopRuler.height = Math.round(rh * ratio);
  const r = loopRuler.getContext('2d');
  r.setTransform(ratio, 0, 0, ratio, 0, 0);
  r.clearRect(0, 0, wide, rh);
  r.fillStyle = '#9a9aa4';
  r.strokeStyle = '#5a5a64';
  r.font = '10px Segoe UI, Arial, sans-serif';
  r.textBaseline = 'top';
  const step = loopRulerStep(seconds, inner);
  r.beginPath();
  for (let k = 0; k * step <= seconds + 1e-6; k++) {
    const x = Math.round(LOOP_PAD + ((k * step) / seconds) * inner) + 0.5;
    r.moveTo(x, rh - 7);
    r.lineTo(x, rh);
    const label = step < 1 ? (k * step).toFixed(1) : loopClock(k * step).replace(/\.000$/, '');
    r.fillText(label, x + 3, 2);
  }
  r.stroke();

  // The track: its thumbnails through its crop, or a plain bar until they are there.
  const sh = loopStrip.clientHeight || 46;
  loopStrip.width = Math.round(wide * ratio);
  loopStrip.height = Math.round(sh * ratio);
  const c = loopStrip.getContext('2d');
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  c.clearRect(0, 0, wide, sh);
  c.fillStyle = '#3b4f78';
  c.fillRect(LOOP_PAD, 0, inner, sh);
  const strip = s.strip;
  if (strip && strip.img && strip.img.naturalWidth > 0) {
    const info = strip.info;
    const tileW = Math.max(8, sh * (s.cropW / s.cropH));
    const count = Math.max(1, Math.ceil(inner / tileW));
    const kx = s.srcW > 0 ? info.tileWidth / s.srcW : 1;
    const ky = s.srcH > 0 ? info.tileHeight / s.srcH : 1;
    const crop = s.crop || { x: 0, y: 0, width: s.srcW, height: s.srcH };
    c.save();
    c.beginPath();
    c.rect(LOOP_PAD, 0, inner, sh);
    c.clip();
    for (let i = 0; i < count; i++) {
      const at = s.clipFrom + ((i + 0.5) / count) * (s.clipTo - s.clipFrom);
      const k = Math.max(0, Math.min(info.tiles - 1, Math.floor((at - info.start) / info.interval)));
      const sx = (k % info.cols) * info.tileWidth;
      const sy = Math.floor(k / info.cols) * info.tileHeight;
      c.drawImage(strip.img, sx + crop.x * kx, sy + crop.y * ky, crop.width * kx, crop.height * ky,
        LOOP_PAD + i * tileW, 0, tileW, sh);
    }
    c.restore();
  }

  // What the search looks through, in blue: from the set frame to the search
  // range, the last frame's own time included.
  const lo = s.fromEnd ? s.rangeAt : s.startAt;
  const hi = s.fromEnd ? s.endAt : s.rangeAt;
  if (lo !== null && hi !== null && hi >= lo) {
    const a0 = loopX(lo);
    const a1 = loopX(Math.min(s.clipTo, hi + loopFrameSpan(hi)));
    loopArea.hidden = false;
    loopArea.style.left = a0 + 'px';
    loopArea.style.width = Math.max(1, a1 - a0) + 'px';
  } else {
    loopArea.hidden = true;
  }
  loopHandles.dataset.reversed = String(s.fromEnd);

  // Where the minimum loop length reaches from the set frame, which its
  // magenta handle stands on. The user first: "show a | bar on the timeline
  // ... at the start/end frame minimal loop range", then: "Minimum loop
  // length now gets its own color circle and slider at playheads height,
  // centered line".
  const bar = loopLeastAt();
  // And the stretch between the search range and it, where the search range
  // is the nearer one: "mark the track thats is overlapping "out of range"
  // hatched red".
  if (bar !== null && s.rangeAt !== null && loopRangeBy() === 'in') {
    const o0 = loopX(Math.min(bar, s.rangeAt));
    const o1 = loopX(Math.max(bar, s.rangeAt));
    loopOut.hidden = false;
    loopOut.style.left = o0 + 'px';
    loopOut.style.width = Math.max(1, o1 - o0) + 'px';
  } else {
    loopOut.hidden = true;
  }

  // The loop as it stands, shaded: from the start frame to the end of the end frame.
  if (s.startAt !== null && s.endAt !== null && s.endAt > s.startAt) {
    const x0 = loopX(s.startAt);
    const x1 = loopX(Math.min(s.clipTo, s.endAt + loopFrameSpan(s.endAt)));
    loopSpan.hidden = false;
    loopSpan.style.left = x0 + 'px';
    loopSpan.style.width = Math.max(1, x1 - x0) + 'px';
  } else {
    loopSpan.hidden = true;
  }

  for (const node of loopHandles.querySelectorAll('.loop-handle[data-handle]')) {
    const which = node.dataset.handle;
    placeLoopHandle(node, which === 'least' ? bar : s[which + 'At']);
    node.classList.toggle('loop-handle--held', which === s.held);
  }
  // The found frames: an orange handle each with its number over it, the
  // chosen one's yellow.
  const flags = [];
  s.list.forEach((one, n) => {
    const at = s.found.times[one.frame];
    const chosen = one.frame === s.pick;
    flags.push('<div class="loop-flag' + (chosen ? ' loop-flag--chosen' : '') + '" data-frame="' + one.frame
      + '" style="left:' + loopX(at).toFixed(1) + 'px"><b>' + (n + 1) + '</b><i></i></div>');
  });
  loopFlags.innerHTML = flags.join('');
}

/** A handle or a box moved to a source second. */
function setLoopMark(which, at) {
  const s = loopS;
  if (!s) return;
  if (s.playing) stopLoopPlay();
  let to = loopSnap(Math.min(Math.max(at, s.clipFrom), loopLastFrame()));
  s.held = which;
  if (which === 'least') {
    // The minimum loop length's handle: the length is from the set frame to
    // the end of the frame it is on, and the white one goes where it lands.
    const set = s[loopSetKey()];
    if (set === null) return;
    setLoopLeast((Math.abs(to - set) + s.fd) / s.speed);
    const landed = loopLeastAt();
    if (landed !== null) s.nowAt = landed;
    showLoop(null);
    showLoopFrame();
    return;
  }
  if (which === 'now') {
    s.nowAt = to;
    showLoop(null);
    showLoopFrame();
    return;
  }
  const set = loopSetKey();
  const found = loopFoundKey();
  if (which + 'At' === found) {
    // The frame the search looks for, set by hand instead: the user's own
    // choice in place of a suggestion. It stays on its side of the set frame.
    const other = s[set];
    if (s.fromEnd) to = Math.min(to, loopSnap(other - s.fd / 2));
    else to = Math.max(to, loopSnap(other + 1.5 * s.fd));
    s[found] = to;
    s.pick = 'hand';
  } else {
    const was = [s[set], s.rangeAt];
    if (which + 'At' === set) {
      s[set] = to;
      // The search range stays on its side of it.
      if (s.fromEnd) s.rangeAt = Math.min(s.rangeAt, to);
      else s.rangeAt = Math.max(s.rangeAt, to);
    } else {
      // The search range, on its side of the set frame. It may go nearer
      // than the minimum loop length reaches: the stretch that is short is
      // hatched red on the timeline then, and nothing can be searched.
      const anchor = s[set];
      s.rangeAt = s.fromEnd ? Math.min(to, anchor) : Math.max(to, anchor);
      to = s.rangeAt;
    }
    // What was found was found for the frames as they were. Held against
    // the set frame, a handle has moved nothing.
    if (s[set] !== was[0] || s.rangeAt !== was[1]) staleLoopList();
  }
  s.nowAt = to;
  showLoop(null);
  showLoopFrame();
}

/** The suggestions dropped, their frames having moved: the search button is back. */
function staleLoopList() {
  const s = loopS;
  if (s.searching) {
    s.token += 1;
    s.searching = false;
    if (window.lwclipper.loopStop) window.lwclipper.loopStop();
  }
  s.listed = false;
  s.note = '';
  s.list = [];
  if (s.pick !== 'hand') {
    s.pick = null;
    s[loopFoundKey()] = null;
  } else {
    // A frame set by hand stays while it is still on its side of the other.
    const a = s.startAt;
    const b = s.endAt;
    if (a === null || b === null || !(b > a)) {
      s.pick = null;
      s[loopFoundKey()] = null;
    }
  }
  loopCards.textContent = '';
  fitLoopWindow();
}

/**
 * The hint under the timeline: what Shift and Ctrl do to a drag, or while
 * one is held in a drag, how much finer it is. The same words the main
 * window's hint line has.
 */
function showLoopFineHint(factor = 1) {
  loopFineHint.textContent = factor === 1
    ? t('Hold Shift while dragging for 10x finer control, Ctrl for 100x')
    : t('Fine dragging: {factor}x slower', { factor: Math.round(1 / factor) });
}

// A press on the timeline: a found frame's number chooses it, a handle is
// taken, anywhere else the white one goes there. Dragged, it follows the
// pointer, ten times slower with Shift held and a hundred times with Ctrl, as
// the main window's sliders do (modifierFactor). The user: "Hold shift for
// 10x, Crtl for 100x finer control". A key pressed or let go in the middle
// of a drag carries on from where the handle is, at the new pace.
loopTimeline.addEventListener('pointerdown', (evt) => {
  const s = loopS;
  if (!s || evt.button !== 0) return;
  const flag = evt.target.closest('.loop-flag[data-frame]');
  if (flag) {
    chooseLoopFrame(Number(flag.dataset.frame));
    return;
  }
  const node = evt.target.closest('.loop-handle[data-handle]');
  const which = node ? node.dataset.handle : 'now';
  const panel = loopTitle.parentElement;
  if (panel && panel.focus) panel.focus({ preventScroll: true });
  const drag = { x: evt.clientX, at: loopAtPointer(evt), factor: modifierFactor(evt) };
  setLoopMark(which, drag.at);
  showLoopFineHint(drag.factor);
  const perPixel = () => (s.clipTo - s.clipFrom) / Math.max(1, loopTimeline.getBoundingClientRect().width - 2 * LOOP_PAD);
  const here = (ev) => Math.min(s.clipTo, Math.max(s.clipFrom, drag.at + (ev.clientX - drag.x) * perPixel() * drag.factor));
  beginDrag(loopTimeline, evt, (ev) => {
    if (loopS !== s) return;
    const factor = modifierFactor(ev);
    if (factor !== drag.factor) {
      // From where it has got to, at the new pace.
      drag.at = here(ev);
      drag.x = ev.clientX;
      drag.factor = factor;
      showLoopFineHint(factor);
    }
    setLoopMark(which, here(ev));
  }, () => showLoopFineHint(1));
});

/** A box holding a moment: typed as seconds or as minutes:seconds, taken when it reads as one. */
function bindLoopTimeBox(box, which) {
  box.addEventListener('input', () => {
    const s = loopS;
    if (!s) return;
    let seconds;
    try {
      seconds = parseTime(box.value);
    } catch {
      return;
    }
    const at = s.clipFrom + seconds * s.speed;
    if (at > s.clipTo) return;
    const was = box.value;
    setLoopMark(which, at);
    // What is being typed is left as typed until the box is left.
    box.value = was;
  });
  box.addEventListener('blur', () => showLoop(null));
  box.addEventListener('keydown', (evt) => {
    evt.stopPropagation();
    if (evt.key !== 'Enter') return;
    evt.preventDefault();
    box.blur();
  });
}

bindLoopTimeBox(loopStartBox, 'start');
bindLoopTimeBox(loopEndBox, 'end');
bindLoopTimeBox(loopNowBox, 'now');
bindLoopTimeBox(loopRangeBox, 'range');

// ---- the settings ----

bindNumberField({
  slider: loopNeedSlider,
  box: loopNeedBox,
  range: () => [1, 100],
  set: (n, except) => {
    if (!loopS) return;
    loopS.need = n;
    refreshLoopList(except);
  },
  show: () => showLoop(null),
});
bindNumberField({
  slider: loopOffsetSlider,
  box: loopOffsetBox,
  range: () => [0, 100],
  set: (n, except) => {
    if (!loopS) return;
    loopS.offset = n;
    refreshLoopList(except);
  },
  show: () => showLoop(null),
});
bindNumberField({
  slider: loopLeastSlider,
  box: loopLeastBox,
  range: () => [LOOP_LEAST * 10, Math.round((loopS ? loopLeastMost() : LOOP_LEAST) * 10)],
  set: (n, except) => {
    if (!loopS) return;
    loopS.least = n / 10;
    refreshLoopList(except);
  },
  show: () => showLoop(null),
  // The box is in seconds, the slider in tenths of one.
  parse: (text) => {
    const n = Number(text.replace(',', '.'));
    return text !== '' && Number.isFinite(n) ? Math.round(n * 10) : null;
  },
});

// ---- Comparison Fidelity ----
//
// V5.6.1. The user: "lets give the users a dropdown in different "Comparison
// Fidelity", aka "time consuming" levels ... with a "?" hint behind it that
// shows the compared quality and about time it will take if used per minute".
// And its colours: "Tint "Rough estimate (64x36) light green, going through
// green "Loose comparison" (128x72) which will be the detault, over "Close
// comparison" as yellow, from then onwards it goes uphill with pixels: 720p as
// orange, 1080p as red, 1440p as deeper red, 2160p as even deeper red almost
// black".

/** The level chosen the last time, or the default while none ever was. */
function loopLevelSaved() {
  const saved = typeof appSettings === 'object' && appSettings && appSettings.loopFidelity;
  return typeof saved === 'string' && saved ? saved : loopFinder.LEVEL_DEFAULT;
}

/**
 * A level's name as t() sees it (loopFinder.js LEVELS has them as plain
 * text). Literals, so that check-locales.js can find them. The ones named by
 * their size are the same in every language.
 */
function loopLevelWord(name) {
  const words = {
    'Rough estimate': t('Rough estimate'),
    Estimate: t('Estimate'),
    'Loose comparison': t('Loose comparison'),
    Comparison: t('Comparison'),
    'Close comparison': t('Close comparison'),
    'Near exact match': t('Near exact match'),
    'Exact match': t('Exact match'),
  };
  return words[name] || name;
}

/** A level as the list names it: its name and the size it compares at. A track's own size is "Source size". */
function loopLevelName(level) {
  const size = level.w + 'x' + level.h;
  return (level.name ? loopLevelWord(level.name) : t('Source size')) + ' (' + size + ')';
}

/** The list filled with this track's levels, each on its colour. */
function buildLoopLevels() {
  const s = loopS;
  loopLevel.textContent = '';
  for (const level of s.levels) {
    const option = loopLevel.ownerDocument.createElement('option');
    option.value = level.id;
    option.textContent = loopLevelName(level);
    option.style.backgroundColor = level.tint;
    option.style.color = level.dark ? '#111114' : '#ffffff';
    loopLevel.appendChild(option);
  }
}

/** A stretch of time as the hint says it: "under a second", "about 3 s", "about 2 min". */
function loopAbout(seconds) {
  if (seconds < 0.95) return t('under a second');
  if (seconds < 9.5) return t('about {n} s', { n: seconds.toFixed(1) });
  if (seconds < 90) return t('about {n} s', { n: Math.round(seconds) });
  return t('about {n} min', { n: (seconds / 60).toFixed(seconds < 600 ? 1 : 0) });
}

/** The chosen level on the box, in its colour, and the "?" beside it saying what it compares and about how long that takes. */
function showLoopLevel() {
  const s = loopS;
  const level = s.levels.find((l) => l.id === s.level) || s.levels[0];
  if (!level) return;
  loopLevel.value = level.id;
  loopLevel.style.backgroundColor = level.tint;
  loopLevel.style.color = level.dark ? '#111114' : '#ffffff';
  const lines = [];
  if (level.own) {
    lines.push(t('Compares every pixel of the picture: {w} x {h}', { w: level.w, h: level.h }));
  } else {
    lines.push(t('Compares the picture at {w} x {h}. One pixel of that is about {a} x {b} pixels of this track', {
      w: level.w, h: level.h, a: Math.round(s.cropW / level.w), b: Math.round(s.cropH / level.h),
    }));
  }
  // A minute of the file: its own frames, read and compared, on this
  // machine's threads. A stretch too large to keep is read again for every
  // search (loopScan.js), and once more the first time, for its usual picture.
  const cost = loopFinder.searchSeconds({
    srcW: s.srcW, srcH: s.srcH, w: level.w, h: level.h, frames: s.fps * 60, cores: navigator.hardwareConcurrency || 4,
  });
  lines.push(t('A search takes {t} per minute of video', { t: loopAbout(cost.learn + cost.read + cost.compare) }));
  lines.push(t('Searching the same stretch again takes {t}', { t: loopAbout(cost.held ? cost.compare : cost.read + cost.compare) }));
  const key = lines.join('|');
  if (loopLevelHint.dataset.key === key) return;
  loopLevelHint.dataset.key = key;
  loopLevelHint.textContent = '';
  for (const line of lines) {
    const span = loopLevelHint.ownerDocument.createElement('span');
    span.textContent = line;
    loopLevelHint.appendChild(span);
  }
}

// Another level: what was found was found at the old one, so the list goes
// and the search button is back. Kept for the next time the window opens.
loopLevel.addEventListener('change', () => {
  const s = loopS;
  if (!s || !s.levels.some((l) => l.id === loopLevel.value) || loopLevel.value === s.level) return;
  if (s.playing) stopLoopPlay();
  s.level = loopLevel.value;
  if (typeof appSettings === 'object' && appSettings) appSettings.loopFidelity = s.level;
  if (window.lwclipper && window.lwclipper.setSettings) window.lwclipper.setSettings({ loopFidelity: s.level });
  staleLoopList();
  showLoop(null);
});

loopFromEnd.addEventListener('change', () => {
  const s = loopS;
  if (!s) return;
  if (s.playing) stopLoopPlay();
  // The frame that was set stays set as the other end where there is one;
  // the search range goes to the far side of the track from it.
  const first = s.clipFrom;
  const last = loopLastFrame();
  const was = { start: s.startAt, end: s.endAt };
  s.fromEnd = loopFromEnd.checked;
  s.pick = null;
  if (s.fromEnd) {
    s.endAt = was.end !== null ? was.end : last;
    s.startAt = null;
    s.rangeAt = first;
  } else {
    s.startAt = was.start !== null ? was.start : first;
    s.endAt = null;
    s.rangeAt = last;
  }
  staleLoopList();
  showLoop(null);
});

// ---- the search ----

async function runLoopSearch() {
  const s = loopS;
  if (!s || s.searching || !loopCanSearch()) return;
  if (s.playing) stopLoopPlay();
  // A few frames past either end, for the frames beside the seam.
  const pad = (loopFinder.SEAM_REACH + 1) * s.fd;
  const lo = s.fromEnd ? s.rangeAt : s.startAt;
  const hi = s.fromEnd ? s.endAt : s.rangeAt;
  const set = s[loopSetKey()];
  const job = {
    file: s.src,
    crop: s.crop,
    cropWidth: s.cropW,
    cropHeight: s.cropH,
    fps: s.fps,
    from: Math.max(s.clipFrom, lo - pad),
    to: Math.min(s.clipTo, hi + s.fd + pad),
    mode: s.fromEnd ? 'end' : 'start',
    // The middle of the set frame, so it is that frame and not the one before.
    at: set + loopFrameSpan(set) / 2,
    level: s.level,
  };
  const token = ++s.token;
  const began = performance.now();
  s.searching = true;
  s.listed = false;
  s.note = '';
  showLoopProgress(0);
  showLoop(null);
  let out = null;
  try {
    out = await window.lwclipper.loopSearch(job);
  } catch (e) {
    out = { ok: false, error: String(e && e.message ? e.message : e) };
  }
  if (loopS !== s || s.token !== token) return;
  // Done sooner than the bar can be seen: it stays, full, for the rest.
  const left = LOOP_SEARCH_SHOWN - (performance.now() - began);
  if (out && out.ok && left > 0) {
    showLoopProgress(1);
    await new Promise((resolve) => setTimeout(resolve, left));
    if (loopS !== s || s.token !== token) return;
  }
  s.searching = false;
  if (!out || !out.ok) {
    s.note = out && out.stopped ? '' : t('The track could not be searched.');
    showLoop(null);
    return;
  }
  s.found = out.data;
  s.listed = true;
  // The set frame onto the frame the search read for it.
  s[loopSetKey()] = s.found.times[s.found.ref];
  if (s.pick !== 'hand') {
    s.pick = null;
    s[loopFoundKey()] = null;
  }
  s.rangeAt = loopSnap(s.rangeAt);
  s.nowAt = loopSnap(s.nowAt);
  refreshLoopList(null);
  showLoopFrame();
}

function showLoopProgress(share) {
  const pct = Math.round(Math.min(1, Math.max(0, share)) * 100);
  loopProgressFill.style.width = pct + '%';
  loopProgressText.textContent = t('Searching... {n}%', { n: pct });
}

if (window.lwclipper && window.lwclipper.onLoopProgress) {
  window.lwclipper.onLoopProgress((share) => {
    if (loopS && loopS.searching) showLoopProgress(share);
  });
}

loopSearchBtn.addEventListener('click', runLoopSearch);
loopRerunBtn.addEventListener('click', runLoopSearch);
loopStopBtn.addEventListener('click', () => {
  const s = loopS;
  if (!s || !s.searching) return;
  s.token += 1;
  s.searching = false;
  if (window.lwclipper.loopStop) window.lwclipper.loopStop();
  showLoop(null);
});

/**
 * The suggestions picked again from what the search measured: after a
 * search, and when the requirement, the colour offset or the minimum length
 * moves. A chosen one that is still among them stays chosen.
 */
function refreshLoopList(except) {
  const s = loopS;
  if (!s) return;
  if (s.found && s.listed) {
    const edge = s.fd / 4;
    s.list = loopFinder.suggest(s.found, {
      max: LOOP_MAX,
      need: s.need,
      offset: s.offset,
      least: s.least * s.speed,
      from: s.fromEnd ? s.rangeAt - edge : undefined,
      to: s.fromEnd ? undefined : s.rangeAt + edge,
    });
  } else {
    s.list = [];
  }
  if (typeof s.pick === 'number' && !s.list.some((one) => one.frame === s.pick)) {
    s.pick = null;
    s[loopFoundKey()] = null;
  }
  buildLoopCards();
  showLoop(except);
  fitLoopWindow();
}

// ---- the found frames ----

/**
 * How wide a card is: LOOP_CARDS_ACROSS of them fill the row, which is as
 * wide as the timeline's panel over it. Told to the styles, and the cards'
 * pictures brought to it. Returns a picture's size on its card.
 */
function sizeLoopCards() {
  const s = loopS;
  const panel = loopTimeline.parentElement;
  // A pixel less than there is, so five never come out a hair too wide.
  const room = Math.floor(panel.getBoundingClientRect().width) - 3 - 2 * LOOP_CARDS_PAD;
  const wide = Math.max(LOOP_CARD_LEAST, Math.floor((room - (LOOP_CARDS_ACROSS - 1) * LOOP_CARDS_GAP) / LOOP_CARDS_ACROSS));
  loopCards.style.setProperty('--loop-card', wide + 'px');
  const shape = s.cropW / s.cropH;
  let h = LOOP_CARD_HEIGHT;
  let w = h * shape;
  if (w > wide - LOOP_CARD_EDGE) {
    w = wide - LOOP_CARD_EDGE;
    h = w / shape;
  }
  const size = { w: Math.max(8, Math.round(w)), h: Math.max(8, Math.round(h)) };
  for (const canvas of loopCards.querySelectorAll('canvas')) {
    canvas.style.width = size.w + 'px';
    canvas.style.height = size.h + 'px';
  }
  return size;
}

/** A match as the cards show it. The user: "2 digits after comma, e.g. "Matching 83.71%"". */
function loopScoreText(score) {
  return (loopFinder.scoreShown(score) / 100).toFixed(2);
}

/**
 * A card for each found frame, the user's: "Matching: accuracy%" as its
 * title, its number in an orange circle at the top left, the frame itself,
 * then "Duration:", "Frame:" and a Play Loop button.
 */
function buildLoopCards() {
  const s = loopS;
  const key = s.list.map((one) => one.frame + ':' + loopScoreText(one.score)).join(',') + '|' + s.fromEnd;
  if (loopCards.dataset.key === key && loopCards.children.length === s.list.length) return;
  loopCards.dataset.key = key;
  loopCards.textContent = '';
  loopCards.scrollLeft = 0;
  const doc = loopCards.ownerDocument;
  const ratio = Math.min(2, hostWindowOf(loopCards).devicePixelRatio || 1);
  const size = sizeLoopCards();
  s.list.forEach((one, n) => {
    const at = s.found.times[one.frame];
    const card = doc.createElement('div');
    card.className = 'loop-card';
    card.dataset.frame = String(one.frame);
    const title = doc.createElement('div');
    title.className = 'loop-card__title';
    title.textContent = t('Matching: {n}%', { n: loopScoreText(one.score) });
    const pic = doc.createElement('div');
    pic.className = 'loop-card__pic';
    const no = doc.createElement('span');
    no.className = 'loop-card__no';
    no.textContent = String(n + 1);
    const canvas = doc.createElement('canvas');
    canvas.width = Math.round(size.w * ratio);
    canvas.height = Math.round(size.h * ratio);
    canvas.style.width = size.w + 'px';
    canvas.style.height = size.h + 'px';
    pic.append(no, canvas);
    const length = doc.createElement('div');
    length.className = 'loop-card__line';
    length.textContent = t('Duration: {t} s', { t: (one.seconds / s.speed).toFixed(3) });
    const frame = doc.createElement('div');
    frame.className = 'loop-card__line';
    frame.textContent = t('Frame: {t}', { t: loopClock(loopLocal(at)) }) + ' (#' + loopFrameNo(at) + ')';
    const play = doc.createElement('button');
    play.type = 'button';
    play.className = 'loop-card__play';
    play.dataset.frame = String(one.frame);
    play.textContent = t('Play Loop');
    card.append(title, pic, length, frame, play);
    loopCards.appendChild(card);
  });
  drawLoopCardPictures();
}

/** A decoder put on a second of the file; resolves when the picture is there, or after a while regardless. */
function loopSeekTo(v, at) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      v.removeEventListener('seeked', finish);
      v.removeEventListener('loadeddata', finish);
      resolve();
    };
    const go = () => {
      if (Math.abs(v.currentTime - at) < 1e-4 && v.readyState >= 2) {
        finish();
        return;
      }
      v.addEventListener('seeked', finish);
      v.currentTime = at;
    };
    setTimeout(finish, 4000);
    if (v.readyState >= 1) go();
    else v.addEventListener('loadedmetadata', go, { once: true });
  });
}

/** Each card's frame drawn, one after the other, by the decoder kept for them. */
async function drawLoopCardPictures() {
  const s = loopS;
  const round = ++s.pictures;
  for (const card of [...loopCards.querySelectorAll('.loop-card')]) {
    const one = s.list.find((x) => x.frame === Number(card.dataset.frame));
    if (!one) continue;
    const at = s.found.times[one.frame];
    await loopSeekTo(s.thumb, at + loopFrameSpan(at) / 2);
    if (loopS !== s || s.pictures !== round) return;
    const canvas = card.querySelector('canvas');
    if (canvas) drawLoopPicture(s.thumb, canvas);
  }
}

/** A found frame chosen: it becomes the loop's other end and the white handle goes to it. */
function chooseLoopFrame(frame) {
  const s = loopS;
  const one = s && s.list.find((x) => x.frame === frame);
  if (!one) return;
  if (s.playing) stopLoopPlay();
  const at = s.found.times[one.frame];
  s.pick = one.frame;
  s[loopFoundKey()] = at;
  s.nowAt = at;
  s.held = 'now';
  showLoop(null);
  showLoopFrame();
  // Its card into view, when it was chosen by its handle on the timeline and
  // the card is one of those scrolled out of the row.
  const card = loopCards.querySelector('.loop-card[data-frame="' + one.frame + '"]');
  if (card) {
    const row = loopCards.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    if (box.left < row.left + LOOP_CARDS_PAD) loopCards.scrollLeft -= row.left + LOOP_CARDS_PAD - box.left;
    else if (box.right > row.right - LOOP_CARDS_PAD) loopCards.scrollLeft += box.right - row.right + LOOP_CARDS_PAD;
  }
}

loopCards.addEventListener('click', (evt) => {
  const s = loopS;
  if (!s) return;
  const play = evt.target.closest('.loop-card__play');
  if (play) {
    const frame = Number(play.dataset.frame);
    const one = s.list.find((x) => x.frame === frame);
    if (!one) return;
    if (s.playing === 'loop' && s.loop && s.loop.frame === frame) {
      stopLoopPlay();
      return;
    }
    playLoopRound(s.found.times[one.s], s.found.times[one.e], frame);
    return;
  }
  const card = evt.target.closest('.loop-card[data-frame]');
  if (card) chooseLoopFrame(Number(card.dataset.frame));
});

loopPlayBtn.addEventListener('click', () => {
  const s = loopS;
  if (!s) return;
  if (s.playing) stopLoopPlay();
  else startLoopPlay();
});

// ---- Cut or Copy, Confirm ----

/**
 * The loop as it stands, for Confirm: { from: the source second it starts
 * at, seconds: how much of the source it takes }, or null while it has no
 * two ends. On the frames a search read where both ends are among them, each
 * with its own time; counted off by the frame rate otherwise.
 */
function loopResult() {
  const s = loopS;
  if (!s || s.pick === null || s.startAt === null || s.endAt === null || !(s.endAt > s.startAt)) return null;
  let seconds = s.endAt - s.startAt + s.fd;
  const f = s.found;
  if (f && f.times.length) {
    const a = loopFinder.frameAt(f.times, s.startAt + 1e-6);
    const b = loopFinder.frameAt(f.times, s.endAt + 1e-6);
    if (Math.abs(f.times[a] - s.startAt) < 1e-6 && Math.abs(f.times[b] - s.endAt) < 1e-6 && b > a) {
      seconds = loopFinder.loopSeconds(f.times, a, b);
    }
  }
  // Up to the next millionth of a second: at or just after the frame's own
  // time, where the preview and the export both take that frame, and never
  // just before it, where the preview would take the one before.
  return { from: Math.ceil(s.startAt * 1e6 - 1e-3) / 1e6, seconds };
}

loopModeBox.addEventListener('click', (evt) => {
  const b = evt.target.closest('button[data-mode]');
  if (!b || !loopS || b.disabled) return;
  loopS.mode = b.dataset.mode;
  showLoop(null);
});

/**
 * Confirm: the track cut down to the loop, or the loop copied onto a row of
 * its own, as one undo step. A cut asks first when another window holds the
 * track, as a split does.
 */
function confirmLoop() {
  const s = loopS;
  const result = loopResult();
  if (!s || !result || busy) return;
  const id = s.layerId;
  const mode = s.mode;
  if (mode === 'cut') {
    confirmPopoutConflict([cropWindowOn(id) && cropWindowConflict(), genWindowConflict(id)], () => {
      const next = timelineModel.loopCut(layers, id, result.from, result.seconds);
      closeLoop();
      if (next === layers) return false;
      setLayers(next);
      commitHistory();
      return true;
    });
    return;
  }
  const out = timelineModel.loopCopy(layers, id, result.from, result.seconds);
  closeLoop();
  if (!out.id) return;
  selectedLayerIds = new Set();
  selectedLayerId = out.id;
  setLayers(out.layers);
  commitHistory();
}

loopConfirmBtn.addEventListener('click', confirmLoop);
loopCancelBtn.addEventListener('click', cancelLoop);

bindPopup(loopModal, cancelLoop);

// Left and Right step the handle moved last by a frame (the minimum loop
// length's by a tenth of a second, as its slider goes), Space plays. Kept in
// the window: the same keys move the playhead and play the timeline behind it.
loopTitle.parentElement.addEventListener('keydown', (evt) => {
  const s = loopS;
  if (!s || evt.ctrlKey || evt.altKey || evt.metaKey) return;
  const tag = evt.target && evt.target.tagName;
  const typing = tag === 'INPUT' && evt.target.type !== 'range' && evt.target.type !== 'checkbox';
  if (typing) return;
  if (evt.key === 'ArrowLeft' || evt.key === 'ArrowRight') {
    if (tag === 'INPUT') return;
    if (s.held === 'least') {
      setLoopLeast(s.least + (evt.key === 'ArrowLeft' ? -0.1 : 0.1));
      const landed = loopLeastAt();
      if (landed !== null) setLoopMark('least', landed);
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }
    const which = s[s.held + 'At'] === null ? 'now' : s.held;
    const at = s[which + 'At'];
    const dir = evt.key === 'ArrowLeft' ? -1 : 1;
    const to = dir > 0 ? at + loopFrameSpan(at) * 1.5 : at - s.fd / 2;
    setLoopMark(which, to);
  } else if (evt.key === ' ') {
    if (tag === 'BUTTON') return;
    if (s.playing) stopLoopPlay();
    else startLoopPlay();
  } else {
    return;
  }
  evt.preventDefault();
  evt.stopPropagation();
});

// ---- its size ----

/** The picture's size from the window's width, the timeline drawn to it, and the window as tall as what it holds. */
function fitLoopWindow() {
  const s = loopS;
  const panel = loopTitle.parentElement;
  if (!s || !panel) return;
  const win = hostWindowOf(loopStage);
  const ratio = Math.min(2, win.devicePixelRatio || 1);
  const wide = Math.max(160, Math.round(popupWidth(panel) * LOOP_STAGE_SHARE));
  const tall = Math.max(160, Math.round(((win.screen && win.screen.availHeight) || 900) * LOOP_STAGE_TALL));
  const shape = s.cropW / s.cropH;
  let w = wide;
  let h = w / shape;
  if (h > tall) {
    h = tall;
    w = h * shape;
  }
  w = Math.round(w);
  h = Math.round(h);
  loopCanvas.style.width = w + 'px';
  loopCanvas.style.height = h + 'px';
  // The settings and the moments are as wide as the picture (its border is
  // inside that width), so on a big window they stay between its two sides. The user:
  // "Limit the settings / timeline settings-info to not go beyond the
  // preview width (left/right boundaries) on a big window/full screen."
  // Only where what they hold does not fit, beside an upright picture, are
  // they wider, still centred on it.
  panel.style.setProperty('--loop-wide', w + 'px');
  const cw = Math.round(w * ratio);
  const ch = Math.round(h * ratio);
  if (loopCanvas.width !== cw || loopCanvas.height !== ch) {
    loopCanvas.width = cw;
    loopCanvas.height = ch;
    if (!s.playing && s.a) drawLoopPicture(s.a, loopCanvas);
  }
  drawLoopTimeline();
  sizeLoopCards();
  notePopoutWant(panel, panel.scrollHeight);
  fitPopOut(loopModal);
}

// ---- the track's thumbnails ----

/** The sheet of thumbnails the window's timeline is drawn from, asked for once it opens. */
async function loadLoopStrip(tries = 0) {
  const s = loopS;
  if (!s || !(s.sourceDuration > 0)) return;
  const span = Math.max(0.001, s.clipTo - s.clipFrom);
  // About fifty across the track, which of the whole file is that many more.
  const want = Math.min(1024, Math.ceil((50 * s.sourceDuration) / span));
  let result = null;
  try {
    result = await window.lwclipper.filmstrip(s.src, s.sourceDuration, want, s.clipFrom + span / 2);
  } catch {
    result = null;
  }
  if (loopS !== s) return;
  if (result && result.stopped && tries < 3) {
    // Stopped for a newer one of the same file, the main timeline's: once more.
    setTimeout(() => {
      if (loopS === s) loadLoopStrip(tries + 1);
    }, 1500);
    return;
  }
  if (!result || !result.ok || !result.data) return;
  const url = await window.lwclipper.fileUrl(result.data.file);
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {});
  if (loopS !== s) return;
  s.strip = { info: result.data, img };
  drawLoopTimeline();
}
