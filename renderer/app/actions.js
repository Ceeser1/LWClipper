'use strict';

// V4.0. The action table, the one key listener, and the menu bar.
//
// Every shortcut in the main window is an entry here: what it is called, the
// keys that run it, when it can run, and what it runs. The menu bar draws its
// dropdowns from the same entries and the key listener looks presses up in
// them, so a menu entry and its key cannot come to do different things or say
// different keys. They used to be six separate keydown listeners, each with
// its own guards; the guards are kept, one per kind of key (see keyBlocked).
//
// V4.2's Key Binds window changes `keys` and nothing else.
//
// Fields:
//   menu     which dropdown it is in, or null for a key with no entry
//   label    what the entry says, a function so it is read in the language on
//            screen and can carry a count
//   keys     the presses that run it, in keyCombo's form; the first is the one
//            the menu shows
//   shown    shown in place of keys, for one the system handles (Alt+F4)
//   guard    which focused controls keep the key for themselves
//   simple   also runs in simple editing (only some keys; the bar is advanced
//            editing's)
//   feature  V5.7, the tool it belongs to (src/editingMode.js FIRST_IN): in a
//            mode that does not show the tool the entry is left out of its
//            menu and its key does nothing
//   repeat   held down, it runs again with the key repeat
//   take     the key is taken from the page even when the action cannot run
//   stop     the press is stopped as well as prevented, for the preview's own
//            media controls, which answer arrows with a seek of their own
//   keyLabel what Key Binds calls it, when the menu's label carries more
//            (Undo's count)
//   flyout   V4.1, a panel shown beside the entry instead of a run
//   checked  a tick beside the entry
//   enabled  whether it can run now; a menu entry that cannot is greyed out
//   run      what it does

