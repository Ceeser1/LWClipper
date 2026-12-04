'use strict';

// The three editing modes of 5.7 run in the real window: what each one shows
// in the menu bar, on a row's head, on a clip, in the right click and in Crop
// and Mask, that the keys and drags of Expert's tools are plain in Advanced,
// and that a project made in Expert is the same picture in Advanced.
//
//   node dev/harness/mode57.js [shot]
//
// Needs the instance (instance.js start) and the media (media.js). With
// `shot` it also writes the window in each mode to work/out/mode57.

const fs = require('fs');
const { connect } = require('./cdp');
const { W, PART } = require('./lib');

const SRC = W + '/talk709.mp4';
const OUT = W + '/out/mode57';

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok });
  console.log((ok ? 'ok     ' : 'FAILED ') + name + (ok || detail === undefined ? '' : '   ' + JSON.stringify(detail)));
};

const ALT = 1;
const CTRL = 2;

const PAGE = `
window.__m = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  r3: (v) => Math.round(v * 1000) / 1000,
  video() {
    return layers.filter((l) => l.type === 'video' && l.kind !== 'gen').sort((a, b) => a.start - b.start);
  },
  async fresh(src, vfx) {
    if (typeof choiceCancelId !== 'undefined' && choiceCancelId) settleChoice(choiceCancelId);
    if (compositePlaying) pauseComposite();
    closeClipMenu();
    if (!cropModal.hidden) closeCrop();
    setLayers([]);
    loadProjectMarkers([]);
    const r = await window.lwclipper.describeMedia(src);
    if (!r || !r.ok) return { error: r };
    addLayerFromMedia('video', r.data, undefined, 0);
    const l = layers.find((x) => x.type === 'video');
    for (let i = 0; i < 100; i++) {
      const e = decoders.get(l.id);
      if (e && e.width) break;
      await this.wait(100);
    }
    // What only Expert makes: a VFX on the clip and a shape over it.
    setLayers(layers.map((x) => (x.id === l.id ? timelineModel.createLayer({ ...x, vfx }) : x)));
    const added = timelineModel.addGen(layers, GEN_KINDS.shape.starter(), 0, rowsOf('video'));
    if (added.inserted) laneRows.video = rowsOf('video') + 1;
    setLayers(added.layers);
    commitHistory();
    fitTimelineView();
    await this.wait(300);
    return { n: layers.length, vfx: timelineModel.vfxList(this.video()[0]).length, gen: layers.filter((x) => x.kind === 'gen').length };
  },
  async mode(mode) {
    await setEditingMode(mode, { maximize: false });
    await this.wait(300);
    return appSettings.editingMode;
  },
  /** The ids of a dropdown's entries, with the ticked ones. */
  menu(name) {
    const head = menuBar.querySelector('[data-menu="' + name + '"]');
    openMenu(head);
    const items = [...document.querySelectorAll('.menu-drop .menu-drop__item')];
    const out = { ids: items.map((i) => i.dataset.action), ticked: items.filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.dataset.action) };
    closeMenus();
    return out;
  },
  rect(selector) {
    const node = document.querySelector(selector);
    if (!node) return null;
    node.scrollIntoView({ block: 'nearest' });
    const r = node.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  },
  /** What the window shows of each tool. */
  seen() {
    const v = this.video()[0];
    const g = layers.find((x) => x.kind === 'gen');
    const clip = (id) => document.querySelector('.layer-clip[data-layer-id="' + id + '"]');
    const edge = clip(v.id).querySelector('.layer-clip__edge[data-edge="end"]');
    const dot = clip(v.id).querySelector('.clip-fade-dot--in');
    return {
      body: document.body.classList.contains('advanced'),
      mode: document.body.dataset.mode,
      select: editingModeSelect.value,
      menuBar: getComputedStyle(menuBar).display !== 'none',
      timeline: getComputedStyle(document.querySelector('.timeline-section')).display !== 'none',
      trim: getComputedStyle(document.querySelector('.trim-section')).display !== 'none',
      solo: document.querySelectorAll('.layer-toggle--solo').length,
      lock: document.querySelectorAll('.layer-toggle--lock').length,
      vfxMark: !!clip(v.id).querySelector('.clip-mark--vfx'),
      cropMark: !!clip(v.id).querySelector('.clip-mark--crop'),
      genMark: !!clip(g.id).querySelector('.clip-mark--gen'),
      edgeTitle: edge.title,
      dotTitle: dot.title,
      layers: layers.length,
    };
  },
  /** The labels of the menu that is up, and which kind it is. */
  popup() {
    const menu = document.querySelector('.clip-menu:not(.menu-drop):not(.menu-flyout)');
    if (!menu) return null;
    return { fade: menu.classList.contains('clip-menu--fade'),
      labels: [...menu.querySelectorAll(':scope > .clip-menu__item, :scope > .clip-menu__sub > .clip-menu__item, :scope > .clip-fade-choice')].map((b) => b.textContent.trim()) };
  },
  /** The views Crop and Mask has, opened on the clip and shut again. */
  async views() {
    const v = this.video()[0];
    seekComposite(1);
    openCrop(v.id);
    await this.wait(600);
    const shown = () => [...cropTabs.querySelectorAll('.crop-cycle__item')].filter((b) => !b.hidden && getComputedStyle(b).display !== 'none').map((b) => b.dataset.tab);
    const first = { tabs: shown(), on: cropTab };
    const round = [];
    for (let i = 0; i < 3; i++) {
      stepCropTab(1);
      await this.wait(150);
      round.push(cropTab);
    }
    showCropTab('mask');
    await this.wait(150);
    const asked = cropTab;
    closeCrop();
    await this.wait(200);
    return { ...first, round, asked };
  },
  /** The preview's own drawing of the frame at t, as a sum of its bytes. */
  async picture(t) {
    const f = projectFrame();
    const c = document.createElement('canvas');
    c.width = f.width; c.height = f.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    // Drawn until two drawings in a row are the same: the first one after a
    // seek can be of the frame the decoder was on before it.
    let last = null;
    for (let n = 0; n < 12; n += 1) {
      await seekDecodersTo(t + 0.03 / f.fps);
      await this.wait(300);
      ctx.clearRect(0, 0, c.width, c.height);
      paintLayers(ctx, c, t, null);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) sum = (sum + data[i] * ((i % 251) + 1)) % 2147483647;
      if (sum === last) return sum;
      last = sum;
    }
    return -1;
  },
};
'ready'`;

