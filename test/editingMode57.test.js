'use strict';

// V5.7. Three editing modes: Easy, Advanced, Expert. The table of what each
// shows, the settings file from before read over, and that everything in the
// window that draws a tool asks the table.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const editingMode = require('../src/editingMode');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const APP = path.join(ROOT, 'renderer', 'app');
const scripts = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
  e.isDirectory() ? scripts(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []
));
const WINDOW = scripts(APP).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
const HTML = read('renderer', 'index.html');

test('three modes, each showing what the one before it shows and more', () => {
  assert.deepEqual(editingMode.MODES, ['easy', 'advanced', 'expert']);
  for (const feature of Object.keys(editingMode.FIRST_IN)) {
    const shown = editingMode.MODES.map((mode) => editingMode.allows(mode, feature));
    // Never shown and then gone again one mode up.
    assert.deepEqual(shown, shown.slice().sort(), feature);
    assert.equal(editingMode.allows('expert', feature), true, feature);
    assert.equal(editingMode.allows('easy', feature), false, feature);
  }
});

test('Advanced is the timeline; the rest waits for Expert', () => {
  // "Advanced should add the timelines and cuts, keyframes (crop/render),
  // Expert should add all available", the user on 2026-11-28.
  const inAdvanced = Object.keys(editingMode.FIRST_IN).filter((f) => editingMode.allows('advanced', f));
  assert.deepEqual(inAdvanced, ['timeline']);
  for (const feature of ['vfx', 'masks', 'genMedia', 'transitions', 'fadeCurves', 'speed', 'loopEditor']) {
    assert.equal(editingMode.allows('advanced', feature), false, feature);
  }
});

test('a tool nobody listed is shown by no mode', () => {
  assert.equal(editingMode.allows('expert', 'vfxx'), false);
  assert.equal(editingMode.allows('expert', undefined), false);
});

test('anything that is not a mode reads as the fallback', () => {
  assert.equal(editingMode.normalize('advanced'), 'advanced');
  assert.equal(editingMode.normalize('Advanced'), 'expert');
  assert.equal(editingMode.normalize(undefined), 'expert');
  assert.equal(editingMode.normalize(true, 'easy'), 'easy');
  // A mode that is not one shows what Expert shows, and nothing is lost.
  assert.equal(editingMode.allows('nonsense', 'vfx'), true);
});

test('the old tick box: ticked was every tool, unticked the trimmer', () => {
  assert.equal(editingMode.fromLegacy(true), 'expert');
  assert.equal(editingMode.fromLegacy(false), 'easy');
});

// The settings module asks Electron where the profile is. Hand it a folder.
function settingsWith(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lwc-mode-'));
  if (file) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(file));
  const electron = require.resolve('electron');
  const kept = require.cache[electron];
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getPath: () => dir } } };
  delete require.cache[require.resolve('../src/settings')];
  const settings = require('../src/settings');
  settings.all();
  const done = () => {
    if (kept) require.cache[electron] = kept;
    else delete require.cache[electron];
    delete require.cache[require.resolve('../src/settings')];
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { settings, dir, done };
}

test('a fresh profile opens with every tool, as it did before the split', () => {
  const { settings, done } = settingsWith(null);
  try {
    assert.equal(settings.DEFAULTS.editingMode, 'expert');
    assert.equal(settings.get('editingMode'), 'expert');
    assert.equal('advancedEditing' in settings.DEFAULTS, false);
  } finally {
    done();
  }
});

test('a settings file from before the split keeps what its tick box meant', () => {
  for (const [file, mode] of [
    [{ advancedEditing: true }, 'expert'],
    [{ advancedEditing: false }, 'easy'],
    [{ language: 'de' }, 'expert'],
    [{ advancedEditing: false, editingMode: 'advanced' }, 'advanced'],
    [{ editingMode: 'nonsense' }, 'expert'],
    [{ editingMode: 'nonsense', advancedEditing: false }, 'easy'],
  ]) {
    const { settings, done } = settingsWith(file);
    try {
      assert.equal(settings.get('editingMode'), mode, JSON.stringify(file));
    } finally {
      done();
    }
  }
});

test('the mode is saved as one of the three and the old key goes with the write', () => {
  const { settings, dir, done } = settingsWith({ advancedEditing: false });
  try {
    assert.equal(settings.set({ editingMode: 'advanced' }).editingMode, 'advanced');
    // Not a mode: it stays what it was.
    assert.equal(settings.set({ editingMode: 'pro' }).editingMode, 'advanced');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.equal(saved.editingMode, 'advanced');
    assert.equal('advancedEditing' in saved, false);
  } finally {
    done();
  }
});

test('every tool the window asks about is in the table, and every row is asked about', () => {
  const asked = new Set();
  for (const m of WINDOW.matchAll(/modeAllows\('(\w+)'\)/g)) asked.add(m[1]);
  for (const m of WINDOW.matchAll(/\bfeature: '(\w+)'/g)) asked.add(m[1]);
  for (const feature of asked) assert.ok(feature in editingMode.FIRST_IN, feature + ' is in FIRST_IN');
  for (const feature of Object.keys(editingMode.FIRST_IN)) assert.ok(asked.has(feature), feature + ' is asked about');
  // Always by a literal name, which is what the two patterns above can see.
  assert.equal(WINDOW.split('modeAllows(').length - 1,
    [...WINDOW.matchAll(/modeAllows\('\w+'\)/g)].length + 3, 'besides modeAllows itself and action.feature twice');
});