const ACTIONS = [
  // ---- File ----
  {
    id: 'file.new', menu: 'file', label: () => t('New empty project'), keys: ['Ctrl+N'], take: true,
    enabled: () => !busy, run: () => newEmptyProject(),
  },
  {
    id: 'file.import', menu: 'file', label: () => t('Open/Import local file'), keys: ['Ctrl+I'], take: true,
    enabled: () => !busy, run: () => importLocalFile(),
  },
  {
    id: 'file.download', menu: 'file', label: () => t('Download file'), keys: ['Ctrl+D'], take: true,
    enabled: () => !busy || downloadJob, run: () => openDownloadWindow(),
  },
  { divider: 'file' },
  {
    id: 'file.open', menu: 'file', label: () => t('Open project'), keys: ['Ctrl+O'], take: true,
    enabled: () => !busy, run: () => openProjectFile(),
  },
  {
    // V5.5. The projects last saved or opened, shown beside the entry.
    id: 'file.recent', menu: 'file', label: () => t('Open recent'), keys: [], flyout: 'recent',
    enabled: () => !busy, run: () => {},
  },
  {
    // Not held back by a running job: saving writes three kilobytes that touch
    // nothing a render is using (see saveProject).
    // V4.5. Greyed while there is no project at all: no file, no track and
    // nothing in Project Media (projectIsOpen). Ctrl+S is still taken then,
    // so the browser's own Save Page does not answer it.
    id: 'file.save', menu: 'file', label: () => t('Save project'), keys: ['Ctrl+S'], take: true,
    enabled: () => projectIsOpen(), run: () => saveProject(false),
  },
  {
    id: 'file.saveAs', menu: 'file', label: () => t('Save project as...'), keys: ['Ctrl+Shift+S'], take: true,
    enabled: () => projectIsOpen(), run: () => saveProject(true),
  },
  {
    // V5.5. The picture at the playhead, at the render resolution (export.js).
    id: 'file.saveFrame', menu: 'file', label: () => t('Save current frame as PNG'), keys: ['Ctrl+Shift+E'], take: true,
    enabled: () => !busy && timelineDriving() && layers.some((l) => l.type === 'video'), run: () => { saveCurrentFrame(); },
  },
  {
    // V4.1. The menu bar's Export button, which is not in a dropdown.
    id: 'file.export', menu: null, label: () => t('Export'), keys: ['Ctrl+E'], take: true,
    enabled: () => canExport(), run: () => openExportWindow(),
  },
  { divider: 'file' },
  {
    // The system's own key, so it is shown and not listened for. The close it
    // causes asks about unsaved work in main.js, and so does this.
    id: 'file.close', menu: 'file', label: () => t('Close LWClipper'), keys: [], shown: 'Alt+F4',
    enabled: () => true, run: () => window.lwclipper.closeApp(),
  },

  // ---- Edit ----
  {
    id: 'edit.undo', menu: 'edit', keys: ['Ctrl+Z'], guard: 'undo', repeat: true, take: true,
    keyLabel: () => t('Undo'),
    label: () => (undoCounts().undo === 1
      ? t('Undo (1 step possible)')
      : t('Undo ({n} steps possible)', { n: undoCounts().undo })),
    enabled: () => !busy && undoCounts().undo > 0, run: () => undoRedo(false),
  },
  {
    id: 'edit.redo', menu: 'edit', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], guard: 'undo', repeat: true, take: true,
    keyLabel: () => t('Redo'),
    label: () => (undoCounts().redo === 1
      ? t('Redo (1 step possible)')
      : t('Redo ({n} steps possible)', { n: undoCounts().redo })),
    enabled: () => !busy && undoCounts().redo > 0, run: () => undoRedo(true),
  },
  { divider: 'edit' },
  {
    id: 'edit.copy', menu: 'edit', label: () => t('Copy'), keys: ['Ctrl+C'], guard: 'letters',
    enabled: () => !!selectedLayerId, run: () => { copySelected(); closeClipMenu(); },
  },
  {
    id: 'edit.paste', menu: 'edit', label: () => t('Paste'), keys: ['Ctrl+V'], guard: 'letters',
    enabled: () => !busy && !!layerClipboard, run: () => { pasteAtPlayhead(); closeClipMenu(); },
  },
  {
    id: 'edit.cut', menu: 'edit', label: () => t('Cut out'), keys: ['Ctrl+X'], guard: 'letters',
    enabled: () => !busy && !!selectedLayerId, run: () => { cutSelected(); closeClipMenu(); },
  },
  {
    id: 'edit.delete', menu: 'edit', label: () => t('Delete'), keys: ['Del', 'Backspace'], guard: 'letters',
    enabled: () => !busy && !!selectedLayerId, run: () => { deleteSelected(); closeClipMenu(); },
  },
  {
    // V5.5. Delete, and what follows moves up to close the gap.
    id: 'edit.rippleDelete', menu: 'edit', label: () => t('Delete and close gap'), keys: ['Shift+Del'], guard: 'letters',
    enabled: () => !busy && !!selectedLayerId, run: () => { rippleDeleteSelected(); closeClipMenu(); },
  },
  {
    // V5.5. One more of the selected clip, straight after it.
    id: 'edit.duplicate', menu: 'edit', label: () => t('Duplicate'), keys: ['Ctrl+Shift+D'], guard: 'letters', take: true,
    enabled: () => !busy && !!selectedLayerId, run: () => { duplicateSelected(); closeClipMenu(); },
  },
  {
    // V5.5. The frame at the playhead held as a still, the rest moved along (editing.js).
    id: 'edit.freeze', menu: 'edit', label: () => t('Freeze frame'), keys: ['Shift+F'], guard: 'letters', feature: 'freeze',
    enabled: () => !busy && canFreezeAt(selectedLayerId && timelineModel.layerById(layers, selectedLayerId), compositeAt),
    run: () => { freezeFrameAtPlayhead(); closeClipMenu(); },
  },
  { divider: 'edit' },
  {
    id: 'edit.selectAll', menu: 'edit', label: () => t('Select all tracks'), keys: ['Ctrl+A'], guard: 'letters', take: true,
    enabled: () => layers.length > 0, run: () => selectAllClips(),
  },
  {
    id: 'edit.split', menu: 'edit', label: () => t('Split selected track'), keys: ['S'], guard: 'letters',
    enabled: () => !busy && !!selectedLayerId, run: () => splitSelected(compositeAt),
  },
  {
    // V4.3. Two or more chosen; joinSelected says why when they cannot join.
    id: 'edit.join', menu: 'edit', label: () => t('Join selected tracks'), keys: ['J'], guard: 'letters', feature: 'join',
    enabled: () => !busy && joinTryable(), run: () => joinSelected(),
  },
  {
    id: 'edit.group', menu: 'edit', label: () => t('Group selected tracks'), keys: ['Ctrl+G'], guard: 'letters', take: true,
    enabled: () => !busy && selectionIds().length > 1, run: () => groupSelected(),
  },

  // ---- Playback ----
  {
    id: 'play.toggle', menu: 'playback', label: () => t('Play/Pause playback'), keys: ['Space'], guard: 'space', simple: true,
    enabled: () => playable(), run: () => togglePreview(),
  },
  {
    id: 'play.selection', menu: 'playback', label: () => t('Play selection'), keys: ['P'], guard: 'letters', simple: true,
    enabled: () => !playSelectionBtn.disabled, run: () => playSelection(),
  },
  {
    id: 'play.loop', menu: 'playback', label: () => t('Loop selection'), keys: ['L'], guard: 'letters',
    checked: () => loopSelection,
    enabled: () => true, run: () => { loopSelection = !loopSelection; updateLoopReadout(); },
  },
  {
    // V5.5.2. How fast the preview plays (compositor.js PLAY_RATES).
    id: 'play.faster', menu: 'playback', label: () => t('Faster playback'), keys: ['Ctrl+Up'], guard: 'arrows', stop: true, feature: 'playRate',
    enabled: () => timelineDriving() && playRate < PLAY_RATES[PLAY_RATES.length - 1], run: () => stepPlayRate(1),
  },
  {
    id: 'play.slower', menu: 'playback', label: () => t('Slower playback'), keys: ['Ctrl+Down'], guard: 'arrows', stop: true, feature: 'playRate',
    enabled: () => timelineDriving() && playRate > PLAY_RATES[0], run: () => stepPlayRate(-1),
  },
  {
    id: 'play.normal', menu: 'playback', label: () => t('Normal playback speed'), keys: [], feature: 'playRate',
    checked: () => playRate === 1,
    enabled: () => timelineDriving(), run: () => stepPlayRate(0),
  },
  { divider: 'playback' },
  {
    id: 'play.toStart', menu: 'playback', label: () => t('To playback start'), keys: ['Shift+Left'], guard: 'arrows', stop: true,
    enabled: () => playStartAt !== null, run: () => backToPlayStart(),
  },
  {
    id: 'play.frameBack', menu: 'playback', label: () => t('Frame left'), keys: ['Left'], guard: 'arrows', simple: true, repeat: true, stop: true,
    enabled: () => playable(), run: () => stepFrame(-1),
  },
  {
    id: 'play.frameOn', menu: 'playback', label: () => t('Frame right'), keys: ['Right'], guard: 'arrows', simple: true, repeat: true, stop: true,
    enabled: () => playable(), run: () => stepFrame(1),
  },
  {
    id: 'play.secondBack', menu: 'playback', label: () => t('-1 Second'), keys: ['Down'], guard: 'arrows', simple: true, repeat: true, stop: true,
    enabled: () => playable(), run: () => stepSeconds(-1),
  },
  {
    id: 'play.secondOn', menu: 'playback', label: () => t('+1 Second'), keys: ['Up'], guard: 'arrows', simple: true, repeat: true, stop: true,
    enabled: () => playable(), run: () => stepSeconds(1),
  },

  { divider: 'playback' },
  {
    // V5.5. A marker at the playhead; on a marker's own frame it takes it away (markers.js).
    id: 'play.marker', menu: 'playback', label: () => t('Add or remove marker'), keys: ['M'], guard: 'letters', feature: 'markers',
    enabled: () => timelineDriving() && !busy && layers.length > 0, run: () => { toggleMarkerAtPlayhead(); },
  },
  {
    // V5.5. The playhead to the clip edge or marker before it, and after it.
    id: 'play.edgeBack', menu: 'playback', label: () => t('Previous edge or marker'), keys: ['Ctrl+Left'], guard: 'arrows', repeat: true, stop: true,
    enabled: () => timelineDriving() && layers.length > 0, run: () => { stepToEdge(-1); },
  },
  {
    id: 'play.edgeOn', menu: 'playback', label: () => t('Next edge or marker'), keys: ['Ctrl+Right'], guard: 'arrows', repeat: true, stop: true,
    enabled: () => timelineDriving() && layers.length > 0, run: () => { stepToEdge(1); },
  },

  // ---- View ----
  {
    id: 'view.zoomIn', menu: 'view', label: () => t('Timeline zoom in'), keys: ['Plus'], guard: 'letters', repeat: true,
    enabled: () => timelineDuration() > 0, run: () => zoomTimelineStep(1),
  },
  {
    id: 'view.zoomOut', menu: 'view', label: () => t('Timeline zoom out'), keys: ['Minus'], guard: 'letters', repeat: true,
    enabled: () => timelineDuration() > 0, run: () => zoomTimelineStep(-1),
  },
  {
    id: 'view.fit', menu: 'view', label: () => t('Fit timeline scale'), keys: ['Ctrl+T'], take: true,
    enabled: () => timelineDuration() > 0, run: () => fitTimelineView(),
  },
  { divider: 'view' },
  {
    id: 'view.start', menu: 'view', label: () => t('Timeline start'), keys: ['Home'], guard: 'arrows',
    enabled: () => timelineDuration() > 0, run: () => goTimelineEdge(false),
  },
  {
    id: 'view.end', menu: 'view', label: () => t('Timeline end'), keys: ['End'], guard: 'arrows',
    enabled: () => layers.length > 0, run: () => goTimelineEdge(true),
  },
  { divider: 'view' },
  {
    // V4.5. The main window in and out of fullscreen. The split is already
    // kept as the maximized one there (window:state reports both).
    id: 'view.fullscreen', menu: 'view', label: () => t('Toggle Fullscreen'), keys: ['F11'], take: true,
    enabled: () => true, run: () => window.lwclipper.toggleFullscreen(),
  },
  {
    // V4.11.1. Every frame, and the window, back at the size they first open
    // at, and nothing kept for next time (layout.js).
    id: 'view.resetLayout', menu: 'view', label: () => t('Restore default layout'), keys: ['F12'], take: true,
    enabled: () => true, run: () => resetLayout(),
  },

  // ---- Settings ----
  {
    // V4.1. A window of its own, the settings half of the cogwheel's panel.
    id: 'settings.preferences', menu: 'settings', label: () => t('Preferences'), keys: [],
    enabled: () => true, run: () => openPreferences(),
  },
  {
    // V4.2. The keys of every entry above, changeable (keybinds.js).
    id: 'settings.keys', menu: 'settings', label: () => t('Key Binds'), keys: [], feature: 'keyBinds',
    enabled: () => true, run: () => openKeyBinds(),
  },
  {
    // V5.4. A newer yt-dlp fetched into the app's own folder (download.js).
    id: 'settings.updateYtdlp', menu: 'settings', label: () => t('Update yt-dlp'), keys: [],
    enabled: () => !busy, run: () => { updateYtdlp(); },
  },
  {
    // V5.4. The folder of the app's log (src/log.js), for when something
    // went wrong and somebody asks what it said.
    id: 'settings.logs', menu: 'settings', label: () => t('Open log folder'), keys: [],
    enabled: () => true, run: () => { window.lwclipper.openLogFolder(); },
  },
  { divider: 'settings' },
  {
    // V5.7. The three editing modes, the one the window is in ticked. The
    // same switch as Editing mode in Preferences, which is the only one Easy
    // has, having no menu bar.
    id: 'settings.modeEasy', menu: 'settings', label: () => t('Easy mode'), keys: [],
    checked: () => appSettings.editingMode === 'easy',
    enabled: () => true, run: () => { setEditingMode('easy'); },
  },
  {
    id: 'settings.modeAdvanced', menu: 'settings', label: () => t('Advanced mode'), keys: [],
    checked: () => appSettings.editingMode === 'advanced',
    enabled: () => true, run: () => { setEditingMode('advanced'); },
  },
  {
    id: 'settings.modeExpert', menu: 'settings', label: () => t('Expert mode'), keys: [],
    checked: () => appSettings.editingMode === 'expert',
    enabled: () => true, run: () => { setEditingMode('expert'); },
  },
  { divider: 'settings' },
  {
    // V4.1. Shown beside the entry while it is hovered, and kept while the
    // pointer is over what it shows.
    id: 'settings.types', menu: 'settings', label: () => t('Supported Types'), keys: [], flyout: 'types',
    enabled: () => true, run: () => {},
  },
  {
    id: 'settings.about', menu: 'settings', label: () => t('About'), keys: [], flyout: 'about',
    enabled: () => true, run: () => {},
  },
];

