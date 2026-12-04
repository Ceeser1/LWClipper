'use strict';

// V4.11.2. Advanced editing has the window maximized: when the app opens in
// it, and when it is switched on while the app is open.
// V5.7. Advanced editing is two of three modes now, Advanced and Expert, and
// simple editing is Easy (test/editingMode57.test.js has the modes).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const MAIN = read('main.js');
const PRELOAD = read('preload.js');
const STARTUP = read('renderer', 'app', 'startup.js');
const EDITING = read('renderer', 'app', 'editing.js');
const SHELL = read('renderer', 'app', 'shell.js');

/** A function's source, from its name to the blank line after its closing brace. */
function fn(source, name) {
  const from = source.indexOf('function ' + name + '(');
  assert.ok(from >= 0, name + ' is there');
  return source.slice(from, source.indexOf('\n}\n', from) + 3);
}

test('the window opens maximized in advanced editing, however it was left', () => {
  const create = fn(MAIN, 'createWindow');
  // After the kept state, so a window left maximized in simple editing still
  // opens that way, and one left restored down in advanced editing does not.
  assert.match(create, /if \(kept && kept\.maximized\) mainWindow\.maximize\(\);\s+(\/\/[^\n]*\s+)+else if \(settings\.get\('editingMode'\) !== 'easy'\) mainWindow\.maximize\(\);/);
});

test('a fresh profile opens with a timeline, and so maximized', () => {
  // "the v4.11.3 standalone and installer both should open in Advanced editing
  // mode in windowed-fullscreen from now on", the user on 2026-11-15. Both are
  // this one app, and nothing in it branches on which build it is, so the
  // default is what decides it.
  // V5.7. What was advanced editing then, every tool, is Expert.
  assert.equal(require('../src/settings').DEFAULTS.editingMode, 'expert');
  // With nothing saved there is no kept window state, so it is the setting
  // that maximizes, and a setting nobody saved reads as its default.
  const create = fn(MAIN, 'createWindow');
  assert.match(create, /else if \(settings\.get\('editingMode'\) !== 'easy'\) mainWindow\.maximize\(\);/);
  assert.match(read('src', 'settings.js'), /current = \{ \.\.\.DEFAULTS \};/);
});

test('the window can be asked to maximize, and a fullscreen one is left alone', () => {
  const from = MAIN.indexOf("ipcMain.handle('window:maximize'");
  assert.ok(from > 0);
  const handler = MAIN.slice(from, MAIN.indexOf('\n});\n', from));
  assert.match(handler, /if \(!mainWindow \|\| mainWindow\.isDestroyed\(\)\) return false;/);
  assert.match(handler, /if \(mainWindow\.isFullScreen\(\)\) return false;\s+if \(!mainWindow\.isMaximized\(\)\) mainWindow\.maximize\(\);/);
  assert.match(PRELOAD, /maximizeWindow: \(\) => ipcRenderer\.invoke\('window:maximize'\),/);
});

test('leaving Easy maximizes; going back, or between Advanced and Expert, does not', () => {
  const set = fn(STARTUP, 'setEditingMode');
  assert.match(set, /function setEditingMode\(mode, \{ maximize = true \} = \{\}\) \{\s+const hadTimeline = timelineDriving\(\);/);
  // Read off the setting as it came back, so a switch that did not take does
  // not move the window, and only a timeline that was not there before is a
  // reason to.
  assert.match(set, /applyEditingMode\(\);\s+if \(maximize && !hadTimeline && timelineDriving\(\)\) window\.lwclipper\.maximizeWindow\(\);/);
  // The list in the settings and a still dropped on Easy both go through it
  // as it stands.
  assert.match(STARTUP, /editingModeSelect\.addEventListener\('change', \(\) => \{\s+setEditingMode\(editingModeSelect\.value\);/);
  assert.match(SHELL, /if \(!timelineDriving\(\)\) await setEditingMode\('advanced'\);/);
});

test('a project opened from simple editing maximizes only once it is open', () => {
  const open = fn(EDITING, 'openProjectPath');
  assert.match(open, /if \(wasSimple\) await setEditingMode\('advanced', \{ maximize: false \}\);/);
  // Every way out without a project puts the switch back and moves nothing.
  assert.equal(open.split("await setEditingMode('easy');").length - 1, 3);
  assert.match(open, /if \(!opened && wasSimple\) await setEditingMode\('easy'\);\s+(\/\/[^\n]*\s+)+if \(opened && wasSimple\) window\.lwclipper\.maximizeWindow\(\);\s+return opened;/);
});