test('the window reads the mode through the table', () => {
  const shell = read('renderer', 'app', 'shell.js');
  assert.match(shell, /function modeAllows\(feature\) \{\s+return editingMode\.allows\(appSettings\.editingMode, feature\);/);
  assert.match(read('renderer', 'app', 'compositor.js'), /function timelineDriving\(\) \{\s+(\/\/[^\n]*\s+)+return modeAllows\('timeline'\);/);
  // Loaded before anything that asks.
  assert.ok(HTML.indexOf('<script src="../src/editingMode.js"></script>') > 0);
  assert.ok(HTML.indexOf('src/editingMode.js') < HTML.indexOf('app/core.js'));
  // Nothing is left reading the tick box.
  assert.equal(/advancedEditing/.test(WINDOW + HTML + read('main.js')), false);
});

test('the settings have the three modes to choose from, and the Settings menu too', () => {
  const from = HTML.indexOf('<select id="editingModeSelect"');
  assert.ok(from > 0);
  const select = HTML.slice(from, HTML.indexOf('</select>', from));
  assert.deepEqual([...select.matchAll(/<option value="(\w+)">(\w+)<\/option>/g)].map((m) => m[1] + ':' + m[2]),
    ['easy:Easy', 'advanced:Advanced', 'expert:Expert']);
  const actions = read('renderer', 'app', 'actions.js');
  for (const [id, mode] of [['modeEasy', 'easy'], ['modeAdvanced', 'advanced'], ['modeExpert', 'expert']]) {
    assert.match(actions, new RegExp("id: 'settings\\." + id + "', menu: 'settings',[^\\n]*\\n\\s+checked: \\(\\) => appSettings\\.editingMode === '"
      + mode + "',\\s+enabled: \\(\\) => true, run: \\(\\) => \\{ setEditingMode\\('" + mode + "'\\); \\},"));
  }
});

test('an entry of a tool the mode does not show is left out and its key does nothing', () => {
  const actions = read('renderer', 'app', 'actions.js');
  assert.match(actions, /if \(action\.feature && !modeAllows\(action\.feature\)\) return;\s+if \(keyBlocked\(/);
  assert.match(actions, /if \(action\.feature && !modeAllows\(action\.feature\)\) continue;\s+const item = document\.createElement\('button'\);/);
  const tool = (id) => {
    const from = actions.indexOf("id: '" + id + "'");
    assert.ok(from > 0, id);
    const m = /feature: '(\w+)'/.exec(actions.slice(from, actions.indexOf('\n', from)));
    return m && m[1];
  };
  assert.equal(tool('edit.freeze'), 'freeze');
  assert.equal(tool('edit.join'), 'join');
  assert.equal(tool('play.faster'), 'playRate');
  assert.equal(tool('play.slower'), 'playRate');
  assert.equal(tool('play.normal'), 'playRate');
  assert.equal(tool('play.marker'), 'markers');
  assert.equal(tool('settings.keys'), 'keyBinds');
  // The cuts are Advanced's: no tool named, so shown wherever there is a timeline.
  for (const id of ['edit.split', 'edit.rippleDelete', 'edit.duplicate', 'edit.group', 'edit.undo', 'file.export']) {
    assert.equal(tool(id), null, id);
  }
});

test('the windows of Expert tools do not open in a mode without them', () => {
  for (const [file, name, feature] of [
    ['vfx.js', 'openVfx', 'vfx'],
    ['mask.js', 'openMask', 'masks'],
    ['loop.js', 'openLoop', 'loopEditor'],
    ['transition.js', 'openTransition', 'transitions'],
    [path.join('gen', 'kinds.js'), 'openGenSettings', 'genMedia'],
    ['editing.js', 'addGenMedia', 'genMedia'],
    ['keybinds.js', 'openKeyBinds', 'keyBinds'],
  ]) {
    const source = read('renderer', 'app', file);
    const from = source.indexOf('function ' + name + '(');
    assert.ok(from >= 0, name);
    const head = source.slice(from, from + 420);
    assert.ok(head.includes("!modeAllows('" + feature + "')"), name + ' asks for ' + feature);
  }
});

test('Crop and Mask has no Layer Mask view where masks are not shown', () => {
  const placement = read('renderer', 'app', 'placement.js');
  assert.match(placement, /function cropViews\(\) \{\s+if \(!timelineDriving\(\)\) return \['frame'\];\s+return modeAllows\('masks'\) \? CROP_TABS : CROP_TABS\.filter\(\(tab\) => tab !== 'mask'\);/);
  assert.match(placement, /cropTab = cropViews\(\)\.includes\(which\) \? which : 'frame';/);
  assert.match(placement, /b\.hidden = !views\.includes\(tab\);/);
});

test('a row locked or soloed in Expert can be let go in Advanced, and nothing switched on', () => {
  const clips = read('renderer', 'app', 'clips.js');
  assert.match(clips, /const rowTools = modeAllows\('lockSolo'\);\s+if \(rowTools \|\| soloed\) controls\.appendChild\(solo\);/);
  assert.match(clips, /if \(rowTools \|\| locked\) controls\.appendChild\(lock\);/);
  assert.match(clips, /function setRowFlag\(type, lane, flag, on\) \{\s+if \(busy \|\| !timelineDriving\(\)\) return;\s+if \(on && !modeAllows\('lockSolo'\)\) return;/);
});

test('the drags of Expert tools are plain moves and trims without them', () => {
  const clips = read('renderer', 'app', 'clips.js');
  assert.match(clips, /const altEdit = evt\.altKey && modeAllows\('slipSlideRoll'\);/);
  assert.match(clips, /const stretchy = !!edge && !timelineModel\.isStill\(layer\) && modeAllows\('speed'\);/);
});