// ---- the keys ----

/** Whether there is anything for the transport to play or step through. */
function playable() {
  return timelineDriving() ? timelineDuration() > 0 : !!media;
}

/** The entry a press runs, or null. Built again whenever the keys change. */
let actionByKey = new Map();

function indexActionKeys() {
  actionByKey = new Map();
  for (const action of ACTIONS) {
    for (const combo of action.keys || []) {
      // The first entry to claim a key keeps it; V4.2 is where two entries
      // asking for one key gets asked about.
      if (!actionByKey.has(combo)) actionByKey.set(combo, action);
    }
  }
  // V4.5. The loop readout names the key, so a rebound key renames it. A
  // language change runs through here too (applyKeyBinds).
  updateLoopReadout();
}

/**
 * V4.5. "Selection Looping (L to toggle)" in the timeline header while Loop
 * selection is on, beside the keyframe readout, the key the one bound in Key
 * Binds. Without a key there is nothing to press, so the bracket goes.
 */
function updateLoopReadout() {
  const readout = el('loopReadout');
  readout.hidden = !loopSelection;
  if (!loopSelection) return;
  const action = ACTIONS.find((a) => a.id === 'play.loop');
  const key = action && (action.keys || [])[0] ? actionKeyText(action) : '';
  readout.textContent = key
    ? t('Selection Looping ({key} to toggle)', { key })
    : t('Selection Looping');
}
indexActionKeys();

