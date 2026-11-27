'use strict';

// V5.6.3. Render Position follows Simple Physics: past the moment the picture
// lets go it is drawn where it has fallen to, its box with it, and the box
// cannot be moved or sized there. Before that moment the keyframes place it
// as always.
//
//   node dev/harness/place563.js [shot]
//
// Needs the instance (instance.js start) and the media (media.js). With
// `shot` it also writes the stage at three moments to work/out/place563.

const fs = require('fs');
const { connect } = require('./cdp');
const { W } = require('./lib');

const SRC = W + '/g709.mp4';
const OUT = W + '/out/place563';
const SMALL = { x: 400, y: 60, width: 480, height: 270 };

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok });
  console.log((ok ? 'ok     ' : 'FAILED ') + name + (ok || detail === undefined ? '' : '   ' + JSON.stringify(detail)));
};

const PAGE = `
window.__p = {
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  async fresh(src, props) {
    if (!cropModal.hidden) closeCrop();
    if (compositePlaying) pauseComposite();
    setLayers([]);
    const r = await window.lwclipper.describeMedia(src);
    if (!r || !r.ok) return { error: r };
    addLayerFromMedia('video', r.data, undefined, 0);
    const l = layers.find((x) => x.type === 'video');
    setLayers(layers.map((x) => (x.id === l.id ? { ...x, ...props } : x)));
    for (let i = 0; i < 100; i++) {
      const e = decoders.get(l.id);
      if (e && e.width) break;
      await this.wait(100);
    }
    commitHistory();
    fitTimelineView();
    await this.wait(200);
    return { id: l.id, duration: l.duration };
  },
  async at(t) {
    seekComposite(t);
    await this.wait(400);
    previewCropDraft();
    drawPlaceStage();
    await this.wait(100);
    const s = getComputedStyle(placeBox);
    const live = layers.find((x) => x.type === 'video');
    const keys = shownKeysFor(live, layerSource(live), projectFrame());
    const want = keys ? layerGeometry.shownPlacementAt(keys, t - live.start) : null;
    const r = stageFrameRect(placeStage);
    return {
      moved: !!placeMoved,
      cls: placeStage.classList.contains('place-stage--moved'),
      slider: placeScaleSlider.disabled,
      note: !placeMovedNote.hidden,
      shift: !placeNote.hidden,
      corner: getComputedStyle(placeBox.querySelector('.place-corner')).display,
      box: { left: parseFloat(placeBox.style.left), top: parseFloat(placeBox.style.top),
        width: parseFloat(placeBox.style.width), turn: placeBox.style.transform },
      want: want && { left: Math.round(r.left + want.dest.x * r.s), top: Math.round(r.top + want.dest.y * r.s),
        width: Math.round(want.dest.width * r.s), turn: want.rotation },
      draft: placeDraft && { ...placeDraft },
      text: placeSize.textContent,
    };
  },
  shot() {
    return placeCanvas.toDataURL('image/png');
  },
};
`;

(async () => {
  const shots = process.argv.includes('shot');
  const cdp = await connect();
  const run = (code) => cdp.evaluate('(async () => { ' + code + ' })()');
  await cdp.evaluate(PAGE);
  const fall = { kind: 'gravity', id: 'g1', body: 'box', walls: true,
    keys: [{ t: 1, on: true, gravity: 100, velocity: 60, spin: 120, drag: 50, bounce: 60 }] };
  const made = await run(`return window.__p.fresh(${JSON.stringify(SRC)}, ${JSON.stringify({ render: SMALL, vfx: [fall] })});`);
  check('the clip is made', made && made.id, made);
  await run(`openCrop(${JSON.stringify(made.id)}, 'place'); await window.__p.wait(500); return true;`);
  if (shots) fs.mkdirSync(OUT, { recursive: true });
  const save = async (name) => {
    if (!shots) return;
    const url = await run('return window.__p.shot();');
    fs.writeFileSync(OUT + '/' + name + '.png', Buffer.from(url.split(',')[1], 'base64'));
  };

  let r = await run('return window.__p.at(0.5);');
  const before = r.box;
  check('before the fall the keyframes place it', !r.moved && !r.cls && !r.slider && !r.note && r.shift, r);
  check('before the fall the box is the draft', r.draft && r.draft.x === SMALL.x && r.draft.y === SMALL.y, r.draft);
  check('before the fall the corners are there', r.corner !== 'none', r.corner);
  await save('a-0.5s');

  r = await run('return window.__p.at(1);');
  check('on the keyframe itself it is still placed by hand', !r.moved, r);

  r = await run('return window.__p.at(2.5);');
  check('past the fall it is placed by the physics', r.moved && r.cls && r.slider && r.note && !r.shift, r);
  check('the box is where the preview has it', r.want && Math.abs(r.box.left - r.want.left) <= 1
    && Math.abs(r.box.top - r.want.top) <= 1 && Math.abs(r.box.width - r.want.width) <= 1, { box: r.box, want: r.want });
  check('it has moved from where it was put', r.box.top > before.top + 20, [before, r.box]);
  check('the corners are gone', r.corner === 'none', r.corner);
  check('the readout says Simple Physics places it', /Simple Physics/.test(r.text), r.text);
  check('the draft is untouched', r.draft && r.draft.x === SMALL.x && r.draft.y === SMALL.y, r.draft);
  await save('b-2.5s');

  const late = await run('return window.__p.at(4.5);');
  check('later still it is somewhere else again or lying still',
    late.moved && (late.box.left !== r.box.left || late.box.top !== r.box.top || late.box.turn !== r.box.turn), [r.box, late.box]);
  await save('c-4.5s');

  // A drag on the picture does nothing while the physics place it.
  const dragged = await run(`
    const r = placeStage.getBoundingClientRect();
    const b = placeBox.getBoundingClientRect();
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    placeStage.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: x, clientY: y, pointerId: 7, bubbles: true }));
    placeStage.dispatchEvent(new PointerEvent('pointermove', { button: 0, clientX: x + 80, clientY: y + 40, pointerId: 7, bubbles: true }));
    placeStage.dispatchEvent(new PointerEvent('pointerup', { button: 0, clientX: x + 80, clientY: y + 40, pointerId: 7, bubbles: true }));
    return { ...placeDraft };`);
  check('a drag past the fall moves nothing', dragged.x === SMALL.x && dragged.y === SMALL.y, dragged);

  // Back before the fall, the box is the draft's again and can be grabbed.
  r = await run('return window.__p.at(0.3);');
  check('back before the fall it is placed by hand again', !r.moved && !r.cls && r.corner !== 'none', r);

  // With the Simple Physics switched off nothing changes.
  await run(`closeCrop(); setLayers(layers.map((l) => l.type === 'video' ? { ...l, vfx: l.vfx.map((v) => ({ ...v, disabled: true })) } : l));
    commitHistory(); openCrop(${JSON.stringify(made.id)}, 'place'); await window.__p.wait(500); return true;`);
  r = await run('return window.__p.at(2.5);');
  check('a Simple Physics that is off places nothing', !r.moved && r.draft && r.draft.y === SMALL.y, r);
  await run('closeCrop(); return true;');

  const failed = checks.filter((c) => !c.ok).length;
  console.log('\n' + (checks.length - failed) + ' of ' + checks.length + ' checks passed');
  cdp.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
