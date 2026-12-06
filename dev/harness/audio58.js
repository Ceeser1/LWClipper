'use strict';

// V5.8, files with more than one sound track, run in the real window: every
// track gets a row, each row's player sounds its own track, the export mixes
// the tracks that are switched on, and the boxes shown while a file is
// dragged say where its layers would land.
//
//   node dev/harness/audio58.js
//
// Needs the instance (instance.js start). Makes its own clips into work/:
// each has a 440 Hz tone on its first sound track and a 2000 Hz tone on its
// second, so a pitch says which track is sounding. The window is silenced
// while they play.

const fs = require('fs');
const { execFileSync } = require('child_process');
const { connect } = require('./cdp');
const { W, FFMPEG } = require('./lib');

const OUT = W + '/out/audio58';
// The plain case: two AAC tracks, the second named.
const TWO = W + '/two58.mkv';
// The second track flagged as the file's default, the first not: which one
// does an <audio> element play?
const FLAGGED = W + '/two58d.mp4';
// A second track Chromium has no decoder for.
const AC3 = W + '/two58ac3.mkv';
// One track, as every file was taken to have.
const ONE = W + '/one58.mp4';

function makeMedia() {
  const ff = (args) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { windowsHide: true });
  const picture = ['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=6'];
  const low = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=6'];
  const high = ['-f', 'lavfi', '-i', 'sine=frequency=2000:duration=6'];
  const video = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '15'];
  if (!fs.existsSync(TWO)) {
    ff([...picture, ...low, ...high, '-map', '0:v', '-map', '1:a', '-map', '2:a', ...video,
      '-c:a', 'aac', '-ac', '2', '-metadata:s:a:1', 'title=Mic', TWO]);
  }
  if (!fs.existsSync(FLAGGED)) {
    ff([...picture, ...low, ...high, '-map', '0:v', '-map', '1:a', '-map', '2:a', ...video,
      '-c:a', 'aac', '-ac', '2', '-disposition:a:0', '0', '-disposition:a:1', 'default', FLAGGED]);
  }
  if (!fs.existsSync(AC3)) {
    ff([...picture, ...low, ...high, '-map', '0:v', '-map', '1:a', '-map', '2:a', ...video,
      '-c:a:0', 'aac', '-c:a:1', 'ac3', '-ac', '2', AC3]);
  }
  if (!fs.existsSync(ONE)) {
    ff([...picture, ...low, '-map', '0:v', '-map', '1:a', ...video, '-c:a', 'aac', '-ac', '2', ONE]);
  }
}

/** How strongly a tone of `hz` is in a file's sound, 0 to about 1 (Goertzel over the middle of it). */
function tonesOf(file) {
  const raw = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file,
    '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { maxBuffer: 1 << 27, windowsHide: true });
  const n = Math.floor(raw.length / 2);
  const from = Math.floor(n * 0.25);
  const to = Math.floor(n * 0.75);
  const power = (hz) => {
    const w = (2 * Math.PI * hz) / 16000;
    const c = 2 * Math.cos(w);
    let s1 = 0;
    let s2 = 0;
    for (let i = from; i < to; i += 1) {
      const s0 = raw.readInt16LE(i * 2) / 32768 + c * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / ((to - from) / 2);
  };
  return { low: Math.round(power(440) * 1000) / 1000, high: Math.round(power(2000) * 1000) / 1000, seconds: n / 16000 };
}

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok });
  console.log((ok ? 'ok     ' : 'FAILED ') + name + (ok || detail === undefined ? '' : '   ' + JSON.stringify(detail)));
};