/**
 * Whether the focused control keeps this kind of key for itself. One rule per
 * kind, each the guard its old listener had:
 *   letters  typing (typingInto): a text box, but not a ticked box or a slider,
 *            which have no use for a letter
 *   arrows   any input, select or text area, where the arrows set the value,
 *            and anything editable
 *   space    the same, where Space ticks a box or types a space
 *   undo     the same, so a text box keeps its own Ctrl+Z
 * No guard: the key works wherever the focus is, Ctrl+S in the URL box too.
 */
function keyBlocked(guard, node) {
  if (!guard || !node) return false;
  if (guard === 'letters') return typingInto(node);
  if (node.isContentEditable) return true;
  if (guard === 'arrows') return KEEPS_ARROWS.includes(node.tagName);
  if (guard === 'space') return KEEPS_SPACE.includes(node.tagName);
  if (guard === 'undo') return KEEPS_UNDO.includes(node.tagName);
  return false;
}

// Capture, so the arrows reach this before the preview's media controls do.
document.addEventListener('keydown', (evt) => {
  const combo = keyCombo.fromEvent(evt);
  if (!combo) return;
  if (menuOpen && combo === 'Escape') {
    evt.preventDefault();
    closeMenus();
    return;
  }
  const action = actionByKey.get(combo);
  if (!action) return;
  if (evt.repeat && !action.repeat) return;
  if (modalOpen()) return;
  // V3.8. An editor docked into Start Frame or End Frame keeps its keys, as it
  // would in its window, where the main window's shortcuts never hear them.
  if (evt.target && evt.target.closest && evt.target.closest('.dock-host')) return;
  if (!action.simple && !timelineDriving()) return;
  // V5.7. A tool the mode does not show has no key either.
  if (action.feature && !modeAllows(action.feature)) return;
  if (keyBlocked(action.guard, document.activeElement)) return;
  if (!action.enabled()) {
    if (action.take) evt.preventDefault();
    return;
  }
  // Without this a focused button would be pressed as well by Space, and the
  // browser would do its own thing with the rest.
  evt.preventDefault();
  if (action.stop) evt.stopPropagation();
  closeMenus();
  action.run();
}, true);