(async () => {
  const shots = process.argv.includes('shot');
  if (shots) fs.mkdirSync(OUT, { recursive: true });
  const cdp = await connect();
  const run = (code) => cdp.evaluate('(async () => { ' + code + ' })()');
  await cdp.evaluate(PAGE);
  await cdp.send('Page.bringToFront');

  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const mouse = (type, x, y, modifiers = 0, button = 'left') => cdp.send('Input.dispatchMouseEvent', {
    type, x, y, modifiers, button, clickCount: 1,
    buttons: type === 'mouseReleased' ? 0 : (button === 'right' ? 2 : 1),
  });
  const drag = async (x, y, dx, modifiers = 0) => {
    await mouse('mouseMoved', x, y, modifiers, 'none');
    await mouse('mousePressed', x, y, modifiers);
    for (let i = 1; i <= 8; i += 1) {
      await mouse('mouseMoved', x + (dx * i) / 8, y, modifiers);
      await pause(25);
    }
    await mouse('mouseReleased', x + dx, y, modifiers);
    await pause(250);
  };
  const click = async (x, y, button = 'left') => {
    await mouse('mouseMoved', x, y, 0, 'none');
    await mouse('mousePressed', x, y, 0, button);
    await mouse('mouseReleased', x, y, 0, button);
    await pause(250);
  };
  const press = async (k, code, vk, modifiers = 0) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    await pause(200);
  };
  const save = async (name) => {
    if (!shots) return;
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(OUT + '/' + name + '.png', Buffer.from(shot.result.data, 'base64'));
  };
  const has = (list, ...want) => want.every((w) => list.includes(w));
  const none = (list, ...want) => want.every((w) => !list.includes(w));

  const EXPERT_EDIT = ['edit.freeze', 'edit.join'];
  const EXPERT_PLAY = ['play.faster', 'play.slower', 'play.normal', 'play.marker'];
  const CUTS = ['edit.undo', 'edit.redo', 'edit.copy', 'edit.paste', 'edit.cut', 'edit.delete', 'edit.rippleDelete',
    'edit.duplicate', 'edit.selectAll', 'edit.split', 'edit.group'];
  const MODES = ['settings.modeEasy', 'settings.modeAdvanced', 'settings.modeExpert'];

  // ---- Expert: everything, as advanced editing was ----
  let r = await run('return window.__m.mode("expert");');
  check('the window is in Expert', r === 'expert', r);
  r = await run(`return window.__m.fresh(${JSON.stringify(SRC)}, ${JSON.stringify([{ kind: 'pixelate', shape: 'square', invert: false, box: PART }])});`);
  check('a clip with its sound, a VFX on it and a shape over it', r.n === 3 && r.vfx === 1 && r.gen === 1, r);
  const ids = await run('return { v: window.__m.video()[0].id, g: layers.find((x) => x.kind === "gen").id };');

  let seen = await run('return window.__m.seen();');
  check('Expert has the timeline and its menu bar', seen.body && seen.mode === 'expert' && seen.menuBar && seen.timeline && !seen.trim && seen.select === 'expert', seen);
  check('Expert: Solo and Lock on every row, the VFX button and the cogwheel on the clips',
    seen.solo === 3 && seen.lock === 3 && seen.vfxMark && seen.cropMark && seen.genMark, seen);
  check('Expert: the hints name the speed and the curve', /Ctrl/.test(seen.edgeTitle) && /Right click/.test(seen.dotTitle), seen);
  let edit = await run('return window.__m.menu("edit");');
  let play = await run('return window.__m.menu("playback");');
  let sets = await run('return window.__m.menu("settings");');
  check('Expert: Edit has the cuts, Freeze frame and Join', has(edit.ids, ...CUTS, ...EXPERT_EDIT), edit.ids);
  check('Expert: Playback has the speed and the marker', has(play.ids, ...EXPERT_PLAY), play.ids);
  check('Expert: Settings has Key Binds and the three modes, Expert ticked',
    has(sets.ids, 'settings.keys', ...MODES) && sets.ticked.join() === 'settings.modeExpert', sets);
  const pictureExpert = await run('return window.__m.picture(1);');

  let box = await run(`return window.__m.rect('.layer-clip[data-layer-id="${ids.v}"]');`);
  await click(box.cx, box.y + box.h * 0.6, 'right');
  r = await run('const p = window.__m.popup(); closeClipMenu(); return p;');
  check('Expert: the right click has Add Media, Add Mask, Edit VFX, Freeze frame, Loop... and Join',
    r && !r.fade && has(r.labels, 'Add Media', 'Add Mask', 'Edit VFX', 'Copy VFX', 'Freeze frame', 'Loop...', 'Join selected tracks', 'Split here'), r);
  box = await run(`return window.__m.rect('.layer-clip[data-layer-id="${ids.v}"] .clip-fade-dot--in');`);
  await click(box.cx, box.cy, 'right');
  r = await run('const p = window.__m.popup(); closeClipMenu(); return p;');
  check('Expert: a right click on the fade has the nine curves and Transition', r && r.fade && r.labels.length === 10, r);
  r = await run('return window.__m.views();');
  check('Expert: Crop and Mask has its three views', r.tabs.length === 3 && r.asked === 'mask' && new Set(r.round).size === 3, r);
  await save('expert');

  // ---- Advanced: the timeline, the cuts, the keyframes ----
  await run('setPlayRate(2); return true;');
  r = await run('return window.__m.mode("advanced");');
  check('the window is in Advanced', r === 'advanced', r);
  seen = await run('return window.__m.seen();');
  check('Advanced has the timeline and its menu bar', seen.body && seen.mode === 'advanced' && seen.menuBar && seen.timeline && !seen.trim && seen.select === 'advanced', seen);
  check('Advanced: nothing is taken off the timeline', seen.layers === 3, seen);
  check('Advanced: no Solo, no Lock, no VFX button, no cogwheel on the shape; Crop is there',
    seen.solo === 0 && seen.lock === 0 && !seen.vfxMark && seen.cropMark && !seen.genMark, seen);
  check('Advanced: the hints name neither the speed nor the curve',
    seen.edgeTitle === 'Drag to trim this edge' && seen.dotTitle === 'Drag right to fade this layer in.', seen);
  r = await run('return playRate;');
  check('Advanced: a preview left at x2 plays at x1 again', r === 1, r);
  edit = await run('return window.__m.menu("edit");');
  play = await run('return window.__m.menu("playback");');
  sets = await run('return window.__m.menu("settings");');
  check('Advanced: Edit has the cuts and neither Freeze frame nor Join', has(edit.ids, ...CUTS) && none(edit.ids, ...EXPERT_EDIT), edit.ids);
  check('Advanced: Playback has neither the speed nor the marker, and still steps to edges',
    none(play.ids, ...EXPERT_PLAY) && has(play.ids, 'play.toggle', 'play.selection', 'play.loop', 'play.edgeBack', 'play.edgeOn'), play.ids);
  check('Advanced: Settings has no Key Binds, and Advanced is ticked',
    none(sets.ids, 'settings.keys') && has(sets.ids, 'settings.preferences', ...MODES) && sets.ticked.join() === 'settings.modeAdvanced', sets);
  const pictureAdvanced = await run('return window.__m.picture(1);');
  check('Advanced: the VFX and the shape made in Expert are drawn as they were', pictureAdvanced === pictureExpert, [pictureExpert, pictureAdvanced]);

  box = await run(`return window.__m.rect('.layer-clip[data-layer-id="${ids.v}"]');`);
  await click(box.cx, box.y + box.h * 0.6, 'right');
  r = await run('const p = window.__m.popup(); closeClipMenu(); return p;');
  check('Advanced: the right click has the keyframes and the cuts',
    r && !r.fade && has(r.labels, 'Add Keyframe', 'Delete Keyframe', 'Edit Keyframe', 'Split here', 'Copy', 'Paste', 'Duplicate', 'Delete', 'Delete and close gap'), r);
  check('Advanced: and none of Expert\'s tools',
    r && none(r.labels, 'Add Media', 'Add Mask', 'Edit Mask', 'Add VFX', 'Edit VFX', 'Copy VFX', 'Freeze frame', 'Loop...', 'Join selected tracks'), r);
  box = await run(`return window.__m.rect('.layer-clip[data-layer-id="${ids.g}"]');`);
  await click(box.cx, box.y + box.h * 0.6, 'right');
  r = await run(`const m = document.querySelector('.clip-menu:not(.menu-drop)');
    const add = m && [...m.querySelectorAll('.clip-menu__item')].find((b) => b.textContent.trim() === 'Add Keyframe');
    const p = window.__m.popup(); closeClipMenu(); return { labels: p && p.labels, addOff: add && add.disabled };`);
  check('Advanced: a shape has no Edit Media and takes no new keyframe', r.labels && none(r.labels, 'Edit Media') && r.addOff === true, r);
  box = await run(`return window.__m.rect('.layer-clip[data-layer-id="${ids.v}"] .clip-fade-dot--in');`);
  await click(box.cx, box.cy, 'right');
  r = await run('const p = window.__m.popup(); closeClipMenu(); return p;');
  check('Advanced: a right click on the fade is the clip\'s own menu', r && !r.fade && has(r.labels, 'Split here'), r);
  r = await run('return window.__m.views();');
  check('Advanced: Crop and Mask has Video Frame and Render Position, and no Layer Mask',
    r.tabs.join() === 'frame,place' && r.asked === 'frame' && new Set(r.round).size === 2 && !r.round.includes('mask'), r);
  r = await run(`openVfx(${JSON.stringify(ids.v)}); openMask(${JSON.stringify(ids.v)}, 1); openLoop(${JSON.stringify(ids.v)});
    openTransition(${JSON.stringify(ids.v)}, 'in'); openGenSettings(${JSON.stringify(ids.g)}, false); openKeyBinds();
    await window.__m.wait(400);
    return { vfx: vfxModal.hidden, crop: cropModal.hidden, loop: loopModal.hidden, transition: transitionModal.hidden, keys: keysModal.hidden,
      shape: [...document.querySelectorAll('.modal')].filter((m) => !m.hidden).length };`);
  check('Advanced: none of Expert\'s windows opens', r.vfx && r.crop && r.loop && r.transition && r.keys && r.shape === 0, r);

  // The keys.
  await run(`selectLayer(${JSON.stringify(ids.v)}); seekComposite(1); await window.__m.wait(200); return true;`);
  await press('m', 'KeyM', 77);
  await press('ArrowUp', 'ArrowUp', 38, CTRL);
  r = await run('return { markers: projectMarkers.length, rate: playRate };');
  check('Advanced: M sets no marker and Ctrl+Up leaves the preview at x1', r.markers === 0 && r.rate === 1, r);
  await press('s', 'KeyS', 83);
  r = await run('return window.__m.video().map((l) => [window.__m.r3(l.start), window.__m.r3(l.duration)]);');
  check('Advanced: S cuts the clip at the playhead', r.length === 2 && r[0][1] === 1 && r[1][0] === 1, r);
  await run(`setLayerSelection(window.__m.video().map((l) => l.id), window.__m.video()[0].id); await window.__m.wait(150); return true;`);
  await press('j', 'KeyJ', 74);
  r = await run('return window.__m.video().map((l) => l.joinId || null);');
  check('Advanced: J joins nothing', r.length === 2 && r.every((j) => !j), r);
  await run('undoRedo(false); await window.__m.wait(300); return true;');
  r = await run('return window.__m.video().length;');
  check('Advanced: one undo takes the cut back', r === 1, r);

  // The drags.
  await run('fitTimelineView(); await window.__m.wait(200); return true;');
  const scale = await run('return tlView.scale;');
  let before = await run(`const l = window.__m.video()[0]; return { start: l.start, duration: l.duration, sourceIn: l.sourceIn, speed: timelineModel.speedOf(l) };`);
  box = await run(`return window.__m.rect('.layer-clip[data-layer-id="${ids.v}"] .layer-clip__edge[data-edge="end"]');`);
  await drag(box.cx, box.cy, -60, CTRL);
  r = await run(`const l = window.__m.video()[0]; return { start: l.start, duration: l.duration, sourceIn: l.sourceIn, speed: timelineModel.speedOf(l) };`);
  check('Advanced: Ctrl and a drag on an edge trims it, a hundred times finer, at the speed it had',
    r.speed === 1 && r.duration < before.duration && before.duration - r.duration < (60 / scale) * 0.05, { before, after: r });
  await run('undoRedo(false); await window.__m.wait(300); return true;');
  before = await run(`const l = window.__m.video()[0]; return { start: l.start, duration: l.duration, sourceIn: l.sourceIn };`);
  box = await run(`return window.__m.rect('.layer-clip[data-layer-id="${ids.v}"]');`);
  await drag(box.cx, box.y + box.h * 0.6, 50, ALT);
  r = await run(`const l = window.__m.video()[0]; return { start: l.start, duration: l.duration, sourceIn: l.sourceIn };`);
  check('Advanced: Alt and a drag moves the clip and slips nothing',
    r.sourceIn === before.sourceIn && Math.abs(r.start - (before.start + 50 / scale)) < 0.05, { before, after: r });
  await run('undoRedo(false); await window.__m.wait(300); return true;');

  // A row locked in Expert.
  await run('await window.__m.mode("expert"); setRowFlag("audio", 0, "locked", true); await window.__m.wait(200); await window.__m.mode("advanced"); return true;');
  seen = await run('return window.__m.seen();');
  check('Advanced: a row locked in Expert shows its lock, and only that row', seen.lock === 1 && seen.solo === 0, seen);
  box = await run("return window.__m.rect('.layer-toggle--lock');");
  await click(box.cx, box.cy);
  r = await run('return { locked: layers.some((l) => l.locked), lock: document.querySelectorAll(".layer-toggle--lock").length };');
  check('Advanced: a click lets it go, and the button goes with it', !r.locked && r.lock === 0, r);
  r = await run('setRowFlag("audio", 0, "locked", true); setRowFlag("audio", 0, "solo", true); await window.__m.wait(150); return layers.some((l) => l.locked || l.solo);');
  check('Advanced: nothing locks or soloes a row', r === false, r);
  await save('advanced');

  // ---- Easy: the trimmer ----
  r = await run('return window.__m.mode("easy");');
  check('the window is in Easy', r === 'easy', r);
  r = await run(`return { body: document.body.classList.contains('advanced'), mode: document.body.dataset.mode, select: editingModeSelect.value,
    menuBar: getComputedStyle(menuBar).display !== 'none', timeline: getComputedStyle(document.querySelector('.timeline-section')).display !== 'none',
    trim: getComputedStyle(document.querySelector('.trim-section')).display !== 'none', top: getComputedStyle(el('topSection')).display !== 'none',
    save: getComputedStyle(el('saveSection')).display !== 'none', driving: timelineDriving(), layers: layers.length };`);
  check('Easy is the trimmer: the link row, Trim and the save row, no menu bar and no timeline',
    !r.body && r.mode === 'easy' && r.select === 'easy' && !r.menuBar && !r.timeline && r.trim && r.top && r.save && !r.driving, r);
  check('Easy: the project is kept for the way back', r.layers === 3, r);
  await press('s', 'KeyS', 83);
  r = await run('return layers.length;');
  check('Easy: S cuts nothing', r === 3, r);
  await save('easy');

  // ---- and back ----
  r = await run('return window.__m.mode("expert");');
  seen = await run('return window.__m.seen();');
  check('back in Expert everything is there again',
    r === 'expert' && seen.body && seen.solo === 3 && seen.lock === 3 && seen.vfxMark && seen.genMark && seen.layers === 3, seen);
  const pictureBack = await run('return window.__m.picture(1);');
  check('and the picture is the one it was', pictureBack === pictureExpert, [pictureExpert, pictureBack]);
  r = await run('return (await window.lwclipper.getSettings ? (await window.lwclipper.getSettings()).settings : appSettings);');
  check('the settings hold the mode and no tick box', r.editingMode === 'expert' && !('advancedEditing' in r), Object.keys(r));

  cdp.close();
  const failed = checks.filter((c) => !c.ok);
  console.log('\n' + checks.length + ' checks, ' + failed.length + ' failed' + (failed.length ? ': ' + failed.map((c) => c.name).join(' | ') : '') + '.');
  process.exit(failed.length ? 1 : 0);
})().catch((err) => {
  console.error(String(err && err.stack ? err.stack : err));
  process.exit(1);
});
