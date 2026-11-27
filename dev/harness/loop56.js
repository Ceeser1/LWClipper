'use strict';

// The Loop Editor of 5.6 run in the real window: opened from a track's right
// click menu, its handles dragged and its boxes typed in, a search, the found
// frames chosen and played round, Cut original and Copy from original, the
// search from the end frame, and a cut loop exported and held against the
// file's own frames.
//
//   node dev/harness/loop56.js
//
// Needs the instance (instance.js start) and the media (media.js).

const fs = require('fs');
const { execFileSync } = require('child_process');
const { connect } = require('./cdp');
const { W, FFMPEG } = require('./lib');

// A picture that comes round every 80 frames, and one whose frames are all
// their own (a frame number is drawn on each).
const ROUND = W + '/loop709.mp4';
const COUNTED = W + '/talk709.mp4';
// V5.6.2. Six seconds of 1080p four times over, which comes round every 180
// frames: long enough that at its own size it is too large to hold, so the
// search compares it while it is read. Made here, of media.js's long1080.mp4.
const LARGE = W + '/loop1080x4.mp4';
const OUT = W + '/out/loop56';

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok });
  console.log((ok ? 'ok     ' : 'FAILED ') + name + (ok || detail === undefined ? '' : '   ' + JSON.stringify(detail)));
};

const PAGE = `
window.__l = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  r6: (v) => (v === null || v === undefined ? v : Math.round(v * 1e6) / 1e6),
  async fresh(src) {
    if (typeof choiceCancelId !== 'undefined' && choiceCancelId) settleChoice(choiceCancelId);
    if (!loopModal.hidden) cancelLoop();
    if (compositePlaying) pauseComposite();
    setLayers([]);
    const r = await window.lwclipper.describeMedia(src);
    if (!r || !r.ok) return { error: r };
    addLayerFromMedia('video', r.data, undefined, 0);
    const l = layers.find((x) => x.type === 'video');
    for (let i = 0; i < 100; i++) {
      const e = decoders.get(l.id);
      if (e && e.width) break;
      await this.wait(100);
    }
    compositeFrame = { width: 1280, height: 720, fps: 30 };
    commitHistory();
    fitTimelineView();
    await this.wait(200);
    return { n: layers.length, id: l.id, duration: l.duration };
  },
  state() {
    return layers.map((l) => ({ id: l.id, type: l.type, lane: l.lane, start: this.r6(l.start), duration: this.r6(l.duration),
      sourceIn: this.r6(l.sourceIn), groupId: l.groupId }));
  },
  rect(node) {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  },
  // Where a second of the track is across the Loop Editor's timeline, in its window.
  at(seconds) {
    const box = loopTimeline.getBoundingClientRect();
    return { x: box.left + loopX(loopS.clipFrom + seconds * loopS.speed), y: box.top + 50 };
  },
  // The source second the minimum loop length's bar stands on, and the stretch hatched as out of range.
  bar() {
    const wide = loopTimeline.clientWidth - 2 * LOOP_PAD;
    const at = (px) => this.r6(loopS.clipFrom + ((px - LOOP_PAD) / wide) * (loopS.clipTo - loopS.clipFrom));
    const left = parseFloat(loopOut.style.left);
    const handle = loopHandles.querySelector('[data-handle="least"]');
    return { at: handle.hidden ? null : at(parseFloat(handle.style.left)),
      out: loopOut.hidden ? null : [at(left), at(left + parseFloat(loopOut.style.width))],
      red: loopLeastRow.classList.contains('loop-warn') && loopRangeRow.classList.contains('loop-warn'),
      search: !loopSearchBtn.disabled };
  },
  loop() {
    const s = loopS;
    if (!s) return null;
    const r = this.r6;
    return { start: r(s.startAt), end: r(s.endAt), now: r(s.nowAt), range: r(s.rangeAt), least: s.least, need: s.need, offset: s.offset,
      fromEnd: s.fromEnd, listed: s.listed, searching: s.searching, pick: s.pick, mode: s.mode, playing: s.playing,
      list: s.list.map((x) => ({ frame: x.frame, at: r(s.found.times[x.frame]), score: loopFinder.scoreShown(x.score) / 100, seconds: r(x.seconds) })) };
  },
  // Which of the found frames closes the loop of so many rounds of the picture, 80 frames each.
  round(k) {
    return loopS.list.findIndex((x) => Math.abs(x.seconds - (k * 80) / 30) < 1e-4);
  },
  async searched() {
    for (let i = 0; i < 400 && loopS && (loopS.searching || !loopS.listed); i++) await this.wait(50);
    await this.wait(700);
    return this.loop();
  },
  popWidth() {
    return loopModal.ownerDocument.documentElement.clientWidth || hostWindowOf(loopModal).innerWidth;
  },
  set(input, value) {
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  },
};
'ready'`;