// ---- the menu bar ----

const menuBar = el('menuBar');
let menuOpen = null;      // { head, drop } of the dropdown that is down

// The names of keys that are words, as t() sees them. Literals, so that
// check-locales.js can find them.
function keyWord(word) {
  const words = {
    Ctrl: t('Ctrl'),
    Shift: t('Shift'),
    Alt: t('Alt'),
    Del: t('Del'),
    Space: t('Space'),
    Home: t('Home'),
    End: t('End'),
  };
  return words[word] || word;
}

function actionKeyText(action) {
  return keyCombo.display(action.shown || (action.keys || [])[0] || '', keyWord);
}

function closeMenus() {
  if (!menuOpen) return;
  closeFlyout();
  menuOpen.head.classList.remove('menu-bar__head--open');
  menuOpen.drop.remove();
  menuOpen = null;
}

// ---- V4.1. Supported Types and About, beside their entries ----
//
// The user: "Hover-only menu entry and on pop-up keeps it, shows a popup
// window besides". A panel to the right of the dropdown (to the left when the
// window has no room), level with its entry, up for as long as the pointer is
// on the entry or on the panel, and gone when another entry is hovered or the
// menu closes. A click or Enter on the entry shows it too, for the keyboard.

let flyout = null;        // { item, node, kind }

function closeFlyout() {
  if (!flyout) return;
  flyout.item.classList.remove('menu-drop__item--flyout');
  flyout.node.remove();
  flyout = null;
}