const PAGE = `
window.__a = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  async fresh() {
    if (typeof choiceCancelId !== 'undefined' && choiceCancelId) settleChoice(choiceCancelId);
    if (compositePlaying) pauseComposite();
    closeClipMenu();
    if (!cropModal.hidden) closeCrop();
    setLayers([]);
    resetLaneRows();
    renderLayerRows();
    loadProjectMarkers([]);
    clearProjectMedia();
    commitHistory();
    await this.wait(200);
    return layers.length;
  },
  async add(src, type, lane, at) {
    const r = await window.lwclipper.describeMedia(src);
    if (!r || !r.ok) return { error: r };
    addLayerFromMedia(type || 'video', r.data, lane, at || 0);
    fitTimelineView();
    await this.wait(300);
    return { streams: r.data.audioStreams, hasAudio: r.data.hasAudio };
  },
  shape() {
    return timelineModel.readingOrder(layers).map((l) => ({
      id: l.id, type: l.type, lane: l.lane, stream: l.audioStream, on: l.enabled, group: l.groupId,
      name: l.name, start: l.start, duration: l.duration,
    }));
  },
  rows() {
    return [...timelineStack.querySelectorAll('.layer-row')].map((r) => r.dataset.type + r.dataset.lane
      + (r.classList.contains('layer-row--off') ? ' off' : '') + (r.classList.contains('layer-row--empty') ? ' empty' : ''));
  },
  /** Every sound layer's player, once each has been given a file: stream -> where from. */
  async sources() {
    const sounds = () => layers.filter((l) => l.type === 'audio');
    for (let i = 0; i < 150; i++) {
      if (sounds().every((l) => players.get(l.id) && players.get(l.id).el.src)) break;
      await this.wait(100);
    }
    return sounds().map((l) => {
      const e = players.get(l.id);
      return { stream: l.audioStream, lane: l.lane, src: e && e.el.src ? decodeURIComponent(e.el.src) : null };
    });
  },
  /** Play a second and a half with every row on and the window silent: the pitch each player sounds. */
  async tones() {
    setLayers(layers.map((l) => (l.type === 'audio' ? { ...l, enabled: true } : l)));
    await this.sources();
    for (let i = 0; i < 100; i++) {
      if (layers.filter((l) => l.type === 'audio').every((l) => players.get(l.id).el.readyState >= 3)) break;
      await this.wait(100);
    }
    const bus = ensureMixBus();
    const was = bus.gain.value;
    bus.gain.value = 0;
    const taps = [];
    try {
      for (const l of layers.filter((x) => x.type === 'audio')) {
        const e = players.get(l.id);
        if (!e || !e.gain) { taps.push({ l, an: null }); continue; }
        const an = gainCtx.createAnalyser();
        an.fftSize = 8192;
        e.gain.connect(an);
        taps.push({ l, an, e });
      }
      seekComposite(1);
      await this.wait(300);
      playComposite();
      await this.wait(1600);
      const out = taps.map(({ l, an }) => {
        if (!an) return { stream: l.audioStream, lane: l.lane, hz: null };
        const f = new Float32Array(an.frequencyBinCount);
        an.getFloatFrequencyData(f);
        let best = 1;
        for (let i = 2; i < f.length; i++) if (f[i] > f[best]) best = i;
        return { stream: l.audioStream, lane: l.lane, hz: Math.round(best * gainCtx.sampleRate / an.fftSize), db: Math.round(f[best]) };
      });
      pauseComposite();
      return { out, state: gainCtx.state };
    } finally {
      for (const t of taps) if (t.an) t.e.gain.disconnect(t.an);
      if (compositePlaying) pauseComposite();
      bus.gain.value = was;
    }
  },
  rect(selector) {
    const node = document.querySelector(selector);
    if (!node) return null;
    node.scrollIntoView({ block: 'nearest' });
    const r = node.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  },
  /** The landing boxes on screen now. */
  boxes() {
    const lane = timelineLane.getBoundingClientRect();
    return [...document.querySelectorAll('.media-landing')].map((b) => {
      const r = b.getBoundingClientRect();
      const row = b.closest('.layer-row');
      return {
        type: b.classList.contains('media-landing--audio') ? 'audio' : 'video',
        row: row ? row.dataset.type + row.dataset.lane : null,
        fresh: b.classList.contains('media-landing--new'),
        guess: b.classList.contains('media-landing--guess'),
        off: b.classList.contains('media-landing--off'),
        label: b.textContent,
        x: Math.round(r.left - lane.left), w: Math.round(r.width), y: Math.round(r.top), h: Math.round(r.height),
      };
    });
  },
  /** Where second t is in the window, and the y of a row's track. */
  at(t, row) {
    const lane = timelineLane.getBoundingClientRect();
    const node = row === 'add' ? timelineStack.querySelector('.layer-add__body')
      : timelineStack.querySelector('.layer-row--' + row.type + '[data-lane="' + row.lane + '"] .layer-track');
    const r = node.getBoundingClientRect();
    return { x: lane.left + timelineView.timeToX(tlView, t), y: r.top + r.height / 2, laneLeft: lane.left, scale: tlView.scale };
  },
};
'ready'`;