/** A file's frames as small grey pictures, to tell which frame is which. */
function frames(file) {
  const w = 80;
  const h = 45;
  const raw = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', file, '-an', '-vf', 'scale=' + w + ':' + h + ',format=gray',
    '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 28 });
  const size = w * h;
  return { raw, size, count: Math.floor(raw.length / size) };
}
function apart(a, i, b, j) {
  let sum = 0;
  for (let p = 0; p < a.size; p++) sum += Math.abs(a.raw[i * a.size + p] - b.raw[j * b.size + p]);
  return sum / a.size;
}
/** The frame of `b` each frame of `a` is. */
function matched(a, b) {
  const out = [];
  for (let i = 0; i < a.count; i++) {
    let best = -1;
    let least = Infinity;
    for (let j = 0; j < b.count; j++) {
      const d = apart(a, i, b, j);
      if (d < least) {
        least = d;
        best = j;
      }
    }
    out.push(best);
  }
  return out;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const cdp = await connect();
  const run = (code) => cdp.evaluate('(async () => { ' + code + ' })()');
  await cdp.evaluate(PAGE);
  await cdp.send('Page.bringToFront');
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  const mouseOn = (target) => (type, x, y, button = 'left') => target.send('Input.dispatchMouseEvent', {
    type, x, y, button, clickCount: 1, buttons: type === 'mouseReleased' ? 0 : (button === 'right' ? 2 : 1),
  });
  const clickOn = (target) => async (x, y, button = 'left') => {
    const mouse = mouseOn(target);
    await mouse('mouseMoved', x, y, 'none');
    await mouse('mousePressed', x, y, button);
    await mouse('mouseReleased', x, y, button);
    await pause(250);
  };
  const dragOn = (target) => async (x, y, toX) => {
    const mouse = mouseOn(target);
    await mouse('mouseMoved', x, y, 'none');
    await mouse('mousePressed', x, y);
    for (let i = 1; i <= 8; i += 1) {
      await mouse('mouseMoved', x + ((toX - x) * i) / 8, y);
      await pause(25);
    }
    await mouse('mouseReleased', toX, y);
    await pause(250);
  };
  const click = clickOn(cdp);
  // The Loop Editor's own window, once it is open.
  let pop = null;
  const popWindow = async () => {
    if (pop) pop.close();
    pop = await connect((p) => p.url === 'about:blank' && /Loop Editor/.test(p.title));
    return pop;
  };
  const key = (target, k, code, vk) => target.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk })
    .then(() => target.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }));
  const rectOf = (expr) => run('return window.__l.rect(' + expr + ');');
  // The same of a thing in the Loop Editor's window that may be below what the window shows.
  const seenRectOf = (expr) => run('const n = ' + expr + '; n.scrollIntoView({ block: \'center\' }); await window.__l.wait(150); return window.__l.rect(n);');

  // ---- opened from the right click menu ----
  await run('appSettings.loopFidelity = null; await window.lwclipper.setSettings({ loopFidelity: null });');
  let r = await run('return window.__l.fresh(' + JSON.stringify(ROUND) + ')');
  check('a video and its sound are on the timeline', r.n === 2, r);
  const id = r.id;
  let box = await rectOf(`document.querySelector('.layer-clip[data-layer-id="${id}"]')`);
  await click(box.cx, box.cy, 'right');
  r = await run("return [...document.querySelectorAll('.clip-menu__item')].map((b) => [b.textContent, b.disabled]);");
  const entry = r.find((x) => x[0] === 'Loop...');
  check('the right click menu of a video track has Loop...', entry && entry[1] === false, r.map((x) => x[0]));
  box = await rectOf("[...document.querySelectorAll('.clip-menu__item')].find((b) => b.textContent === 'Loop...')");
  await click(box.cx, box.cy);
  await pause(1500);
  r = await run(`return { open: !loopModal.hidden, popped: isPoppedOut(loopModal), title: loopTitle.textContent, loop: window.__l.loop(),
    confirm: loopConfirmBtn.disabled, modes: [...loopModeBox.querySelectorAll('button')].map((b) => [b.textContent, b.disabled, b.classList.contains('btn--active')]),
    search: !loopSearchBtn.hidden && !loopSearchBtn.disabled, cards: loopCards.children.length,
    noMax: !document.getElementById('loopMaxSlider') && !/Max frames/.test(loopTitle.parentElement.textContent),
    rows: [...loopTitle.parentElement.querySelectorAll('.loop-settings .loop-row__label')].map((n) => n.textContent),
    least: { after: loopLeastRow.previousElementSibling.className, dot: getComputedStyle(loopLeastRow.querySelector('.loop-dot')).backgroundColor,
      label: loopLeastRow.querySelector('.loop-time__label').textContent, until: loopRangeRow.querySelector('.loop-time__label').textContent, hint: document.querySelectorAll('.loop-info > .loop-hint').length },
    offset: [loopOffsetSlider.min, loopOffsetSlider.max, loopOffsetSlider.value, loopOffsetBox.value],
    level: { value: loopLevel.value, chosen: loopS.level, options: [...loopLevel.options].map((o) => o.textContent),
      tints: [...loopLevel.options].map((o) => o.style.backgroundColor), inks: [...loopLevel.options].map((o) => o.style.color),
      box: loopLevel.style.backgroundColor, hint: [...loopLevelHint.children].map((n) => n.textContent),
      ask: !!loopLevel.parentElement.querySelector('.loop-ask__mark'), source: [loopS.srcW, loopS.srcH] },
    order: [...loopTitle.parentElement.children].map((n) => n.id || n.className.split(' ')[0]) };`);
  check('Loop... opens the Loop Editor in a window of its own, named for the track',
    r.open && r.popped && r.title === 'Loop Editor - Editing Video 1', r);
  check('top to bottom: settings, picture, Play, the moments, the timeline, the search, the found frames, the buttons',
    r.order.join(' ') === 'loopTitle info-tip loop-settings loopStage loop-transport loop-info loop-box loop-search loopCards crop-actions', r.order);
  check('it opens on the track\'s first frame, the search range on its last, nothing found yet',
    r.loop.start === 0 && r.loop.end === null && Math.abs(r.loop.range - 319 / 30) < 1e-4 && r.cards === 0 && r.search, r.loop);
  check('with a requirement of 1%, a minimum of 1.0 s and Copy chosen, and no slider for how many to suggest',
    r.loop.need === 1 && r.loop.least === 1 && r.loop.mode === 'copy' && r.modes[1][2] === true && r.noMax, r);
  check('Per pixel color offset stands under Matching pixel requirement, 0 to 100%, at 5%',
    r.loop.offset === 5 && r.rows[1] === 'Matching pixel requirement:' && r.rows[2] === 'Per pixel color offset:'
    && r.offset.join(',') === '0,100,5,5', r);
  check('the settings are Comparison Fidelity, the requirement, the colour offset and the reversed search',
    r.rows.join('|') === 'Comparison Fidelity:|Matching pixel requirement:|Per pixel color offset:|Search matching frames reversed: Match by given end frame', r.rows);
  // V5.6.1. The levels, for a track of 1280 by 720.
  const rgb = (text) => (text.match(/\d+/g) || []).map(Number);
  console.log('       levels: ' + r.level.options.join(', '));
  console.log('       hint: ' + r.level.hint.join(' | '));
  check('Comparison Fidelity is a list of levels from "Rough estimate (64x36)" over "Exact match (512x288)" to the track\'s own "720p (1280x720)", each with the size it compares at',
    r.level.options.join('|') === 'Rough estimate (64x36)|Estimate (96x56)|Loose comparison (128x72)|Comparison (192x108)|Close comparison (256x144)|Near exact match (384x216)|Exact match (512x288)|720p (1280x720)',
    r.level);
  check('a track of 720p is offered nothing finer than 720p', !r.level.options.some((o) => /1080p|1440p|2160p|Source size/.test(o)), r.level.options);
  check('it opens on "Loose comparison"', r.level.value === 'loose' && r.level.chosen === 'loose', r.level);
  const tints = r.level.tints.map(rgb);
  check('the levels are tinted: light green first, green for Loose comparison, yellow for Close comparison, towards orange after it',
    tints[0][1] > 230 && tints[0][0] > 180 && tints[2][1] > 180 && tints[2][0] < 100 && tints[4][0] > 220 && tints[4][1] > 200 && tints[4][2] < 100
    && tints[6][0] > 230 && tints[6][1] < tints[4][1] && r.level.inks.every((ink) => rgb(ink).join(',') === '17,17,20'), r.level);
  check('and 720p is orange', tints[7][0] > 230 && tints[7][1] > 110 && tints[7][1] < 150 && tints[7][2] < 60, tints[7]);
  check('the closed list has the chosen level\'s colour', rgb(r.level.box).join(',') === tints[2].join(','), r.level);
  check('a ? behind it says what is compared and about how long a minute of video takes',
    r.level.ask && r.level.hint.length === 3 && r.level.hint[0] === 'Compares the picture at 128 x 72. One pixel of that is about 10 x 10 pixels of this track'
    && /^A search takes (under a second|about [\d.]+ s) per minute of video$/.test(r.level.hint[1])
    && /^Searching the same stretch again takes (under a second|about [\d.]+ s)$/.test(r.level.hint[2]), r.level.hint);
  check('Minimum loop length stands under Current frame and Search until, with a magenta circle of its own',
    r.least.after === 'loop-info__grid' && r.least.until === 'Search until:' && r.least.dot === 'rgb(255, 77, 225)' && r.least.label === 'Minimum loop length:' && r.least.hint === 0, r.least);
  check('Cut, Copy and Confirm cannot be pressed before a loop is chosen', r.confirm === true && r.modes.every((m) => m[1] === true), r);
  await popWindow();
  const popClick = clickOn(pop);
  const popDrag = dragOn(pop);

  // ---- the settings and the moments between the picture's sides ----
  const edges = async () => run(`const c = loopCanvas.getBoundingClientRect();
    const box = (n) => Math.round(n.getBoundingClientRect().right);
    const slider = loopLeastSlider.getBoundingClientRect();
    const end = loopEndBox.parentElement.querySelector('.loop-dot').getBoundingClientRect();
    return { canvas: [Math.round(c.left), Math.round(c.right)],
      settings: [Math.round(loopTitle.parentElement.querySelector('.loop-settings').getBoundingClientRect().left), Math.round(loopTitle.parentElement.querySelector('.loop-settings').getBoundingClientRect().right)],
      info: [Math.round(loopTitle.parentElement.querySelector('.loop-info').getBoundingClientRect().left), Math.round(loopTitle.parentElement.querySelector('.loop-info').getBoundingClientRect().right)],
      boxes: [loopLevel, loopNeedBox, loopOffsetBox, loopFromEnd, loopEndBox, loopRangeBox, loopLeastBox].map(box),
      slider: [Math.round(slider.left), Math.round(slider.right), Math.round(end.left), box(loopLeastBox) - loopLeastBox.getBoundingClientRect().width] };`);
  const near = (a, b) => Math.abs(a - b) <= 1;
  const inside = (e) => near(e.settings[0], e.canvas[0]) && near(e.settings[1], e.canvas[1]) && near(e.info[0], e.canvas[0]) && near(e.info[1], e.canvas[1]);
  let e = await edges();
  check('the settings and the moments reach from the picture\'s left side to its right', inside(e), e);
  check('every box, the list and the tick end on the picture\'s right side, the Search until box and the list beside their ? as well', e.boxes.every((x) => near(x, e.canvas[1])), e);
  check('the minimum loop length\'s slider fills the second column, from where End Frame starts to its box',
    near(e.slider[0], e.slider[2]) && e.slider[3] - e.slider[1] > 4 && e.slider[3] - e.slider[1] < 14, e);
  await pop.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 900, deviceScaleFactor: 1, mobile: false });
  await run('fitLoopWindow(); await window.__l.wait(300);');
  e = await edges();
  await pop.send('Emulation.clearDeviceMetricsOverride');
  await run('fitLoopWindow(); await window.__l.wait(300);');
  check('on a big window, where the picture is held by its height, they stay between its sides', inside(e) && e.canvas[1] - e.canvas[0] < 0.8 * 1800 - 50, e);

  box = await rectOf("loopLevel.parentElement.querySelector('.loop-ask__mark')");
  await mouseOn(pop)('mouseMoved', box.cx, box.cy, 'none');
  await pause(200);
  r = await run(`const popup = loopLevelHint; const b = popup.getBoundingClientRect(); const m = loopLevel.getBoundingClientRect();
    return { shown: getComputedStyle(popup).display, below: b.top >= m.bottom, inside: b.left >= 0 && b.right <= window.__l.popWidth(), top: b.top };`);
  await mouseOn(pop)('mouseMoved', 5, 5, 'none');
  check('the hint opens under its ? while the pointer is on it, inside the window', r.shown === 'block' && r.below && r.inside, r);

  // ---- the handles and the boxes ----
  let p0 = await run('return window.__l.at(0);');
  let p1 = await run('return window.__l.at(2);');
  box = await rectOf("loopHandles.querySelector('[data-handle=\"start\"]')");
  await popDrag(box.cx, box.y + 4, p1.x);
  r = await run('return window.__l.loop();');
  check('the green handle dragged sets the start frame, on a frame', Math.abs(r.start - 2) < 0.05 && Math.abs(r.start * 30 - Math.round(r.start * 30)) < 1e-3, r);
  await run("loopStartBox.focus(); window.__l.set(loopStartBox, '0.5'); loopStartBox.blur(); await window.__l.wait(300);");
  r = await run('return { loop: window.__l.loop(), box: loopStartBox.value, no: loopStartNo.textContent, now: loopNowBox.value };');
  check('a time typed into Start Frame sets it, shown as a time with its frame number',
    r.loop.start === 0.5 && r.box === '0:00.500' && r.no === '#16', r);
  check('the white handle went with it, so the picture shows the frame', r.loop.now === 0.5 && r.now === '0:00.500', r);
  p1 = await run('return window.__l.at(6);');
  await popClick(p1.x, p1.y);
  r = await run('return window.__l.loop();');
  check('a click on the track moves the white handle only', Math.abs(r.now - 6) < 0.05 && r.start === 0.5, r);
  const was = r.now;
  await key(pop, 'ArrowRight', 'ArrowRight', 39);
  await pause(200);
  r = await run('return window.__l.loop();');
  check('Right steps it one frame on', Math.abs(r.now - was - 1 / 30) < 1e-4, { was, now: r.now });
  await key(pop, 'ArrowLeft', 'ArrowLeft', 37);
  await key(pop, 'ArrowLeft', 'ArrowLeft', 37);
  await pause(200);
  r = await run('return window.__l.loop();');
  check('and Left back again', Math.abs(r.now - was + 1 / 30) < 1e-4, { was, now: r.now });

  // ---- the minimum loop length: its bar, and the search range by it ----
  r = await run(`const least = loopHandles.querySelector('[data-handle="least"]');
    const now = loopHandles.querySelector('[data-handle="now"]');
    const head = (n) => n.querySelector('span').getBoundingClientRect();
    return { max: Number(loopLeastSlider.max) / 10, off: loopLeastSlider.disabled, bar: window.__l.bar(),
      colour: getComputedStyle(least).color, line: getComputedStyle(least, '::before').width,
      heads: [head(least).top, head(now).top, head(least).height, head(now).height],
      centred: Math.abs((head(least).left + head(least).right) / 2 - (least.getBoundingClientRect().left + 5.5)) < 1,
      mark: document.querySelectorAll('.loop-least-mark, #loopLeastBar').length };`);
  check('the minimum loop length runs up to the track\'s end less the start frame', Math.abs(r.max - Math.floor((320 / 30 - 0.5) * 10) / 10) < 1e-6 && !r.off, r);
  check('a magenta handle stands where the minimum loop length reaches from the start frame, its head at the playhead\'s height, its line one pixel down the middle',
    Math.abs(r.bar.at - (0.5 + 1 - 1 / 30)) < 0.02 && r.colour === 'rgb(255, 77, 225)' && r.line === '1px' && r.heads[0] === r.heads[1]
    && r.heads[2] === r.heads[3] && r.centred && r.mark === 0 && r.bar.out === null && !r.bar.red && r.bar.search, r);
  // The ? past the search range's box, and its hint on hover.
  r = await run(`const ask = loopRangeRow.querySelector('.loop-ask__mark');
    const b = ask.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, right: b.left - loopRangeBox.getBoundingClientRect().right,
      text: loopRangeRow.querySelector('.loop-ask__pop').textContent, shown: getComputedStyle(loopRangeRow.querySelector('.loop-ask__pop')).display };`);
  await mouseOn(pop)('mouseMoved', r.x, r.y, 'none');
  await pause(200);
  let shown = await run(`const p = loopRangeRow.querySelector('.loop-ask__pop'); const b = p.getBoundingClientRect();
    return { display: getComputedStyle(p).display, inside: b.left >= 0 && b.right <= window.innerWidth && b.top >= 0 };`);
  await mouseOn(pop)('mouseMoved', 5, 5, 'none');
  check('a ? stands right of the Search until box, out past it, and shows "Limits how far the search extends to matching frames" while the pointer is on it',
    r.right > 2 && r.text === 'Limits how far the search extends to matching frames' && r.shown === 'none' && shown.display === 'block' && shown.inside, { r, shown });
  // The minimum loop length's handle dragged.
  box = await rectOf("loopHandles.querySelector('[data-handle=\"least\"]')");
  p1 = await run('return window.__l.at(0.5 + 2 - 1 / 30);');
  await popDrag(box.cx, box.y + 19, p1.x);
  r = await run('return { loop: window.__l.loop(), bar: window.__l.bar(), box: loopLeastBox.value, slider: loopLeastSlider.value };');
  check('dragged, the magenta handle sets the minimum loop length, to the tenth', r.loop.least === 2 && r.box === '2.0' && r.slider === '20'
    && Math.abs(r.bar.at - (0.5 + 2 - 1 / 30)) < 0.02 && Math.abs(r.loop.now - r.bar.at) < 0.02, r);
  await key(pop, 'ArrowRight', 'ArrowRight', 39);
  await pause(200);
  r = await run('return window.__l.loop();');
  check('and Right then lengthens it by a tenth', r.least === 2.1, r);
  await run('window.__l.set(loopLeastSlider, 10); await window.__l.wait(150);');

  // ---- Shift and Ctrl for a finer drag ----
  r = await run(`const h = loopFineHint.getBoundingClientRect(); const t = loopTimeline.getBoundingClientRect();
    return { text: loopFineHint.textContent, below: h.top >= t.bottom - 1, right: Math.abs(h.right - t.right) < 12 && getComputedStyle(loopFineHint).textAlign === 'right',
      words: loopFineHint.textContent.length };`);
  check('under the timeline on the right: "Hold Shift while dragging for 10x finer control, Ctrl for 100x"',
    r.text === 'Hold Shift while dragging for 10x finer control, Ctrl for 100x' && r.below && r.right, r);
  const fineDrag = async (modifiers, px) => {
    const node = await rectOf("loopHandles.querySelector('[data-handle=\"range\"]')");
    const m = (type, x) => pop.send('Input.dispatchMouseEvent', { type, x, y: node.y + 13, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1, modifiers });
    const before = await run('return window.__l.loop().range;');
    await m('mouseMoved', node.cx);
    await m('mousePressed', node.cx);
    const pressed = await run('return window.__l.loop().range;');
    for (let i = 1; i <= 10; i += 1) {
      await m('mouseMoved', node.cx - (px * i) / 10);
      await pause(20);
    }
    const during = await run('return loopFineHint.textContent;');
    await m('mouseReleased', node.cx - px);
    await pause(150);
    const after = await run('return { range: window.__l.loop().range, hint: loopFineHint.textContent, perPixel: (loopS.clipTo - loopS.clipFrom) / (loopTimeline.getBoundingClientRect().width - 2 * LOOP_PAD) };');
    return { before, pressed, moved: pressed - after.range, during, after };
  };
  const plainDrag = await fineDrag(0, 200);
  const shiftDrag = await fineDrag(8, 200);
  const ctrlDrag = await fineDrag(2, 600);
  console.log('       200 px: ' + plainDrag.moved.toFixed(3) + ' s, with Shift: ' + shiftDrag.moved.toFixed(3) + ' s; 600 px with Ctrl: ' + ctrlDrag.moved.toFixed(3) + ' s');
  check('a handle dragged 200 px goes 200 px worth of the track', Math.abs(plainDrag.moved - 200 * plainDrag.after.perPixel) < 0.05 && plainDrag.during === r.text, plainDrag);
  check('with Shift held a tenth of that, and the hint says so while it is held',
    Math.abs(shiftDrag.moved - 20 * shiftDrag.after.perPixel) < 0.05 && shiftDrag.during === 'Fine dragging: 10x slower' && shiftDrag.after.hint === r.text, shiftDrag);
  check('with Ctrl a hundredth: 600 px are six pixels\' worth', Math.abs(ctrlDrag.moved - 6 * ctrlDrag.after.perPixel) < 0.05 && ctrlDrag.during === 'Fine dragging: 100x slower', ctrlDrag);
  await run("loopRangeBox.focus(); window.__l.set(loopRangeBox, '10.6'); loopRangeBox.blur(); await window.__l.wait(200);");
  box = await rectOf("loopHandles.querySelector('[data-handle=\"range\"]')");
  p1 = await run('return window.__l.at(1);');
  await popDrag(box.cx, box.y + 4, p1.x);
  r = await run(`return { loop: window.__l.loop(), bar: window.__l.bar(), hatch: getComputedStyle(loopOut).backgroundImage.slice(0, 25),
    red: [loopLeastRow.querySelector('.loop-time__label'), loopRangeRow.querySelector('.loop-time__label'), loopLeastBox, loopRangeBox]
      .map((n, i) => (i < 2 ? getComputedStyle(n).color : getComputedStyle(n).borderTopColor)) };`);
  check('the search range can be dragged nearer to the start frame than the minimum loop length',
    Math.abs(r.loop.range - 1) < 0.05 && r.loop.least === 1, r.loop);
  check('the stretch from it to the bar is then hatched red as out of range',
    r.bar.out && Math.abs(r.bar.out[0] - r.loop.range) < 0.02 && Math.abs(r.bar.out[1] - (0.5 + 1 - 1 / 30)) < 0.02 && /^repeating-linear-gradient/.test(r.hatch), r);
  check('the Minimum loop length row and the Search until row are red, and nothing can be searched',
    r.red.every((c) => c === 'rgb(240, 112, 112)') && !r.bar.search, r);
  await run("loopRangeBox.focus(); window.__l.set(loopRangeBox, '1.467'); loopRangeBox.blur(); await window.__l.wait(200);");
  r = await run('return { loop: window.__l.loop(), bar: window.__l.bar() };');
  check('typed onto the bar the hatching is gone and it can be searched, the rows still red',
    Math.abs(r.loop.range - 44 / 30) < 1e-4 && r.bar.out === null && r.bar.search && r.bar.red, r);
  r = await run(`loopRangeBox.focus(); window.__l.set(loopRangeBox, '2'); loopRangeBox.blur(); await window.__l.wait(200);
    const clear = window.__l.bar();
    window.__l.set(loopLeastSlider, 30); await window.__l.wait(150);
    const three = { loop: window.__l.loop(), bar: window.__l.bar(), max: Number(loopLeastSlider.max) / 10 };
    window.__l.set(loopLeastSlider, 10); await window.__l.wait(150);
    loopRangeBox.focus(); window.__l.set(loopRangeBox, '10.6'); loopRangeBox.blur(); await window.__l.wait(200);
    return { clear, three, loop: window.__l.loop(), bar: window.__l.bar() };`);
  check('moved out past the bar the red is gone', !r.clear.red && r.clear.out === null && r.clear.search, r.clear);
  check('a minimum of 3 s moves the bar to 3 s from the start frame, past a search range at 2 s: hatched from 2 s to it',
    r.three.loop.least === 3 && r.three.loop.range === 2 && Math.abs(r.three.bar.at - (0.5 + 3 - 1 / 30)) < 0.02
    && r.three.bar.out && Math.abs(r.three.bar.out[0] - 2) < 0.02 && r.three.bar.red && !r.three.bar.search && r.three.max > 10, r.three);
  check('all put back: a minimum of 1.0 s, the search range at 10.6 s, nothing red',
    r.loop.start === 0.5 && r.loop.least === 1 && Math.abs(r.loop.range - 10.6) < 1e-4 && r.bar.search && !r.bar.red && r.bar.out === null, r);

  // ---- the search ----
  box = await seenRectOf('loopSearchBtn');
  await popClick(box.cx, box.cy);
  r = await run(`const first = { bar: !loopProgress.hidden, button: loopSearchBtn.hidden };
    const done = await window.__l.searched();
    const row = loopCards.getBoundingClientRect();
    return { first, loop: done, text: loopFoundText.textContent, found: !loopFound.hidden, rerun: !loopRerunBtn.hidden,
      rounds: [1, 2, 3].map((k) => window.__l.round(k)),
      cards: [...loopCards.querySelectorAll('.loop-card')].map((c) => [...c.children].map((n) => n.textContent)),
      flags: [...loopFlags.querySelectorAll('.loop-flag')].map((f) => f.textContent),
      flagColour: getComputedStyle(loopFlags.querySelector('.loop-flag b')).backgroundColor,
      row: { left: row.left, right: row.right, scroll: loopCards.scrollWidth, client: loopCards.clientWidth, wraps: getComputedStyle(loopCards).flexWrap,
        tops: [...loopCards.children].map((c) => Math.round(c.getBoundingClientRect().top)),
        lefts: [...loopCards.children].map((c) => Math.round(c.getBoundingClientRect().left)),
        rights: [...loopCards.children].map((c) => Math.round(c.getBoundingClientRect().right)),
        pics: [...loopCards.querySelectorAll('canvas')].map((c) => Math.round(c.getBoundingClientRect().right - c.parentElement.parentElement.getBoundingClientRect().right)) },
      wide: window.outerWidth };`);
  const n = r.loop.list.length;
  const foundFrames = r.loop.list.map((x) => x.frame);
  // V5.6.1. Every frame that is not within three frames of a round: the bars are somewhere else in it.
  const aware = await run(`const f = loopS.found; let worst = 0; let at = -1; let counted = 0;
    for (let i = f.ref + 30; i < f.times.length - 3; i++) {
      const d = (i + 1 - f.ref) % 80;
      if (d <= 3 || d >= 77) continue;
      counted += 1;
      const score = loopFinder.scoreAt(f, i, 5);
      if (score > worst) { worst = score; at = i; }
    }
    return { worst, at, counted, size: f.size };`);
  console.log('       the best match of a frame with the bars elsewhere: ' + aware.worst.toFixed(2) + '% (frame ' + aware.at + ' of ' + aware.counted + ')');
  check('a frame whose bars are somewhere else matches by little, however much of the picture stands still', aware.counted > 200 && aware.worst < 40, aware);
  check('the search compared at 128 by 72', aware.size.w === 128 && aware.size.h === 72, aware.size);
  console.log('       found ' + n + ': ' + r.loop.list.map((x) => x.score.toFixed(2) + '% ' + x.seconds.toFixed(3) + 's').join(', '));
  check('the search finds the three frames the picture comes round on, 80 frames apart, as its three best',
    n >= 3 && r.rounds.slice().sort().join(',') === '0,1,2' && r.loop.list.slice(0, 3).every((x) => x.score > 99), r.loop.list);
  check('up to ten frames are offered, the best first', n <= 10 && r.loop.list.every((x, i) => i === 0 || x.score <= r.loop.list[i - 1].score), r.loop.list);
  check('and it says how many, with Rerun search beside it', r.text === 'Found frames within search area: ' + n && r.found && r.rerun, r.text);
  const first = r.cards[r.rounds[0]];
  check('each found frame has a card: Matching to two places, its number, Duration, Frame, Play Loop',
    r.cards.length === n && r.cards.every((c) => /^Matching: \d+\.\d\d%$/.test(c[0])) && first[1] === String(r.rounds[0] + 1)
    && first[2] === 'Duration: 2.667 s' && first[3] === 'Frame: 0:03.133 (#95)' && first[4] === 'Play Loop', r.cards);
  check('and an orange handle with its number on the timeline',
    r.flags.join(',') === Array.from({ length: n }, (_, i) => i + 1).join(',') && r.flagColour === 'rgb(240, 160, 64)', r);
  check('no end frame is set until one is chosen', r.loop.end === null && r.loop.pick === null, r.loop);
  check('the cards stand in one row', r.row.wraps === 'nowrap' && r.row.tops.every((y) => y === r.row.tops[0]), r.row);
  check('no picture is wider than its card', r.row.pics.every((d) => d <= -8), r.row.pics);
  check('five or fewer: the row does not scroll', n > 5 || (r.row.scroll <= r.row.client && r.row.lefts[0] >= r.row.left), r.row);
  // Cards enough for five and one more, the last ones copies for the length of the check.
  r = await run(`const had = loopCards.children.length;
    while (loopCards.children.length < 7) loopCards.appendChild(loopCards.lastElementChild.cloneNode(true));
    await window.__l.wait(100);
    const row = loopCards.getBoundingClientRect();
    const rights = [...loopCards.children].map((c) => Math.round(c.getBoundingClientRect().right));
    const lefts = [...loopCards.children].map((c) => Math.round(c.getBoundingClientRect().left));
    const out = { left: row.left, right: row.right, lefts, rights, scroll: loopCards.scrollWidth, client: loopCards.clientWidth,
      bar: loopCards.offsetHeight - loopCards.clientHeight, overflow: getComputedStyle(loopCards).overflowX, wide: window.outerWidth };
    loopCards.scrollLeft = 99999;
    await window.__l.wait(100);
    out.end = Math.round(loopCards.lastElementChild.getBoundingClientRect().right);
    loopCards.scrollLeft = 0;
    while (loopCards.children.length > had) loopCards.lastElementChild.remove();
    return out;`);
  check('five cards fit across the window at its own width, the sixth does not',
    r.lefts[0] >= r.left && r.rights[4] <= r.right && r.rights[5] > r.right, r);
  check('and with more than five there is a bar under them to scroll the row with, as far as the last',
    r.overflow === 'auto' && r.scroll > r.client && r.bar > 4 && r.end <= r.right, r);

  // ---- Rerun search is seen to run ----
  box = await seenRectOf('loopRerunBtn');
  await popClick(box.cx, box.cy);
  r = await run(`const during = { bar: !loopProgress.hidden, found: loopFound.hidden, faint: getComputedStyle(loopCards).opacity };
    const before = ${JSON.stringify(foundFrames)};
    const done = await window.__l.searched();
    return { during, same: done.list.map((x) => x.frame).join(',') === before.join(','), bar: loopProgress.hidden, faint: getComputedStyle(loopCards).opacity };`);
  check('Rerun search shows its bar and dims the found frames while it runs', r.during.bar && r.during.found && Number(r.during.faint) < 1, r);
  check('and finds the same frames again', r.same && r.bar && Number(r.faint) === 1, r);

  // ---- the sliders change the list without a new search ----
  r = await run(`const found = loopS.found;
    const all = window.__l.loop().list.length;
    window.__l.set(loopNeedSlider, 90); await window.__l.wait(150);
    const three = window.__l.loop().list.length;
    const fits = loopCards.scrollWidth <= loopCards.clientWidth;
    window.__l.set(loopLeastSlider, 30); await window.__l.wait(150);
    const long = window.__l.loop();
    window.__l.set(loopLeastSlider, 10); window.__l.set(loopNeedSlider, 1); await window.__l.wait(700);
    return { all, three, fits, long: long.list.map((x) => x.seconds), least: long.least, same: loopS.found === found, back: window.__l.loop().list.length,
      k: window.__l.round(1), other: window.__l.round(2) };`);
  check('a requirement of 90% leaves the three that come round, and back at 1% the rest return, nothing searched anew',
    r.three === 3 && r.fits && r.back === r.all && r.same, r);
  check('a minimum loop length of 3 s leaves out the loop of 2.667 s', r.least === 3 && r.long.length === 2
    && r.long.map((x) => Math.round(x * 30)).sort((a, b) => a - b).join(',') === '160,240', r);
  const k = r.k;
  const other = r.other;

  // ---- the colour offset: how far off a pixel may be and still match ----
  r = await run(`const found = loopS.found;
    const list = () => window.__l.loop().list.map((x) => x.score);
    const at5 = list();
    window.__l.set(loopNeedSlider, 100); await window.__l.wait(150);
    const full5 = list();
    window.__l.set(loopOffsetSlider, 0); await window.__l.wait(150);
    const full0 = list();
    const text0 = loopCards.children.length ? loopCards.querySelector('.loop-card__title').textContent : '';
    window.__l.set(loopNeedSlider, 90); await window.__l.wait(150);
    const ninety0 = list();
    window.__l.set(loopNeedSlider, 1); await window.__l.wait(150);
    const low0 = list();
    loopOffsetBox.focus(); window.__l.set(loopOffsetBox, '100'); loopOffsetBox.blur(); await window.__l.wait(150);
    const all = list();
    window.__l.set(loopOffsetSlider, 5); await window.__l.wait(700);
    return { at5, full5, full0, text0, ninety0, low0, all, back: list(), same: loopS.found === found, box: loopOffsetBox.value };`);
  console.log('       100%/5%: ' + r.full5.join(' ') + '   100%/0%: ' + r.full0.join(' ') + '   90%/0%: ' + r.ninety0.join(' ') + '   1%/0%: ' + r.low0.join(' '));
  check('at 100% asked and an offset of 5% the three rounds are found, each 100.00%', r.full5.length === 3 && r.full5.every((x) => x === 100), r);
  check('at 100% and 0% only what is the very same picture is left, fewer of them',
    r.full0.length < r.full5.length && r.full0.every((x) => x === 100) && (!r.full0.length || r.text0 === 'Matching: 100.00%'), r);
  check('at 90% and 0% the three rounds are back, no longer all at 100%', r.ninety0.length === 3 && r.ninety0.some((x) => x < 100), r);
  check('a narrower offset never raises a match, a wider one never lowers it',
    r.low0.every((x, i) => i >= r.at5.length || x <= r.at5[0]) && r.all.every((x) => x === 100), r);
  check('the offset changes the list at once, nothing searched anew, and 5% gives the first list back',
    r.same && r.back.join(',') === r.at5.join(',') && r.box === '5', r);

  // ---- V5.6.1: another level ----
  await run('loopLevel.focus();');
  await key(pop, 'ArrowDown', 'ArrowDown', 40);
  await pause(300);
  r = await run(`return { level: loopS.level, value: loopLevel.value, listed: loopS.listed, search: !loopSearchBtn.hidden, cards: loopCards.children.length,
    saved: appSettings.loopFidelity, box: loopLevel.style.backgroundColor, tint: loopLevel.options[3].style.backgroundColor,
    hint: loopLevelHint.children[0].textContent };`);
  check('Down on the list chooses the next finer level, "Comparison", in its own colour, and the hint follows',
    r.level === 'plain' && r.value === 'plain' && r.box === r.tint && /192 x 108/.test(r.hint), r);
  check('the found frames are dropped and the search button is back, since they were found at the other level',
    !r.listed && r.search && r.cards === 0, r);
  check('the level is kept for the next time', r.saved === 'plain', r);
  box = await seenRectOf('loopSearchBtn');
  await popClick(box.cx, box.cy);
  r = await run(`const done = await window.__l.searched();
    return { size: loopS.found.size, decoded: loopS.found.decoded, rounds: [1, 2, 3].map((k) => window.__l.round(k)), list: done.list };`);
  check('a search at it reads the track again, compares at 192 by 108 and finds the three rounds as its best',
    r.size.w === 192 && r.size.h === 108 && r.decoded && r.rounds.slice().sort().join(',') === '0,1,2' && r.list.slice(0, 3).every((x) => x.score > 99), r);
  r = await run(`window.__l.set(loopLevel, 'exact'); await window.__l.wait(200);
    const dropped = !loopS.listed;
    const began = performance.now();
    runLoopSearch();
    const done = await window.__l.searched();
    const fine = { size: loopS.found.size, rounds: [1, 2, 3].map((k) => window.__l.round(k)), top: done.list.slice(0, 3).map((x) => x.score), ms: Math.round(performance.now() - began - 700) };
    window.__l.set(loopLevel, 'plain'); await window.__l.wait(200);
    runLoopSearch();
    const back = await window.__l.searched();
    return { dropped, fine, back: back.list.length, k: window.__l.round(1), other: window.__l.round(2), level: loopS.level };`);
  console.log('       Exact match: ' + r.fine.size.w + 'x' + r.fine.size.h + ', ' + r.fine.ms + ' ms for the search, best ' + r.fine.top.join(' '));
  check('"Exact match" compares at 512 by 288 and finds the three rounds too',
    r.dropped && r.fine.size.w === 512 && r.fine.size.h === 288 && r.fine.rounds.slice().sort().join(',') === '0,1,2' && r.fine.top.every((x) => x > 99), r);
  const k2 = r.k;
  const other2 = r.other;

  // ---- a found frame chosen ----
  box = await seenRectOf(`loopCards.querySelectorAll('.loop-card canvas')[${k2}]`);
  await popClick(box.cx, box.cy);
  r = await run(`const card = loopCards.querySelectorAll('.loop-card')[${k2}];
    return { loop: window.__l.loop(), border: getComputedStyle(card).borderColor, no: getComputedStyle(card.querySelector('.loop-card__no')).backgroundColor,
      flag: getComputedStyle(loopFlags.querySelectorAll('.loop-flag b')[${k2}]).backgroundColor, other: getComputedStyle(loopFlags.querySelectorAll('.loop-flag b')[${other2}]).backgroundColor,
      endBox: loopEndBox.value, confirm: loopConfirmBtn.disabled, modes: [...loopModeBox.querySelectorAll('button')].map((b) => b.disabled), result: loopResult() };`);
  check('a click on a found frame chooses it: its border green, its number and its handle yellow',
    r.border === 'rgb(120, 200, 140)' && r.no === 'rgb(245, 216, 74)' && r.flag === 'rgb(245, 216, 74)' && r.other === 'rgb(240, 160, 64)', r);
  check('it is the end frame now, the white handle is on it, and Cut, Copy and Confirm can be pressed',
    Math.abs(r.loop.end - 94 / 30) < 1e-4 && r.loop.now === r.loop.end && r.endBox === '0:03.133' && !r.confirm && r.modes.every((d) => !d), r);
  check('the loop is 80 frames from 0.5 s', r.result.from === 0.5 && Math.abs(r.result.seconds - 80 / 30) < 1e-5, r.result);

  // ---- Play Loop: every step one frame, and the jump back in its place ----
  r = await run(`const log = [];
    const ctx = loopCanvas.getContext('2d');
    const draw = ctx.drawImage.bind(ctx);
    // Which frame a picture was is the white handle's place, set right after it is drawn:
    // read as the next one is drawn.
    ctx.drawImage = function (src, ...rest) {
      if (loopS && loopS.playing === 'loop' && loopS.loop.phase !== 'keep') {
        if (log.length) log[log.length - 1].at = loopS.nowAt;
        log.push({ t: performance.now(), at: null });
      }
      return draw(src, ...rest);
    };
    const play = loopCards.querySelectorAll('.loop-card__play')[${k2}];
    play.click();
    await window.__l.wait(1200);
    const label = play.textContent;
    const main = loopPlayBtn.textContent;
    await window.__l.wait(7000);
    const playing = loopS.playing;
    play.click();
    await window.__l.wait(400);
    delete ctx.drawImage;
    log.pop();
    // The jumps back: a picture more than a second earlier than the one before it.
    const jumps = [];
    const gaps = [];
    for (let i = 1; i < log.length; i++) {
      if (log[i].at < log[i - 1].at - 1) jumps.push({ from: log[i - 1].at, to: log[i].at, ms: Math.round(log[i].t - log[i - 1].t) });
      else if (Math.abs(log[i].at - log[i - 1].at) > 0.004) gaps.push(log[i].t - log[i - 1].t);
    }
    gaps.sort((x, y) => x - y);
    // And every other step is to the very next frame.
    let steps = 0;
    let odd = 0;
    for (let i = 1; i < log.length; i++) {
      const d = Math.round((log[i].at - log[i - 1].at) * 30);
      if (log[i].at < log[i - 1].at - 1) continue;
      steps += 1;
      if (d !== 1) odd += 1;
    }
    return { label, main, playing, after: loopS.playing, back: play.textContent, jumps, steps, odd, most: Math.round(gaps[gaps.length - 1]), middle: Math.round(gaps[gaps.length >> 1]), draws: log.length };`);
  check('Play Loop plays the loop round, and the button stops it again', r.playing === 'loop' && r.label === 'Stop Loop' && r.main === 'Pause'
    && r.after === '' && r.back === 'Play Loop', r);
  check('at each jump back the last frame is followed by the first, a frame\'s time later',
    r.jumps.length >= 2 && r.jumps.every((j) => Math.abs(j.from - 94 / 30) < 1e-3 && Math.abs(j.to - 0.5) < 1e-3 && j.ms >= 15 && j.ms <= 60), r.jumps);
  check('every other step is to the very next frame, none left out and none twice', r.steps > 150 && r.odd === 0, r);
  check('and no picture stands longer than two frames anywhere in it', r.most <= 70 && r.middle >= 25 && r.middle <= 45, r);

  // ---- Copy from original ----
  let before = await run('return window.__l.state();');
  box = await seenRectOf('loopConfirmBtn');
  await popClick(box.cx, box.cy);
  await pause(400);
  r = await run('return { open: !loopModal.hidden, layers: window.__l.state(), selected: selectedLayerId, undo: undoCounts().undo };');
  const orig = r.layers.find((l) => l.id === id);
  const copy = r.layers.find((l) => l.type === 'video' && l.id !== id);
  const voice = r.layers.find((l) => l.type === 'audio' && l.groupId === (copy && copy.groupId));
  check('Confirm with Copy closes the window and leaves the original as it was',
    !r.open && orig.start === 0 && Math.abs(orig.duration - before.find((l) => l.id === id).duration) < 1e-6 && orig.sourceIn === 0, r);
  check('the loop is a new track on a new row straight above it, at its own moment',
    copy && copy.lane === 0 && orig.lane === 1 && copy.start === 0.5 && copy.sourceIn === 0.5 && Math.abs(copy.duration - 80 / 30) < 1e-5 && r.selected === copy.id, copy);
  check('with its sound on a new row under the original\'s, a group of their own',
    voice && voice.lane === 1 && voice.start === 0.5 && Math.abs(voice.duration - 80 / 30) < 1e-5 && copy.groupId !== orig.groupId, voice);
  r = await run('undoRedo(false); await window.__l.wait(200); return window.__l.state();');
  check('one undo takes the copy away again', r.length === 2 && r.every((l) => l.lane === 0), r);

  // ---- from the end frame, and Cut original ----
  await run(`openLoop(${JSON.stringify(id)}); await window.__l.wait(1200);`);
  await popWindow();
  const click2 = clickOn(pop);
  r = await run('return { level: loopS.level, value: loopLevel.value, box: loopLevel.style.backgroundColor, tint: loopLevel.options[3].style.backgroundColor };');
  check('opened again, the window is on the level used last', r.level === 'plain' && r.value === 'plain' && r.box === r.tint, r);
  box = await rectOf('loopFromEnd');
  await click2(box.cx, box.cy);
  r = await run('return { ...window.__l.loop(), bar: window.__l.bar() };');
  check('ticked, the end frame is the one set, on the last frame, and the search range is at the start',
    r.fromEnd && r.start === null && Math.abs(r.end - 319 / 30) < 1e-4 && r.range === 0, r);
  check('and the bar stands a minimum loop length before the end frame\'s end', Math.abs(r.bar.at - (320 / 30 - 1)) < 0.02 && !r.bar.red, r.bar);
  await run("loopEndBox.focus(); window.__l.set(loopEndBox, '8'); loopEndBox.blur(); await window.__l.wait(200);");
  box = await seenRectOf('loopSearchBtn');
  await click2(box.cx, box.cy);
  r = await run('const loop = await window.__l.searched(); return { ...loop, rounds: [1, 2, 3].map((k) => window.__l.round(k)) };');
  check('the search then finds the frames to start on, each a round earlier',
    r.list.length >= 3 && Math.abs(r.end - 8) < 1e-4 && r.rounds.slice().sort().join(',') === '0,1,2'
    && Math.abs(r.list[r.rounds[0]].at - (8 + 1 / 30 - 80 / 30)) < 1e-4, r);
  box = await seenRectOf(`loopCards.querySelectorAll('.loop-card canvas')[${r.rounds[1]}]`);
  await click2(box.cx, box.cy);
  box = await seenRectOf("loopModeBox.querySelector('[data-mode=\"cut\"]')");
  await click2(box.cx, box.cy);
  r = await run('return { loop: window.__l.loop(), result: loopResult() };');
  check('the one two rounds long chosen and Cut original picked', r.loop.mode === 'cut' && Math.abs(r.loop.start - (8 + 1 / 30 - 160 / 30)) < 1e-4, r);
  const want = r.result;
  box = await seenRectOf('loopConfirmBtn');
  await click2(box.cx, box.cy);
  await pause(400);
  r = await run('return { open: !loopModal.hidden, layers: window.__l.state() };');
  const cutV = r.layers.find((l) => l.type === 'video');
  const cutA = r.layers.find((l) => l.type === 'audio');
  check('Confirm with Cut cuts the original down to the loop where it stands, its sound with it, and adds nothing',
    !r.open && r.layers.length === 2 && Math.abs(cutV.sourceIn - want.from) < 1e-6 && Math.abs(cutV.start - want.from) < 1e-6
    && Math.abs(cutV.duration - 160 / 30) < 1e-5 && Math.abs(cutA.start - cutV.start) < 1e-6 && Math.abs(cutA.duration - cutV.duration) < 1e-5, r.layers);
  r = await run('undoRedo(false); await window.__l.wait(200); return window.__l.state();');
  check('one undo gives the whole track back', r.length === 2 && r[0].start === 0 && Math.abs(r[0].duration - 320 / 30) < 1e-5, r);

  // ---- a frame set by hand, and the window going when its track changes ----
  await run(`openLoop(${JSON.stringify(id)}); await window.__l.wait(1200);`);
  await run("loopEndBox.focus(); window.__l.set(loopEndBox, '4'); loopEndBox.blur(); await window.__l.wait(200);");
  r = await run('return { loop: window.__l.loop(), confirm: loopConfirmBtn.disabled };');
  check('an end frame typed by hand, with no search, is a loop to confirm too', r.loop.pick === 'hand' && r.loop.end === 4 && !r.confirm, r);
  r = await run(`setLayers(timelineModel.trimGroup(layers, ${JSON.stringify(id)}, 'end', 9)); await window.__l.wait(300);
    const gone = loopModal.hidden; undoRedo(false); setLayers(timelineModel.trimGroup(layers, ${JSON.stringify(id)}, 'end', 99)); return gone;`);
  check('the track cut another way under the window closes the window', r === true, r);

  // ---- V5.6.2: a track at its own size, too large to hold ----
  if (!fs.existsSync(LARGE)) {
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-stream_loop', '3', '-i', W + '/long1080.mp4', '-c', 'copy', '-an', LARGE]);
  }
  r = await run('return window.__l.fresh(' + JSON.stringify(LARGE) + ')');
  const large = r.id;
  await run(`openLoop(${JSON.stringify(large)}); await window.__l.wait(1500);`);
  await popWindow();
  const click4 = clickOn(pop);
  r = await run(`const last = loopLevel.options[loopLevel.options.length - 1];
    const before = loopS.level;
    window.__l.set(loopLevel, 'p1080'); await window.__l.wait(200);
    return { options: [...loopLevel.options].map((o) => o.textContent), tint: last.style.backgroundColor, ink: last.style.color, before,
      level: loopS.level, box: loopLevel.style.backgroundColor, boxInk: loopLevel.style.color, hint: [...loopLevelHint.children].map((n) => n.textContent),
      frames: loopS.frames };`);
  console.log('       levels: ' + r.options.slice(-3).join(', ') + '   hint: ' + r.hint.join(' | '));
  const red = rgb(r.tint);
  check('a track of 1080p has the levels up to "1080p (1920x1080)" and none past it',
    r.options.length === 9 && r.options[7] === '720p (1280x720)' && r.options[8] === '1080p (1920x1080)', r.options);
  check('1080p is red with white writing, in the list and on the closed list once chosen',
    red[0] > 200 && red[1] < 80 && red[2] < 80 && rgb(r.ink).join(',') === '255,255,255' && r.level === 'p1080' && r.box === r.tint && rgb(r.boxInk).join(',') === '255,255,255', r);
  check('its hint says every pixel is compared, and about how long that takes',
    r.hint[0] === 'Compares every pixel of the picture: 1920 x 1080' && /^A search takes about [\d.]+ (s|min) per minute of video$/.test(r.hint[1])
    && /^Searching the same stretch again takes about [\d.]+ (s|min)$/.test(r.hint[2]), r.hint);
  // Stopped in the middle, and then let run.
  box = await seenRectOf('loopSearchBtn');
  await click4(box.cx, box.cy);
  await pause(700);
  r = await run('return { searching: loopS.searching, bar: !loopProgress.hidden, text: loopProgressText.textContent };');
  box = await seenRectOf('loopStopBtn');
  await click4(box.cx, box.cy);
  await pause(600);
  const halted = await run('return { searching: loopS.searching, listed: loopS.listed, search: !loopSearchBtn.hidden, note: loopS.note };');
  check('a search at it shows its bar, and Stop ends it with nothing found and no complaint',
    r.searching && r.bar && !halted.searching && !halted.listed && halted.search && halted.note === '', { r, halted });
  box = await seenRectOf('loopSearchBtn');
  let began = Date.now();
  await click4(box.cx, box.cy);
  r = await run(`const done = await window.__l.searched();
    const f = loopS.found;
    return { list: done.list, held: f.held, threads: f.threads, size: f.size, decoded: f.decoded, frames: f.times.length };`);
  const tookFirst = Date.now() - began - 700;
  const rounds = r.list.filter((x) => x.score > 99).map((x) => Math.round(x.seconds * 30)).sort((a, b) => a - b);
  check('the search compares all its frames at 1920 by 1080 while it reads them, holding none',
    r.size.w === 1920 && r.size.h === 1080 && r.held === false && r.decoded && r.frames >= 715, r);
  check('and finds the three frames the picture comes round on, 180 frames apart, each 100.00%', rounds.join(',') === '180,360,540', r.list);
  box = await seenRectOf('loopRerunBtn');
  began = Date.now();
  await click4(box.cx, box.cy);
  const again = await run(`const done = await window.__l.searched(); return { list: done.list.map((x) => x.frame), decoded: loopS.found.decoded };`);
  const tookAgain = Date.now() - began - 700;
  console.log('       1080p, ' + r.frames + ' frames on ' + r.threads + ' threads: ' + tookFirst + ' ms, and again ' + tookAgain + ' ms');
  check('Rerun search reads the track again and finds the same frames', again.decoded && again.list.join(',') === r.list.map((x) => x.frame).join(','), again);
  await run(`window.__l.set(loopLevel, 'p720'); await window.__l.wait(200); runLoopSearch();`);
  r = await run(`const done = await window.__l.searched();
    const f = loopS.found;
    const out = { held: f.held, threads: f.threads, size: f.size, rounds: done.list.filter((x) => x.score > 99).map((x) => Math.round(x.seconds * 30)).sort((a, b) => a - b) };
    window.__l.set(loopLevel, 'loose'); await window.__l.wait(200);
    cancelLoop();
    return out;`);
  check('at 720p the same track is still small enough to hold, and the rounds are found there too',
    r.held === true && r.size.w === 1280 && r.size.h === 720 && r.rounds.join(',') === '180,360,540', r);

  // ---- a cut loop exported: the file's frames are the loop's, each once ----
  r = await run('return window.__l.fresh(' + JSON.stringify(COUNTED) + ')');
  const counted = r.id;
  await run(`openLoop(${JSON.stringify(counted)}); await window.__l.wait(1200);`);
  await popWindow();
  const click3 = clickOn(pop);
  await run("loopStartBox.focus(); window.__l.set(loopStartBox, '1.2'); loopStartBox.blur(); await window.__l.wait(200);");
  await run('window.__l.set(loopNeedSlider, 90); await window.__l.wait(150);');
  box = await seenRectOf('loopSearchBtn');
  await click3(box.cx, box.cy);
  r = await run(`const loop = await window.__l.searched();
    const text = loopFoundText.textContent;
    window.__l.set(loopNeedSlider, 1); await window.__l.wait(700);
    const low = window.__l.loop();
    return { loop, text, low: low.list.map((x) => x.score), lowText: loopFoundText.textContent,
      titles: [...loopCards.querySelectorAll('.loop-card__title')].map((n) => n.textContent),
      row: { scroll: loopCards.scrollWidth, client: loopCards.clientWidth, right: loopCards.getBoundingClientRect().right,
        rights: [...loopCards.children].map((c) => Math.round(c.getBoundingClientRect().right)) } };`);
  check('on a track that never comes round nothing matches by 90%, and the window says so',
    r.loop.list.length === 0 && /^Found frames within search area: 0\. No frame matches by 90% or more\.$/.test(r.text), r);
  console.log('       at 1%: ' + r.low.map((x) => x.toFixed(2) + '%').join(', '));
  check('the requirement lowered to 1% offers the best there are, ten at most, with no new search',
    r.low.length <= 10 && r.lowText === 'Found frames within search area: ' + r.low.length
    && r.titles.every((text, i) => text === 'Matching: ' + r.low[i].toFixed(2) + '%'), r);
  if (r.low.length > 5) {
    check('more than five of them: five across, and a bar to scroll the rest', r.row.rights[4] <= r.row.right && r.row.rights[5] > r.row.right && r.row.scroll > r.row.client, r.row);
  }
  await run("loopEndBox.focus(); window.__l.set(loopEndBox, '2.5'); loopEndBox.blur(); await window.__l.wait(200);");
  box = await seenRectOf("loopModeBox.querySelector('[data-mode=\"cut\"]')");
  await click3(box.cx, box.cy);
  r = await run('return { loop: window.__l.loop(), result: loopResult() };');
  check('a loop set by hand from frame 37 to frame 76', r.loop.start === 1.2 && r.loop.end === 2.5 && Math.abs(r.result.seconds - 40 / 30) < 1e-5, r);
  box = await seenRectOf('loopConfirmBtn');
  await click3(box.cx, box.cy);
  await pause(400);
  const file = OUT + '/cut.mp4';
  fs.rmSync(file, { force: true });
  r = await run(`const v = layers.find((l) => l.type === 'video');
    setLayers(timelineModel.moveGroup(layers, v.id, 0));
    const prepared = await exportLayers();
    if (!prepared.ok) return prepared;
    const done = await window.lwclipper.compose(prepared.layers, projectFrame(), { start: 0, end: timelineModel.totalDuration(layers) }, ${JSON.stringify(file)}, 0, 'cpu');
    return { ...done, total: timelineModel.totalDuration(layers) };`);
  check('the cut loop exports', r && r.ok, r);
  if (r && r.ok) {
    const out = frames(file);
    const source = frames(COUNTED);
    const which = matched(out, source);
    const wanted = Array.from({ length: 40 }, (_, i) => 36 + i);
    check('the file is the loop\'s 40 frames, the first to the last, each once', which.join(',') === wanted.join(','), which);
  }
  await run('undoRedo(false); await window.__l.wait(200);');
  await run('appSettings.loopFidelity = null; await window.lwclipper.setSettings({ loopFidelity: null });');

  if (pop) pop.close();
  cdp.close();
  const failed = checks.filter((c) => !c.ok);
  console.log('\n' + checks.length + ' checks, ' + failed.length + ' failed' + (failed.length ? ': ' + failed.map((c) => c.name).join(' | ') : '') + '.');
  process.exit(failed.length ? 1 : 0);
})().catch((err) => {
  console.error(String(err && err.stack ? err.stack : err));
  process.exit(1);
});