function flyoutList(rows) {
  const list = document.createElement('dl');
  list.className = 'modal__list menu-flyout__list';
  for (const [term, text] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = term;
    const dd = document.createElement('dd');
    dd.dataset.noTranslate = '';
    dd.textContent = text;
    list.append(dt, dd);
  }
  return list;
}

function flyoutHeading(text) {
  const head = document.createElement('div');
  head.className = 'modal__section';
  head.textContent = text;
  return head;
}

async function fillTypesFlyout(node) {
  const types = await window.lwclipper.supportedTypes();
  const list = (xs) => (xs || []).map((e) => String(e).toUpperCase()).join(', ');
  node.replaceChildren(
    flyoutHeading(t('Input Types')),
    flyoutList([
      [t('Video'), list(types.video)],
      [t('Audio'), list(types.audio)],
      [t('Images'), list(types.image)],
    ]),
    flyoutHeading(t('Output Types')),
    flyoutList([
      [t('Video'), list((types.videoOut || []).map((f) => f.label))],
      [t('Audio'), list((types.audioOut || []).map((f) => f.label))],
    ]),
  );
}

async function fillAboutFlyout(node) {
  const about = await window.lwclipper.aboutInfo();
  const name = document.createElement('div');
  name.className = 'menu-flyout__name';
  name.dataset.noTranslate = '';
  name.textContent = 'LWClipper ' + about.app;
  const unknown = t('not found');
  const link = document.createElement('button');
  link.className = 'menu-flyout__link';
  link.dataset.noTranslate = '';
  link.textContent = about.github.replace(/^https?:\/\//, '');
  link.title = about.github;
  link.addEventListener('click', () => {
    window.lwclipper.openGithub();
    closeMenus();
  });
  node.replaceChildren(
    name,
    flyoutHeading(t('Bundled')),
    flyoutList([
      ['ffmpeg', about.ffmpeg || unknown],
      ['yt-dlp', about.ytdlp || unknown],
      ['Electron', about.electron],
      ['Chromium', about.chrome],
      ['Node.js', about.node],
    ]),
    flyoutHeading(t('Source code')),
    link,
  );
}

/**
 * V5.5. File > Open recent: a row a project, newest first, the folder it is
 * in as the row's tooltip. One that is no longer where it was is greyed and
 * says so. A click opens it the way a dropped project opens, the question
 * about the project already open included.
 */
async function fillRecentFlyout(node) {
  const list = await window.lwclipper.recentProjects();
  if (!list.length) {
    const none = document.createElement('div');
    none.className = 'menu-flyout__empty';
    none.textContent = t('No recent projects');
    node.replaceChildren(none);
    return;
  }
  const rows = list.map((p) => {
    const row = document.createElement('button');
    row.className = 'clip-menu__item';
    row.dataset.noTranslate = '';
    row.textContent = p.missing ? t('{name} (missing)', { name: p.name }) : p.name;
    row.title = p.path;
    row.disabled = p.missing || busy;
    row.addEventListener('click', () => {
      closeMenus();
      openProjectPath(p.path);
    });
    return row;
  });
  const line = document.createElement('div');
  line.className = 'menu-drop__divider';
  const clear = document.createElement('button');
  clear.className = 'clip-menu__item';
  clear.textContent = t('Clear list');
  clear.addEventListener('click', async () => {
    await window.lwclipper.clearRecentProjects();
    closeMenus();
  });
  node.replaceChildren(...rows, line, clear);
}

function openFlyout(item, kind) {
  if (flyout && flyout.item === item) return;
  closeFlyout();
  const node = document.createElement('div');
  node.className = 'clip-menu menu-flyout';
  node.dataset.flyout = kind;
  const place = () => {
    if (!flyout || flyout.node !== node || !menuOpen) return;
    const drop = menuOpen.drop.getBoundingClientRect();
    const row = item.getBoundingClientRect();
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    const right = drop.right + 2;
    const left = right + w > window.innerWidth - 4 ? Math.max(4, drop.left - w - 2) : right;
    node.style.left = left + 'px';
    node.style.top = Math.max(4, Math.min(row.top - 5, window.innerHeight - h - 4)) + 'px';
  };
  node.textContent = t('Loading...');
  document.body.appendChild(node);
  item.classList.add('menu-drop__item--flyout');
  flyout = { item, node, kind };
  place();
  const fill = kind === 'about' ? fillAboutFlyout : kind === 'recent' ? fillRecentFlyout : fillTypesFlyout;
  fill(node).then(place, () => {
    node.textContent = t('Could not be read.');
    place();
  });
}

/** The dropdown under a heading, built from the table as it is right now. */
function openMenu(head) {
  closeMenus();
  const drop = document.createElement('div');
  drop.className = 'clip-menu menu-drop';
  drop.setAttribute('role', 'menu');
  let lastWasItem = false;
  for (const action of ACTIONS) {
    if (action.divider) {
      if (action.divider === head.dataset.menu && lastWasItem) {
        const line = document.createElement('div');
        line.className = 'menu-drop__divider';
        drop.appendChild(line);
        lastWasItem = false;
      }
      continue;
    }
    if (action.menu !== head.dataset.menu) continue;
    // V5.7. Left out, not greyed: a mode that shows a tool it does not have
    // is no simpler than the one that has it.
    if (action.feature && !modeAllows(action.feature)) continue;
    const item = document.createElement('button');
    item.className = 'clip-menu__item menu-drop__item';
    item.setAttribute('role', action.checked ? 'menuitemcheckbox' : 'menuitem');
    item.dataset.action = action.id;
    const label = document.createElement('span');
    label.className = 'menu-drop__label';
    label.textContent = action.label();
    // V4.5. The user: no column kept for it, "The checkmark should be
    // displayed right after its menu entry, not before."
    if (action.checked) {
      const on = !!action.checked();
      item.setAttribute('aria-checked', String(on));
      if (on) {
        const tick = document.createElement('span');
        tick.className = 'menu-drop__tick';
        tick.textContent = '✓';
        label.appendChild(tick);
      }
    }
    const key = document.createElement('span');
    key.className = 'menu-drop__key';
    key.textContent = action.flyout ? '›' : actionKeyText(action);
    item.append(label, key);
    // V4.1. Hovering an entry shows its flyout, or puts away another's.
    item.addEventListener('pointerenter', () => {
      if (action.flyout) openFlyout(item, action.flyout);
      else closeFlyout();
    });
    // The same gate a key press goes through, so an entry is greyed exactly
    // when its key would do nothing.
    item.disabled = (!action.simple && !timelineDriving()) || !action.enabled();
    item.addEventListener('click', () => {
      if (action.flyout) {
        openFlyout(item, action.flyout);
        return;
      }
      closeMenus();
      if (!action.enabled()) return;
      action.run();
    });
    drop.appendChild(item);
    lastWasItem = true;
  }
  document.body.appendChild(drop);
  const r = head.getBoundingClientRect();
  const w = drop.offsetWidth;
  drop.style.left = Math.max(4, Math.min(r.left, window.innerWidth - w - 4)) + 'px';
  drop.style.top = (r.bottom + 2) + 'px';
  head.classList.add('menu-bar__head--open');
  menuOpen = { head, drop };
}

/** V4.1. A heading that is a button of its own: Export. */
function runHeadAction(head) {
  closeMenus();
  const action = ACTIONS.find((a) => a.id === head.dataset.run);
  if (!action || !action.enabled()) return;
  action.run();
}

/** Whether Export can be pressed now, kept up by the bar's own refresh. */
function refreshMenuBar() {
  for (const head of menuBar.querySelectorAll('.menu-bar__head[data-run]')) {
    const action = ACTIONS.find((a) => a.id === head.dataset.run);
    head.disabled = !action || !action.enabled();
  }
}

for (const head of menuBar.querySelectorAll('.menu-bar__head[data-run]')) {
  head.addEventListener('click', () => runHeadAction(head));
  head.addEventListener('pointerenter', () => {
    if (menuOpen) closeMenus();
  });
}

for (const head of menuBar.querySelectorAll('.menu-bar__head[data-menu]')) {
  // On the press, so a press on an open heading can close it, and a press and
  // drag into the dropdown is how a menu has always been worked as well.
  head.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0) return;
    evt.preventDefault();
    if (menuOpen && menuOpen.head === head) closeMenus();
    else openMenu(head);
  });
  // With one dropdown down, the pointer moving onto another heading opens that
  // one instead, the way every menu bar behaves.
  head.addEventListener('pointerenter', () => {
    if (menuOpen && menuOpen.head !== head) openMenu(head);
  });
  // A heading is worked by its press; the click that follows does nothing more.
  // Enter and Space on a focused heading arrive as a click with no press.
  head.addEventListener('click', (evt) => {
    if (evt.detail !== 0) return;
    if (menuOpen && menuOpen.head === head) closeMenus();
    else openMenu(head);
  });
}