(async () => {
  makeMedia();
  fs.mkdirSync(OUT, { recursive: true });
  const cdp = await connect();
  const run = (code) => cdp.evaluate('(async () => { ' + code + ' })()');
  await cdp.evaluate(PAGE);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });

  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const mouse = (type, x, y, button = 'left') => cdp.send('Input.dispatchMouseEvent', {
    type, x, y, button, clickCount: 1, buttons: type === 'mouseReleased' || button === 'none' ? 0 : 1,
  });
  /** Press on a tile, carry it to (x, y) in steps, read the boxes while it is held, let go or not. */
  const carry = async (from, x, y, drop = true) => {
    await mouse('mouseMoved', from.cx, from.cy, 'none');
    await mouse('mousePressed', from.cx, from.cy);
    for (let i = 1; i <= 8; i += 1) {
      await mouse('mouseMoved', from.cx + ((x - from.cx) * i) / 8, from.cy + ((y - from.cy) * i) / 8);
      await pause(30);
    }
    // The file is read once more as the drag begins; the boxes follow it.
    await pause(500);
    await mouse('mouseMoved', x, y);
    await pause(100);
    const boxes = await run('return window.__a.boxes();');
    if (drop) {
      await mouse('mouseReleased', x, y);
    } else {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await mouse('mouseReleased', x, y);
    }
    await pause(500);
    return boxes;
  };

  let r = await run('await setEditingMode("expert", { maximize: false }); return window.__a.fresh();');
  check('an empty project to start from', r === 0, r);

  // ---- every track a row ----
  r = await run(`return window.__a.add(${JSON.stringify(TWO)});`);
  check('the file is read as having two sound tracks, the second named', r.streams && r.streams.length === 2
    && r.streams[0].codec === 'aac' && r.streams[1].title === 'Mic', r);
  let shape = await run('return window.__a.shape();');
  check('a picture and a row for each track, grouped, only the first switched on',
    shape.length === 3 && shape[0].type === 'video' && shape[1].type === 'audio' && shape[2].type === 'audio'
    && shape[1].lane === 0 && shape[2].lane === 1 && shape[1].stream === 0 && shape[2].stream === 1
    && shape[1].on === true && shape[2].on === false
    && shape[0].group && shape.every((s) => s.group === shape[0].group), shape);
  check('each row is named for its track', /\[Sound track 1\]$/.test(shape[1].name) && /\[Mic\]$/.test(shape[2].name), shape.map((s) => s.name));
  r = await run('return window.__a.rows();');
  check('the second row shows as switched off', r.join() === 'video0,audio0,audio1 off', r);

  // ---- each row sounds its own track ----
  r = await run('return window.__a.sources();');
  check('each track plays from a copy of its own',
    r.length === 2 && r.every((p) => /soundtracks\/[0-9a-f]{40}\.m4a$/.test(p.src || '')) && r[0].src !== r[1].src, r);
  r = await run('return window.__a.tones();');
  const hzOf = (res, stream) => (res.out.find((o) => o.stream === stream) || {}).hz;
  check('row 1 sounds the 440 Hz track and row 2 the 2000 Hz track',
    Math.abs(hzOf(r, 0) - 440) < 15 && Math.abs(hzOf(r, 1) - 2000) < 15, r);

  // ---- the export ----
  const render = async (file, on) => {
    fs.rmSync(file, { force: true });
    return run(`
      setLayers(layers.map((l) => (l.type === 'audio' ? { ...l, enabled: ${JSON.stringify(on)}.includes(l.audioStream) } : l)));
      const prepared = await exportLayers();
      if (!prepared.ok) return prepared;
      return window.lwclipper.compose(prepared.layers, projectFrame(), { start: 0, end: 4 }, ${JSON.stringify(file)}, 0, 'cpu');`);
  };
  r = await render(OUT + '/first.mp4', [0]);
  let heard = r && r.ok ? tonesOf(OUT + '/first.mp4') : null;
  check('exported with only row 1 on: the 440 Hz track alone', heard && heard.low > 0.05 && heard.high < 0.005, heard || r);
  r = await render(OUT + '/second.mp4', [1]);
  heard = r && r.ok ? tonesOf(OUT + '/second.mp4') : null;
  check('exported with only row 2 on: the 2000 Hz track alone', heard && heard.high > 0.05 && heard.low < 0.005, heard || r);
  r = await render(OUT + '/both.mp4', [0, 1]);
  heard = r && r.ok ? tonesOf(OUT + '/both.mp4') : null;
  check('exported with both on: both tones', heard && heard.high > 0.05 && heard.low > 0.05, heard || r);

  // ---- a file whose second track is flagged as its default ----
  await run('return window.__a.fresh();');
  await run(`return window.__a.add(${JSON.stringify(FLAGGED)});`);
  r = await run('return window.__a.tones();');
  check('the first track is still the one row 1 sounds when the second is the file\'s default',
    Math.abs(hzOf(r, 0) - 440) < 15 && Math.abs(hzOf(r, 1) - 2000) < 15, r);
  r = await render(OUT + '/flagged.mp4', [0]);
  heard = r && r.ok ? tonesOf(OUT + '/flagged.mp4') : null;
  check('and the one the export writes for it', heard && heard.low > 0.05 && heard.high < 0.005, heard || r);

  // ---- a second track Chromium cannot decode ----
  await run('return window.__a.fresh();');
  await run(`return window.__a.add(${JSON.stringify(AC3)});`);
  r = await run('return window.__a.sources();');
  check('an AC-3 track is given to the preview as FLAC', r.length === 2 && /soundtracks\/[0-9a-f]{40}\.flac$/.test(r[1].src || ''), r);
  r = await run('return window.__a.tones();');
  check('and sounds its own tone', Math.abs(hzOf(r, 0) - 440) < 15 && Math.abs(hzOf(r, 1) - 2000) < 15, r);

  // ---- one track, as before ----
  await run('return window.__a.fresh();');
  await run(`return window.__a.add(${JSON.stringify(ONE)});`);
  shape = await run('return window.__a.shape();');
  check('a file with one sound track is a picture and one sound, named as it was',
    shape.length === 2 && shape[1].stream === 0 && shape[1].on && shape[1].name === 'one58', shape);
  r = await run('return window.__a.sources();');
  check('and plays from the file itself, as it always did', r.length === 1 && /one58\.mp4$/.test(r[0].src || ''), r);

  // ---- the boxes while a tile is dragged ----
  await run('return window.__a.fresh();');
  r = await run(`await addMediaFiles([${JSON.stringify(TWO)}]); await window.__a.wait(400); return projectMedia.map((m) => m.name);`);
  check('the file is in Project Media', r.length === 1 && r[0] === 'two58.mkv', r);
  let tile = await run('return window.__a.rect(".media-tile");');
  let to = await run('return window.__a.at(0, "add");');
  let boxes = await carry(tile, to.x + 300, to.y);
  check('over the Add a new Layer block of an empty project: Video 1, Audio 1 and a new row for track 2',
    boxes.length === 3 && boxes[0].row === 'video0' && boxes[1].row === 'audio0' && boxes[2].fresh && boxes[2].off
    && /New Audio Layer/.test(boxes[2].label) && /Sound track 2/.test(boxes[2].label) && !boxes.some((b) => b.guess), boxes);
  shape = await run('return window.__a.shape();');
  check('let go, that is what it makes', shape.length === 3 && shape[2].lane === 1 && shape[2].stream === 1 && !shape[2].on, shape);
  r = await run('return window.__a.boxes().length;');
  check('and the boxes are gone', r === 0, r);

  tile = await run('return window.__a.rect(".media-tile");');
  to = await run('return window.__a.at(2, { type: "video", lane: 0 });');
  boxes = await carry(tile, to.x, to.y, false);
  // As long as the clip already on the timeline, which is this same file.
  const want = { x: Math.round(to.x - to.laneLeft), w: Math.round(shape[0].duration * to.scale) };
  check('over Video 1 at 2 s: a box on Video 1, Audio 1 and Audio 2, each the clip\'s length from there',
    boxes.length === 3 && boxes.map((b) => b.row).join() === 'video0,audio0,audio1' && !boxes.some((b) => b.fresh)
    && boxes.every((b) => Math.abs(b.x - want.x) <= 2 && Math.abs(b.w - want.w) <= 2), { boxes, want });
  check('the box on the switched-off row is dimmed, the others are not', boxes.length === 3 && boxes[2].off && !boxes[0].off && !boxes[1].off, boxes);
  shape = await run('return window.__a.shape();');
  check('Escape lets go of it without adding anything', shape.length === 3, shape.length);

  to = await run('return window.__a.at(2, { type: "audio", lane: 0 });');
  boxes = await carry(tile, to.x, to.y, false);
  check('over Audio 1: its sound alone, track 1 there and track 2 on the row below',
    boxes.length === 2 && boxes.map((b) => b.row).join() === 'audio0,audio1' && boxes.every((b) => b.type === 'audio'), boxes);

  to = await run('return window.__a.at(1, "add");');
  boxes = await carry(tile, to.x, to.y, false);
  check('over the Add a new Layer block now: three new rows, named, stacked under the rows',
    boxes.length === 3 && boxes.every((b) => b.fresh) && /New Video Layer/.test(boxes[0].label)
    && /New Audio Layer, Sound track 1/.test(boxes[1].label) && /New Audio Layer, Sound track 2/.test(boxes[2].label)
    && boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y, boxes);

  to = await run('return window.__a.at(2, { type: "video", lane: 0 });');
  boxes = await carry(tile, to.x, to.y, true);
  shape = await run('return window.__a.shape();');
  const second = shape.filter((s) => s.start > 1);
  check('let go on Video 1 at 2 s: the picture there, its tracks on Audio 1 and Audio 2, the second taking that row\'s off',
    shape.length === 6 && second.length === 3 && second.map((s) => s.type + s.lane).join() === 'video0,audio0,audio1'
    && second[2].on === false && second[1].on === true && second.every((s) => s.group === second[0].group)
    && second[0].group !== shape.find((s) => s.start < 1).group, shape);

  // ---- a file dragged in from outside ----
  // The debugger's own drag, which offers the file the way Explorer does.
  await run(`
    window.__seen = [];
    window.__spy = (e) => { const i = e.dataTransfer.items; window.__seen.push({ n: i.length, kind: i[0] && i[0].kind, type: i[0] && i[0].type, files: e.dataTransfer.files.length }); };
    document.addEventListener('dragover', window.__spy, true);
    return true;`);
  const dragData = { items: [], files: [TWO.split('/').join('\\')], dragOperationsMask: 1 };
  to = await run('return window.__a.at(0, "add");');
  let outside = null;
  try {
    await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: to.x + 200, y: to.y, data: dragData });
    await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: to.x + 200, y: to.y, data: dragData });
    await pause(300);
    outside = { seen: await run('return window.__seen.slice(-1)[0] || null;'), boxes: await run('return window.__a.boxes();') };
    await cdp.send('Input.dispatchDragEvent', { type: 'dragCancel', x: to.x + 200, y: to.y, data: dragData });
    await pause(300);
    outside.after = await run('cancelDropHighlight(); return window.__a.boxes().length;');
  } catch (e) {
    outside = { error: String(e.message || e) };
  }
  await run("document.removeEventListener('dragover', window.__spy, true); return true;");
  console.log('       outside drag: ' + JSON.stringify(outside));
  if (outside && outside.seen) {
    check('a dragged file says what kind it is and gives no path until it is let go', /^video\//.test(outside.seen.type || '') && outside.seen.files === 0, outside.seen);
    check('its boxes are a guess: a picture and one sound, dashed, on new rows',
      outside.boxes.length === 2 && outside.boxes.every((b) => b.guess) && outside.boxes[0].type === 'video' && outside.boxes[1].type === 'audio', outside.boxes);
    check('and go when the drag leaves', outside.after === 0, outside.after);
  } else {
    check('the debugger could offer a file to the window', false, outside);
  }

  await run('return window.__a.fresh();');
  cdp.close();
  const failed = checks.filter((c) => !c.ok);
  console.log('\n' + (checks.length - failed.length) + ' of ' + checks.length + ' ok');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