// A press anywhere outside the bar and its dropdown puts it away.
document.addEventListener('pointerdown', (evt) => {
  if (!menuOpen) return;
  if (menuOpen.drop.contains(evt.target) || menuBar.contains(evt.target)) return;
  if (flyout && flyout.node.contains(evt.target)) return;
  closeMenus();
}, true);
window.addEventListener('blur', closeMenus);
window.addEventListener('resize', closeMenus);
refreshMenuBar();

// ---- V4.4.1. The render resolution in the menu bar ----
//
// The user: "move the "Render Resolution X x Y" in the center of the menu bar
// if it fits, else right bound in the menu bar. Like this there is even more
// space on the main window". In advanced editing the readout was the only
// thing left in the row above the previews, so the row goes and the readout
// lives in the menu bar. Simple editing has no menu bar and keeps the row.
// Centred on the bar while it clears the last heading, right-aligned once it
// would not (a narrow window, or longer German headings).

const MENU_RESOLUTION_GAP = 12;

function placeMenuResolution() {
  const home = timelineDriving() ? menuBar : videoHead;
  if (renderResolution.parentNode !== home) home.appendChild(renderResolution);
  renderResolution.classList.remove('render-resolution--right');
  if (home !== menuBar || renderResolution.hidden) return;
  const heads = menuBar.querySelectorAll('.menu-bar__head');
  const last = heads[heads.length - 1];
  if (!last) return;
  const fits = renderResolution.getBoundingClientRect().left
    >= last.getBoundingClientRect().right + MENU_RESOLUTION_GAP;
  renderResolution.classList.toggle('render-resolution--right', !fits);
}

// Anything that changes a width the test reads: the window, a heading's label
// after a language switch, the readout's own numbers.
if (typeof ResizeObserver === 'function') {
  const watch = new ResizeObserver(() => placeMenuResolution());
  watch.observe(menuBar);
  watch.observe(renderResolution);
  menuBar.querySelectorAll('.menu-bar__head').forEach((h) => watch.observe(h));
}
placeMenuResolution();

// ---- V4.5. The timeline header's readouts ----
//
// The keyframe and loop readouts sit centred on the header, and the hint is
// right-aligned on it. With both readouts up in a narrow window (or with the
// longer German hint) the centre runs into the hint, so the pair slides left
// to end before it, the way the menu bar's resolution gives way to the
// headings. If it cannot clear the title and the button on the left either,
// the hint steps aside: what is on now matters more than how to zoom.

const timelineReadouts = document.querySelector('.timeline-readouts');

function placeTimelineReadouts() {
  const head = timelineReadouts.parentElement;
  const hint = el('timelineHint');
  timelineReadouts.style.left = '';
  timelineReadouts.style.transform = '';
  hint.style.visibility = '';
  const box = timelineReadouts.getBoundingClientRect();
  if (!box.width) return;
  const hintBox = hint.getBoundingClientRect();
  if (!hintBox.width || box.right + MENU_RESOLUTION_GAP <= hintBox.left) return;
  // The right edge of whatever shows on the left: the title, Open Project,
  // the project's name.
  let leftEdge = head.getBoundingClientRect().left;
  for (const kid of head.children) {
    if (kid === hint || kid === timelineReadouts) continue;
    const r = kid.getBoundingClientRect();
    if (r.width) leftEdge = Math.max(leftEdge, r.right);
  }
  const headLeft = head.getBoundingClientRect().left + head.clientLeft;
  const slid = hintBox.left - MENU_RESOLUTION_GAP - box.width;
  if (slid >= leftEdge + MENU_RESOLUTION_GAP) {
    timelineReadouts.style.left = `${slid - headLeft}px`;
  } else {
    hint.style.visibility = 'hidden';
    timelineReadouts.style.left = `${Math.max(box.left, leftEdge + MENU_RESOLUTION_GAP) - headLeft}px`;
  }
  timelineReadouts.style.transform = 'translateY(-50%)';
}

// Either readout appearing, going or changing its text, the hint's own text
// (a fine drag, Catching up...), the window, a language switch.
if (typeof ResizeObserver === 'function') {
  const watch = new ResizeObserver(() => placeTimelineReadouts());
  watch.observe(timelineReadouts);
  watch.observe(el('timelineHint'));
  watch.observe(timelineReadouts.parentElement);
}
