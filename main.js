'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, screen, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const crypto = require('crypto');

// Everything the app keeps for itself sits under one folder. Electron has no
// 'localAppData' path name, and its 'appData' is Roaming, which a domain profile
// would try to sync, so Local is read from the environment with the standard
// location as the fallback. This has to run before the app is ready, or
// Chromium has already opened its files at the old path. The download cache is
// deliberately not here: it holds videos, and lives somewhere visible.
const localAppData = process.env.LOCALAPPDATA
  || path.join(app.getPath('home'), 'AppData', 'Local');
app.setPath('userData', path.join(localAppData, 'LWClipper', 'data'));

// V5.4. The log, beside the data and before anything else can go wrong: every
// run of a tool and every error of either half of the app is a line in it
// (src/log.js). The monitor only watches: what Electron does with an error
// nobody caught is left as it was.
const log = require('./src/log');
log.init(path.join(localAppData, 'LWClipper', 'logs'));
process.on('uncaughtExceptionMonitor', (err) => log.error('main', 'uncaught: ' + log.errorText(err)));
process.on('unhandledRejection', (reason) => log.error('main', 'unhandled rejection: ' + log.errorText(reason)));
require('./src/processRunner').setObserver(log.toolEnded);
// Every window's own errors, the editor windows' as well: what the page
// writes to its console as an error, and a page that went down.
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event, level, message, line, sourceId) => {
    // Electron 33 hands these over one by one; later ones as fields of the event.
    const lvl = typeof level === 'number' ? level : ({ error: 3, warning: 2 })[event && event.level] || 0;
    if (lvl < 3) return;
    const text = typeof message === 'string' ? message : String((event && event.message) || '');
    const from = typeof sourceId === 'string' ? sourceId : String((event && event.sourceId) || '');
    const at = typeof line === 'number' ? line : Number(event && event.lineNumber) || 0;
    log.error('window', text + (from ? '\n' + path.basename(from.split('?')[0]) + ':' + at : ''));
  });
  contents.on('render-process-gone', (_evt, details) => {
    if (details && details.reason !== 'clean-exit') {
      log.error('window', 'the page went down: ' + details.reason + ' (exit code ' + details.exitCode + ')');
    }
  });
});

const toolPaths = require('./src/toolPaths');
const ytdlp = require('./src/ytdlp');
const trimmer = require('./src/trimmer');
const composer = require('./src/composer');
const renderDevice = require('./src/renderDevice');
const waveform = require('./src/waveform');
const audioTracks = require('./src/audioTracks');
const filmstrip = require('./src/filmstrip');
const loopScan = require('./src/loopScan');
const projectFile = require('./src/project');
const projectClaim = require('./src/claim');
const autosave = require('./src/autosave');
const settings = require('./src/settings');
const locales = require('./src/locales');
// The dialogs below are the only sentences this side of the app writes, and
// they read off the same table the window does.
const t = locales.t;
const {
  safeFilename, AUDIO_EXTS, VIDEO_EXTS, IMAGE_EXTS, OUTPUT_FORMATS, outputsFor,
  containerFor, compressionDisplay, stepForBitrate,
} = require('./src/backend');
// V2.3. For IMAGE_SECONDS alone: how long a still opens at is the model's to
// say, and describeMedia is where a still first gets a length. Requiring the
// module here rather than repeating the number is the same rule PROJECT_EXT
// follows, and for the same reason: two spellings of one fact is one of them
// being wrong.
const timelineModel = require('./src/timeline');
const { ProcessCancelledError, runProcess } = require('./src/processRunner');
const ytdlpUpdate = require('./src/ytdlpUpdate');
const recentProjects = require('./src/recentProjects');
const launchArgs = require('./src/launchArgs');
const tempFiles = require('./src/tempFiles');

// V3.8.5. One app, however it was started. A .lwc double-clicked while the app
// is open goes to the window that is already there, which asks the Different
// LWC Project question if a project is open, rather than to a second app
// beside it. The lock is keyed on userData, so a portable and an installed
// copy are one app too: they share that folder.
//
// The files waiting for the window, oldest first. Several can arrive at once:
// Explorer starts one process per file when several are selected and opened.
let outsideQueue = launchArgs.projectArgs(process.argv, process.cwd(), projectFile.EXT);
// Packaged builds only. A development run shares userData with the installed
// app, and handing its launch to that one and quitting would look like the
// dev build failing to start.
const firstInstance = !app.isPackaged
  || app.requestSingleInstanceLock({ open: outsideQueue });
// Gone before ready, so none of the startup below runs and nothing the running
// app owns (its session marker, its waveforms) is touched. The guards in
// whenReady and will-quit are for the moment before the exit lands.
if (!firstInstance) app.exit(0);

// ffprobe reads the duration either way; the extension only decides whether the
// trim runs the audio path (stream copy) or the video path. Both lists live in
// backend.js so the dialog filter and the popup stay in step.

let mainWindow;
let currentCancelToken = null;

// The height the window opens at, and the floor the automatic fit works from:
// it may grow past this when the content needs it, never shrink below it.
//
// Measured on a real window, and the distinction matters: an offscreen
// BrowserWindow has no frame, so a height set on one of those is all client
// area, while this one spends about 36px of it on the title bar. 842 came from
// an offscreen measurement and left the preview frames squeezed by exactly that
// much, which is what the fit kept growing back out, landing on 878.
//
// 845 is that 878 less the 33px the cookie row took up before it moved into
// the settings panel. Measured the same way: the running window reported 33px
// spare under the preview controls once the row was gone, and the fit cannot
// give that back on its own because this is the floor it works from.
const BASE_HEIGHT = 845;

// The fit gives up the moment the user takes the size into their own hands, and
// never comes back for the rest of the run. Anything we set ourselves is
// recorded first so the resize it causes is not mistaken for theirs.
let autoHeight = true;
let lastAutoHeight = null;

/**
 * Where the window opens: the rightmost monitor, asked for on 2026-09-24.
 *
 * "Is it possible to always open the app on the right monitor (monitor 1 in
 * windows)?" Windows' own monitor numbering is not something Electron exposes,
 * and on this machine the two side monitors report the same label, so there is
 * nothing to match a name against. **Position is the one handle there is**, and
 * it is also the thing the user described first: the greatest bounds.x is the
 * rightmost display. It keeps meaning the same thing if the monitors are ever
 * rearranged, where an index or a saved id would quietly start meaning another
 * screen.
 *
 * Note that the rightmost is not the primary here: the primary is the 2560x1440
 * in the middle, so getPrimaryDisplay would have opened on the wrong one.
 *
 * Centred in the **work area** rather than in the bounds, so the taskbar does
 * not take a strip off the bottom of the window, and never above the top of it,
 * because a title bar off the top of a screen cannot be dragged back down.
 *
 * Null when there is only one display, where Electron's own placement is
 * already right and setting a position is only a way to get it wrong.
 */
function openingSpot(width, height) {
  const all = screen.getAllDisplays();
  if (all.length < 2) return null;
  const right = all.reduce((far, d) => (d.bounds.x > far.bounds.x ? d : far));
  const area = right.workArea;
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + Math.max(0, (area.height - height) / 2)),
  };
}

const BASE_WIDTH = 1000;
const MIN_WIDTH = 820;
const MIN_HEIGHT = BASE_HEIGHT - 40;

/**
 * V4.11.1. The size the window was left at, to open at again: "Other sizes
 * should also be saved so the user-moved layout stays each time the app gets
 * reopened". The frames are measured inside the window, so a layout put back
 * into a window of another size would not be the layout that was left.
 *
 * Held to what the window may be and to the screen it will open on. `auto`
 * says the window was still fitting its own height when it was left, and
 * then only the width is taken: the fit works the height out again, as it
 * always has. Null when nothing was saved or it cannot be read.
 */
function keptWindowSize() {
  const saved = settings.get('windowSize');
  if (!saved || typeof saved !== 'object') return null;
  const width = Math.round(Number(saved.width));
  const height = Math.round(Number(saved.height));
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  const all = screen.getAllDisplays();
  const display = all.length < 2
    ? screen.getPrimaryDisplay()
    : all.reduce((far, d) => (d.bounds.x > far.bounds.x ? d : far));
  const area = display.workArea;
  const auto = saved.auto !== false;
  return {
    width: Math.max(MIN_WIDTH, Math.min(width, area.width)),
    height: auto ? BASE_HEIGHT : Math.max(MIN_HEIGHT, Math.min(height, area.height)),
    maximized: saved.maximized === true,
    auto,
  };
}

function createWindow() {
  // Without this a development run shows Electron's default icon in the
  // taskbar and on the window: it runs as plain electron.exe. A built
  // executable has carried the icon itself since 4.11.2, when the installer
  // needed it for its shortcuts and rcedit was let run again.
  const icon = toolPaths.appIconPath();
  // V4.11.1. At the size it was left at, when there is one.
  const kept = keptWindowSize();
  const openWidth = kept ? kept.width : BASE_WIDTH;
  const openHeight = kept ? kept.height : BASE_HEIGHT;
  if (kept && !kept.auto) autoHeight = false;
  // Passed to the constructor rather than set afterwards, so the window is
  // never painted on one monitor and then moved to another.
  const spot = openingSpot(openWidth, openHeight);
  mainWindow = new BrowserWindow({
    ...(icon ? { icon } : {}),
    ...(spot || {}),
    width: openWidth,
    // The frame boxes are locked to 16:9 of their own width, so height the
    // preview section is given beyond what its title, frame and controls need
    // cannot be used and shows as an empty strip under the controls.
    // BASE_HEIGHT is where that strip measures 0 in the state the app opens in,
    // and it is the largest height that does, which leaves the spectrum as tall
    // as it can be.
    //
    // No height gives a zero strip and an exactly 16:9 box at once, since a
    // pixel of one is a pixel of the other. Closing the strip wins, because
    // object-fit: contain keeps the picture's own ratio whatever the box does,
    // so the cost is half a pixel of letterbox rather than a distorted frame.
    //
    // Only the opening state is flush. Loading a local file takes the quality
    // frame away and hands its 63px to a section that cannot grow into it, so
    // the strip comes back at about 38px. That is deliberate rather than
    // overlooked: flattening it too would mean sizing the window for the state
    // it is not usually in, and costing the spectrum another 40px to do it.
    height: openHeight,
    minWidth: MIN_WIDTH,
    // 40px of shrink below the default, the same latitude the old 920/880 pair
    // allowed. Nothing scrolls at that height in any of the three states.
    minHeight: MIN_HEIGHT,
    backgroundColor: '#1e1e22',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.setMenuBarVisibility(false);

  // Only a height we did not set counts as the user resizing. Dragging the
  // window wider leaves the height alone, so that on its own does not stop the
  // fit, which is about height only.
  lastAutoHeight = openHeight;
  mainWindow.on('resize', () => {
    if (!autoHeight || mainWindow.isDestroyed()) return;
    const height = mainWindow.getSize()[1];
    if (height !== lastAutoHeight) autoHeight = false;
  });

  // V4.11.1. The size written down a moment after it stops changing, as it
  // would be restored down: a maximized window is remembered as maximized
  // over the size it goes back to. Not while minimized or fullscreen, which
  // are not sizes anybody chose for next time.
  mainWindow.on('resize', noteWindowSize);
  mainWindow.on('maximize', noteWindowSize);
  mainWindow.on('unmaximize', noteWindowSize);
  if (kept && kept.maximized) mainWindow.maximize();
  // V4.11.2. Advanced editing opens maximized however the window was left:
  // "if the app is in advanced editing mode, always open it in
  // windowed-fullscreen", the user on 2026-11-14. Maximized is that: the whole
  // of the screen's work area and still a window, where F11's fullscreen takes
  // the title bar and the taskbar as well. On the screen openingSpot put the
  // window on. Simple editing still opens the way it was left.
  // V5.7. Advanced editing then is the two modes with a timeline now,
  // Advanced and Expert; simple editing is Easy.
  else if (settings.get('editingMode') !== 'easy') mainWindow.maximize();

  // Step 21c-2. The split is shared differently when the window is maximized,
  // and only the main process knows that it is. Both events fire after the
  // window has already changed size, so the renderer may well have laid out for
  // the new size before this arrives: what it does with it has to be written
  // for either order.
  const sayState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('window:state',
      { maximized: mainWindow.isMaximized() || mainWindow.isFullScreen() });
  };
  mainWindow.on('maximize', sayState);
  mainWindow.on('unmaximize', sayState);
  mainWindow.on('enter-full-screen', sayState);
  mainWindow.on('leave-full-screen', sayState);

  // Step 13. Closing with unsaved work asks first. Only the renderer knows
  // whether there is any, so the close is held, the question is sent across,
  // and closeAllowed is what comes back: set once and the next close goes
  // straight through, which is what stops this from being a loop.
  mainWindow.on('close', (evt) => {
    if (closeAllowed || !mainWindow || mainWindow.isDestroyed()) return;
    // V3.6.1. A page that has crashed can never answer, and holding the
    // window for it left a window nothing but Task Manager could close.
    if (mainWindow.webContents.isCrashed()) return;
    evt.preventDefault();
    mainWindow.webContents.send('app:closing');
  });

  // V3.6.1. The page crashing while the app goes on: the window would stay
  // blank. It is loaded again instead, and this run's own auto-saves are then
  // offered the way a crashed run's are at startup. Popped out editors run in
  // the same page and went down with it, so they go.
  //
  // Loaded half a second later rather than from inside this event: measured,
  // a reload started in here gave a page that crashed again 130 ms later.
  // Not again within ten seconds of the last one, so a page that crashes as
  // it loads is not loaded for ever; that one is left closable, and the next
  // start offers the restore.
  let lastReload = 0;
  mainWindow.webContents.on('render-process-gone', (_evt, details) => {
    if (!details || details.reason === 'clean-exit') return;
    pageCrashed = true;
    for (const child of mainWindow.getChildWindows()) {
      if (!child.isDestroyed()) child.destroy();
    }
    if (Date.now() - lastReload < 10000) return;
    lastReload = Date.now();
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    }, 500);
  });

  // V3.3. The crop popups as windows of their own, at the user's word,
  // 2026-11-03: "separately moveable but bound to the main window. If you
  // minimize the main window all goes down, if you close a single child only
  // that closes". An owned window (parent) is exactly that on Windows: it
  // stays above the main window, goes down and comes back up with it, and is
  // closed with it.
  //
  // The window is opened by the page with window.open on a blank document, so
  // it runs in the page's own process and the page moves the popup's panel
  // into it: the crop code goes on drawing into the same canvases from the
  // same frames, with nothing copied across. Only names the page uses for
  // this are let through; any other window.open is refused.
  mainWindow.webContents.setWindowOpenHandler(({ frameName }) => {
    if (!POPOUT_NAME.test(frameName || '')) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...popoutBounds(frameName),
        parent: mainWindow,
        minimizable: false,
        backgroundColor: '#1e1e22',
        autoHideMenuBar: true,
        ...(icon ? { icon } : {}),
      },
    };
  });
  mainWindow.webContents.on('did-create-window', (child, { frameName }) => {
    child.setMenuBarVisibility(false);
    // V3.7.1. By its name, for the page to fit its height to what it holds.
    popoutWindows.set(frameName, child);
    child.on('closed', () => {
      if (popoutWindows.get(frameName) === child) popoutWindows.delete(frameName);
    });
    // V3.8. The user: "Let any window snap into or on top of 'Start Frame' or
    // 'End Frame'", with "While dragging a window ... highlight the Start/End
    // Frames right away". Dragged by hand, the page is told where the pointer
    // is over the main window on every step, and once more when it is let go,
    // and takes it from there. 'will-move' comes only from a move by hand,
    // never from setBounds, and 'moved' once at the end of one.
    const short = frameName.slice('lwc-pop-'.length);
    let dragFrom = null;
    const pointer = () => {
      const p = screen.getCursorScreenPoint();
      const c = mainWindow.getContentBounds();
      const z = mainWindow.webContents.getZoomFactor() || 1;
      return { name: short, x: (p.x - c.x) / z, y: (p.y - c.y) / z };
    };
    child.on('will-move', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (!dragFrom) dragFrom = child.getNormalBounds();
      mainWindow.webContents.send('popout:drag', pointer());
    });
    child.on('moved', () => {
      if (!dragFrom || !mainWindow || mainWindow.isDestroyed()) return;
      // Where it was before this drag, kept should the drop dock it: popped
      // out again it goes back there rather than over the frame it left.
      preDrag.set(child, dragFrom);
      dragFrom = null;
      mainWindow.webContents.send('popout:drop', pointer());
    });
    // Where it was left, for next time, kept with the settings. Followed as it
    // moves and is resized and written once it has closed: a window the page
    // closes, which is Accept and Cancel, goes without a close event of its
    // own. Only a sensible size counts, since a window hidden with a minimized
    // main one can report nothing.
    let last = null;
    const follow = () => {
      if (child.isDestroyed()) return;
      const b = child.getNormalBounds();
      if (b.width > 100 && b.height > 100) last = { x: b.x, y: b.y, width: b.width, height: b.height };
    };
    follow();
    child.on('move', follow);
    child.on('resize', follow);
    child.on('closed', () => {
      // V3.8. Docked: where it was before it was dragged onto the frame.
      const keep = (docking.has(child) && preDrag.get(child)) || last;
      docking.delete(child);
      preDrag.delete(child);
      if (!keep) return;
      const spots = { ...(settings.get('popoutBounds') || {}) };
      spots[frameName] = keep;
      settings.set({ popoutBounds: spots });
    });
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// V3.3. The names the page may open a popped out editor under.
const POPOUT_NAME = /^lwc-pop-[a-z]+$/;

// V4.1. A first size for the windows that are not a picture to edit.
const POPOUT_SIZES = { 'lwc-pop-prefs': [580, 640], 'lwc-pop-keys': [620, 720], 'lwc-pop-transition': [720, 500], 'lwc-pop-vfx': [1100, 760], 'lwc-pop-loop': [900, 900] };

// V5.0. The VFX window has three parts side by side. The user: "the vfx
// window should have a decent width so that all 3 columns fit, maybe like
// 50% of the total window width for now". Half the main window wide and most
// of it high, and never under what the three parts need.
const POPOUT_SHARES = { 'lwc-pop-vfx': { of: [0.5, 0.8], least: [900, 600] } };

// V3.7.1. The editor windows open now, by their names.
const popoutWindows = new Map();
// V3.8. Where a window was before the drag that last moved it, and the ones
// the page has docked, which close to be shown in the main window instead.
const preDrag = new WeakMap();
const docking = new WeakSet();

// V3.8. The page is taking a window into Start Frame or End Frame: when it
// closes, it is remembered where it was before it was dragged there.
ipcMain.handle('popout:docked', (_event, { name }) => {
  const child = popoutWindows.get('lwc-pop-' + String(name || ''));
  if (child && !child.isDestroyed()) docking.add(child);
  return true;
});

// V3.7.1. The user: "Open each window as its required max height so that the
// full 90% of the window default width gets used for the preview and all
// elements fit in vertically without scrolling". The page says how tall its
// content wants to be at the window's width; the window takes that, held to
// the screen it is on and moved up if its bottom would run off it. Its width
// and its place across are left as they were.
ipcMain.handle('popout:fit', (_event, { name, height }) => {
  const child = popoutWindows.get('lwc-pop-' + String(name || ''));
  const want = Math.round(Number(height));
  if (!child || child.isDestroyed() || !Number.isFinite(want) || want < 100) return false;
  if (child.isMaximized() || child.isFullScreen() || child.isMinimized()) return false;
  const outer = child.getBounds();
  const inner = child.getContentBounds();
  const frame = outer.height - inner.height;
  const area = screen.getDisplayMatching(outer).workArea;
  const tall = Math.min(want, area.height - frame);
  // A pixel or two of rounding is not worth moving the window for, and acting
  // on it is what would turn rounding into a loop.
  if (Math.abs(tall - inner.height) < 2) return true;
  const outerTall = tall + frame;
  const y = Math.max(area.y, Math.min(outer.y, area.y + area.height - outerTall));
  child.setBounds({ x: outer.x, y, width: outer.width, height: outerTall }, false);
  return true;
});

/**
 * Where a popped out editor opens: where it was last closed, when that is
 * still on a screen, or else a size that suits a crop, over the main window.
 */
function popoutBounds(name) {
  const spots = settings.get('popoutBounds') || {};
  // V3.8.2. Bar Settings, Shape Settings and Edit Text were one window, named
  // media, until they could be open together; each starts where it was left.
  const saved = spots[name] || (/^lwc-pop-(bar|shape|text)$/.test(name) ? spots['lwc-pop-media'] : null);
  if (saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) {
    const onScreen = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return saved.x + 80 > a.x && saved.x + 80 < a.x + a.width
        && saved.y + 20 > a.y && saved.y + 20 < a.y + a.height;
    });
    if (onScreen) return saved;
  }
  const host = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null;
  // V4.1 and V4.2. Preferences and Key Binds are lists, not a picture to edit.
  const size = POPOUT_SIZES[name] || [960, 760];
  // V5.0. Or a share of the main window, never under the size it needs.
  const share = host ? POPOUT_SHARES[name] : null;
  const width = share ? Math.max(share.least[0], Math.round(host.width * share.of[0])) : size[0];
  const height = share ? Math.max(share.least[1], Math.round(host.height * share.of[1])) : size[1];
  if (!host) return { width, height };
  return {
    width,
    height,
    x: Math.round(host.x + (host.width - width) / 2),
    y: Math.round(host.y + Math.max(0, (host.height - height) / 2)),
  };
}

// Set by the renderer once it has asked about unsaved work, or when there was
// none to ask about. Never reset: a window only closes once.
let closeAllowed = false;

ipcMain.handle('app:allowClose', () => {
  closeAllowed = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  return true;
});

// V4.0. File, Close LWClipper. A close like the window's own X, so it is held
// for the unsaved work question exactly as that one is.
ipcMain.handle('app:close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  return true;
});

// V4.1. Settings, About: the app's version and the tools bundled with it. Each
// tool is asked once a run, on the first hover, and the answer kept: they do
// not change under a running app, and a spawn per hover would be felt.
const GITHUB_URL = 'https://github.com/Ceeser1/LWClipper';
let aboutCache = null;

function toolVersion(exe, args, pattern) {
  return new Promise((resolve) => {
    if (!exe) {
      resolve(null);
      return;
    }
    let out = '';
    let child;
    // V5.7.2. A yt-dlp killed at the 8 seconds unpacked into a folder of its
    // own, which goes once it has closed (src/tempFiles.js toolRun).
    const own = tempFiles.toolRun(exe);
    try {
      child = spawn(exe, args, { windowsHide: true, env: own.env });
    } catch {
      own.done();
      resolve(null);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* gone */ }
    }, 8000);
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => {
      clearTimeout(timer);
      own.done();
      resolve(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      own.done();
      const m = pattern.exec(out);
      resolve(m ? m[1] : (out.trim().split(/\r?\n/)[0] || null));
    });
  });
}

ipcMain.handle('app:about', async () => {
  if (!aboutCache) {
    const [ffmpeg, ytdlpVersion] = await Promise.all([
      toolVersion(toolPaths.findFfmpeg(), ['-version'], /ffmpeg version (\S+)/),
      toolVersion(toolPaths.findYtDlp(), ['--version'], /^\s*(\S+)/),
    ]);
    aboutCache = {
      app: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      ffmpeg,
      ytdlp: ytdlpVersion,
      github: GITHUB_URL,
    };
  }
  return aboutCache;
});

// V5.4. Settings > Update yt-dlp. yt-dlp fetches its own newest release into
// the app's folder (src/ytdlpUpdate.js); this only starts it, on a click, as
// the one job running, so Cancel stops it like any other.
ipcMain.handle('tools:updateYtdlp', async () => {
  if (currentCancelToken) return { ok: false, error: t('Wait for the running job to finish first.') };
  const token = startJob();
  try {
    const result = await ytdlpUpdate.update({
      bundled: toolPaths.findBundledYtDlp(),
      dir: toolPaths.ownToolsDir(),
      appVersion: app.getVersion(),
      run: (exe, args) => runProcess(exe, args, null, token),
      versionOf: (exe) => toolVersion(exe, ['--version'], /^\s*(\S+)/),
    });
    // About reads the version once and keeps it.
    aboutCache = null;
    if (result.ok) {
      log.info('main', 'yt-dlp ' + (result.updated
        ? 'updated from ' + result.from + ' to ' + result.version
        : 'is already the newest, ' + result.version));
    } else {
      log.error('main', 'yt-dlp could not be updated: ' + result.error);
    }
    return result;
  } catch (e) {
    return { ok: false, cancelled: e instanceof ProcessCancelledError, error: String(e.message || e) };
  } finally {
    currentCancelToken = null;
  }
});

// V4.4. Whether the Export window may offer the GPU, from a real encode.
ipcMain.handle('render:gpu', async () => ({
  available: await renderDevice.gpuAvailable(toolPaths.findFfmpeg()),
}));

// V4.1. About's link. The one address it may open, and only in the browser.
ipcMain.handle('shell:openGithub', () => shell.openExternal(GITHUB_URL));

// V4.1. The Rendering modal's Open Folder: the folder with the file chosen.
ipcMain.handle('shell:showInFolder', (_event, filePath) => {
  const target = String(filePath || '');
  if (target && fs.existsSync(target)) shell.showItemInFolder(target);
  else if (target) shell.openPath(path.dirname(target));
  return true;
});

app.whenReady().then(() => {
  log.info('main', 'LWClipper ' + app.getVersion() + ' started (Electron ' + process.versions.electron
    + ', Chromium ' + process.versions.chrome + ', ' + process.platform + ' ' + require('os').release()
    + (app.isPackaged ? ', packaged' : ', from source') + ')');
  if (!firstInstance) return;
  // V4.0. No application menu at all. Electron installs a default one, and
  // hiding its bar left its keys working behind the app's back: Ctrl+R
  // reloaded the page and lost the session, Ctrl+W closed the window, Ctrl+M
  // minimized it and Ctrl+Plus and Minus zoomed the whole interface. Every key
  // the window answers to is its own now (renderer/app/actions.js), and text
  // boxes keep copy, paste and undo without a menu on Windows.
  Menu.setApplicationMenu(null);
  // First start only: open in the language Windows is set to display in, when
  // there is a translation for it. Writing it means every start after this one
  // reads a saved choice rather than guessing again, so switching the app to
  // English on a German machine sticks.
  if (settings.isFirstRun()) {
    settings.set({ language: locales.matchSystem(app.getPreferredSystemLanguages()) });
  }
  // V4.12. The waveforms and thumbnails of the last run are no longer swept
  // here: they are what a project opened again draws from, see will-quit.
  // V5.7.1. What a crash or a killed run left in the app's temp folder, an
  // hour old or more (src/tempFiles.js).
  tempFiles.sweep();
  // V3.6.1. Before the window, so the page's first question finds the answer.
  startSession();

  // Step 4 of the V2 plan, a throwaway development path. Reached only with
  // --v2-slice on the command line, and the folder it loads is outside the
  // packaged file list, so a shipped build cannot take this branch at all.
  // Goes away with the slice.
  if (process.argv.includes('--v2-slice')) {
    require('./dev/slice').open();
    return;
  }

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// V4.12. Waveforms and thumbnails stay when the app closes. They used to go
// with it, at both ends of every run, on the reasoning that they are worth
// nothing once the app is closed. That was true of a trimmer that held one
// file; a project is opened again and again, and each opening read every
// source through once more to draw what it had drawn the day before
// (measured: 13 seconds of ffmpeg for the thumbnails of one 18 minute clip,
// again at every zoom). Each entry is keyed by its file's path, size and
// time, so a file that changed is extracted afresh, and "Clear cache" empties
// both folders. What does still end here is an extraction in flight: left
// running it would outlive the app and write a sheet nothing then describes.
app.on('will-quit', () => {
  // The running app's work, not this one's.
  if (!firstInstance) return;
  waveform.abort();
  filmstrip.abort();
  // V5.8. A sound track half copied is of no use to the next run either.
  audioTracks.abort();
  loopScan.release();
  endSession();
  // V5.7.1. Whatever temporary file this run did not get to delete.
  tempFiles.clearOwn();
});

/** How much the waveforms, thumbnails and copied sound tracks take up on disk, in bytes. */
function derivedCacheBytes() {
  let total = 0;
  for (const dir of [waveform.peaksPath(), filmstrip.stripPath(), audioTracks.tracksPath()]) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue; // Never created.
    }
    for (const name of names) {
      try {
        total += fs.statSync(path.join(dir, name)).size;
      } catch {
        // Gone since the listing.
      }
    }
  }
  return total;
}

function sendProgress(frac, text) {
  if (mainWindow) mainWindow.webContents.send('job:progress', { frac, text });
}

function startJob() {
  currentCancelToken = { cancelled: false };
  return currentCancelToken;
}

ipcMain.handle('tools:status', () => {
  return {
    ytdlp: !!toolPaths.findYtDlp(),
    ffmpeg: !!toolPaths.findFfmpeg(),
    ffprobe: !!toolPaths.findFfprobe(),
    cacheSizeMb: toolPaths.cacheSizeBytes() / 1048576,
    cacheDir: toolPaths.cacheDir(),
  };
});

// Step 18. A clear is no longer everything in the folder. The rule is the
// user's and it lives in src/claim.js: a cached file goes only when every
// project claiming it was ticked. A file nothing claims falls out of the same
// line rather than being a case of its own, and clearing those is what this
// button has always done.
ipcMain.handle('tools:clearCache', (_event, ticked) => {
  const claims = claimsOnDisk();
  const doomed = projectClaim.deletableFiles(claims, ticked, toolPaths.cacheFileNames());
  let freed = toolPaths.clearCache(doomed);
  // V4.12. And the waveforms and thumbnails, all of them, whichever projects
  // were ticked: they are kept between runs now and this is what empties
  // them. Nothing in them is anyone's work. They are drawn again from the
  // files the next time a clip is shown, the open project's included.
  const derived = derivedCacheBytes();
  waveform.clearPeaks();
  filmstrip.clearStrips();
  // V5.8. And the sound tracks copied out for the preview. One the open
  // project is playing stays (Windows keeps an open file); the rest are
  // copied again when their rows are next shown.
  audioTracks.clearTracks();
  freed += Math.max(0, derived - derivedCacheBytes());
  // After the delete rather than before: a claim is given up only once the
  // files it named are actually gone, so a clear that fails halfway leaves
  // every project still protecting whatever survived it.
  const on = new Set((ticked || []).map((id) => String(id).toLowerCase()));
  for (const entry of claims) {
    if (on.has(entry.id.toLowerCase())) removeClaim(entry.id);
  }
  return freed / 1048576;
});

// Everything the settings panel needs in one round trip: the values, the list
// the dropdown is built from, and the table the interface is translated with.
function settingsPayload() {
  return {
    settings: settings.all(),
    languages: locales.LANGUAGES,
    strings: locales.strings(settings.get('language')),
    appFilesDir: appFilesDir(),
  };
}

ipcMain.handle('settings:get', () => settingsPayload());

ipcMain.handle('settings:set', (_event, patch) => {
  settings.set(patch && typeof patch === 'object' ? patch : {});
  return settingsPayload();
});

// The folder the app keeps itself in, which is the parent of userData. Offered
// for opening and for deleting, and named in the panel so it is not a mystery
// where an app that was never installed has put things.
function appFilesDir() {
  return path.dirname(app.getPath('userData'));
}

// V5.4. Settings > Open log folder. Made first, so it opens on a first start
// that has not written a line yet.
ipcMain.handle('shell:openLogs', () => {
  const dir = log.folder();
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});

ipcMain.handle('shell:openAppFiles', () => {
  const dir = appFilesDir();
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});

ipcMain.handle('dialog:chooseCacheFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a folder for the cache',
    properties: ['openDirectory', 'createDirectory'],
    // One above the cache rather than inside it. What is being picked is the
    // folder the cache sits in, so opening in its parent shows the choice that
    // is already made alongside the alternatives, instead of opening in a
    // folder whose only contents are cached files.
    defaultPath: path.dirname(toolPaths.cacheDir()),
  });
  if (result.canceled || !result.filePaths.length) return { cancelled: true };
  // Read before the setting moves, or it reports the new folder as the old one.
  const from = toolPaths.cacheDir();
  const next = settings.set({ cacheDir: result.filePaths[0] });
  const to = toolPaths.cacheDir();
  // Whatever was already downloaded goes with it. Leaving it behind would put
  // the files somewhere the app no longer looks, where they neither count
  // towards the size shown nor come back on the next load, and Clear cache
  // could never reach them again either.
  const moved = toolPaths.moveCache(from, to);
  // The folder name is still appended underneath, so this reports where files
  // will actually go rather than what was picked.
  return { cancelled: false, cacheDir: to, moved, settings: next };
});

/**
 * Removes the app's own folder from LocalAppData. Chromium keeps files in there
 * open for as long as this process lives, so deleting in-process would leave
 * the locked ones behind. A detached command waits for this PID to go and then
 * takes the folder, which is the only way to get all of it.
 */
ipcMain.handle('app:deleteAppFiles', async () => {
  const dir = appFilesDir();
  const choice = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    // 'Cancel' is deliberately the English word and deliberately not translated.
    // Windows lays a task dialog out by what it recognises: a label it knows as
    // a standard button goes in the row along the bottom and everything else
    // becomes a command link in the middle. It knows "Cancel" and has never
    // heard of "Abbrechen", so translating this one turned the dialog into two
    // stacked blocks in German and left it alone in English. Handing it the
    // word it knows keeps one layout in every language, and the caption on
    // screen is then Windows' own, in whatever language Windows is set to.
    buttons: ['Cancel', t('Delete App files')],
    defaultId: 0,
    cancelId: 0,
    title: t('Delete App files'),
    message: t('Delete everything in {dir}?', { dir }),
    // One literal on one line however long it runs: check-locales reads the
    // first string of a t() call as the key, so a sentence built by joining two
    // of them would register as its first half and never be translated.
    detail: t('This removes the settings and the language files. The app closes to do it. Your saved clips and the download cache are not touched.'),
  });
  if (choice.response !== 1) return { cancelled: true };

  // Written to a file rather than passed as a command line: the folder path
  // goes in as plain text, so nothing here depends on how quotes survive being
  // handed through spawn to cmd.
  //
  // It waits with ping rather than timeout. timeout reads the console to watch
  // for a keypress, and a detached process has no console, so it fails on the
  // spot instead of waiting; that is what left the folder behind, because rmdir
  // then ran while this process still had every file in it open. ping needs no
  // console. It retries for about a minute in case something is slow to let go,
  // then removes itself either way.
  const script = [
    '@echo off',
    'set /a tries=0',
    ':again',
    'set /a tries+=1',
    'ping -n 3 127.0.0.1 >nul 2>&1',
    'rmdir /s /q "' + dir + '" >nul 2>&1',
    'if not exist "' + dir + '" goto done',
    'if %tries% lss 30 goto again',
    ':done',
    'del "%~f0" >nul 2>&1',
    '',
  ].join('\r\n');
  // In the app's temp folder, named so the exit below leaves it alone: it is
  // still running then (src/tempFiles.js).
  let scriptPath;
  try {
    scriptPath = tempFiles.lasting('remove', '.cmd');
    fs.writeFileSync(scriptPath, script);
  } catch {
    return { cancelled: false, error: 'Could not write the cleanup step.' };
  }
  spawn('cmd.exe', ['/c', scriptPath], {
    detached: true, windowsHide: true, stdio: 'ignore',
  }).unref();
  app.quit();
  return { cancelled: false };
});

ipcMain.handle('job:cancel', () => {
  if (!currentCancelToken) return;
  currentCancelToken.cancelled = true;
  // Killing is what actually stops a job that has gone quiet. Flipping the flag
  // alone only takes effect on the next line of output, which may never come.
  if (currentCancelToken.kill) currentCancelToken.kill();
});

ipcMain.handle('video:probe', async (_event, { url, cookies }) => {
  const token = startJob();
  try {
    return { ok: true, data: await ytdlp.probe(url, cookies, token) };
  } catch (e) {
    return { ok: false, cancelled: e instanceof ProcessCancelledError, error: String(e.message || e) };
  } finally {
    currentCancelToken = null;
  }
});

ipcMain.handle('video:download', async (_event, { videoId, sourceUrl, title, format, cookies }) => {
  const token = startJob();
  try {
    const media = await ytdlp.download(videoId, sourceUrl, title, format, cookies, sendProgress, token);
    return { ok: true, data: media };
  } catch (e) {
    return { ok: false, cancelled: e instanceof ProcessCancelledError, error: String(e.message || e) };
  } finally {
    currentCancelToken = null;
  }
});

ipcMain.handle('video:trim', async (_event, { media, destination, start, end, accurate, compression, audio, crop, video }) => {
  const token = startJob();
  try {
    const saved = await trimmer.trim(
      media, destination, start, end, accurate, compression, audio, crop, video, sendProgress, token);
    return { ok: true, data: saved };
  } catch (e) {
    return { ok: false, cancelled: e instanceof ProcessCancelledError, error: String(e.message || e) };
  } finally {
    currentCancelToken = null;
  }
});

/**
 * Advanced mode's save: the whole timeline rendered to one file.
 *
 * The composite twin of video:trim above, and it deliberately reads the same:
 * one job token, one progress channel, the same shape of answer. What differs
 * is only what is being encoded.
 *
 * The container comes from the name the dialog produced, exactly as it does for
 * a trim, so typing a different extension into the dialog is what picks the
 * format on both paths rather than only on one.
 */
ipcMain.handle('video:compose', async (_event, {
  layers, project, trim, destination, compression, device,
}) => {
  const token = startJob();
  try {
    const hasVideo = (layers || []).some((l) => l.type === 'video' && l.enabled && l.src);
    const format = containerFor(destination, !hasVideo);
    // V5.8. A sound that plays a later sound track of a file that no longer
    // has one, said by name before ffmpeg says it in its own words.
    const gone = composer.missingSoundTracks(layers || [], trimmer.probeMedia);
    if (gone.length) {
      throw new Error(t('{name} plays sound track {n} of its file, which the file does not have. Switch that layer off or remove the clip to export.',
        { name: gone[0].name, n: gone[0].track + 1 }));
    }
    // V5.4. And what each video file's colours are to be read as.
    const sources = composer.sourceColours(layers || [],
      composer.sourceSizes(layers || [], trimmer.probeMedia), trimmer.probeMedia);
    // V4.4. The GPU when it was asked for (or Auto) and it opens here. An
    // audio file has no picture to encode, so it never asks the probe.
    const gpu = hasVideo && renderDevice.sanitizeChoice(device) !== 'cpu'
      && renderDevice.gpuCanWrite(format)
      && await renderDevice.gpuAvailable(toolPaths.findFfmpeg());
    const encoder = renderDevice.resolveEncoder(device, format, gpu);
    const job = { layers, project, trim, output: destination, format, compression, sources };
    let saved;
    let fellBack = false;
    try {
      saved = await composer.render({ ...job, encoder }, sendProgress, token);
    } catch (e) {
      // A GPU that opened for the probe can still refuse a real job (out of
      // encoder sessions, a frame size it will not take). The CPU writes the
      // same file, so the export goes on there rather than failing.
      if (encoder !== 'nvenc' || e instanceof ProcessCancelledError) throw e;
      fellBack = true;
      sendProgress(0, t('The GPU could not render this, rendering on the CPU...'));
      saved = await composer.render({ ...job, encoder: 'cpu' }, sendProgress, token);
    }
    return {
      ok: true, data: saved, device: encoder === 'nvenc' && !fellBack ? 'gpu' : 'cpu', fellBack,
    };
  } catch (e) {
    return { ok: false, cancelled: e instanceof ProcessCancelledError, error: String(e.message || e) };
  } finally {
    currentCancelToken = null;
  }
});

// V4.12. `stopped` says the analysis was ended on purpose, by a newer request
// for the same file or by a clear, which is not the same answer as a file
// with no sound in it: the window may ask again, and does.
ipcMain.handle('audio:peaks', async (_event, { filePath, duration, buckets, stream }) => {
  try {
    return { ok: true, data: await waveform.peaksFor(filePath, duration, buckets, stream) };
  } catch (e) {
    return { ok: false, error: String(e.message || e), stopped: !!(e && e.stopped) };
  }
});

ipcMain.handle('audio:abortPeaks', () => waveform.abort());

// V5.8. The file the preview plays one sound track of a file from: the file
// itself when it has only the one, and otherwise that track as a file of its
// own (src/audioTracks.js).
ipcMain.handle('audio:track', async (_event, { filePath, stream }) => {
  try {
    return { ok: true, file: await audioTracks.playableFor(filePath, stream, trimmer.probeMedia) };
  } catch (e) {
    return { ok: false, error: String(e.message || e), stopped: !!(e && e.stopped) };
  }
});

// Thumbnails for one timeline clip. Returns the sheet as a path; the renderer
// turns it into a file URL and draws sub-rectangles out of it.
ipcMain.handle('video:filmstrip', async (_event, { filePath, duration, tiles, at }) => {
  try {
    return { ok: true, data: await filmstrip.stripFor(filePath, duration, tiles, at) };
  } catch (e) {
    // V4.12. Stopped on purpose is not "no video stream", see audio:peaks.
    return { ok: false, error: String(e.message || e), stopped: !!(e && e.stopped) };
  }
});

// V5.6. The Loop Editor's search: a stretch of a video file measured for the
// frames that close a loop best (src/loopScan.js). Not a job: the window has
// its own progress bar and its own stop, and the timeline stays usable.
ipcMain.handle('loop:search', async (_event, job) => {
  try {
    const found = await loopScan.search(job || {}, (share) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('loop:progress', share);
    });
    return { ok: true, data: found };
  } catch (e) {
    return { ok: false, error: String(e.message || e), stopped: !!(e && e.stopped) };
  }
});

ipcMain.handle('loop:stop', () => loopScan.stop());

// The window closed: the small pictures it searched are let go of.
ipcMain.handle('loop:release', () => loopScan.release());

ipcMain.handle('dialog:openAudio', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a replacement audio track',
    properties: ['openFile'],
    filters: [
      { name: 'Audio', extensions: AUDIO_EXTS.map((e) => e.slice(1)) },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };

  const filePath = result.filePaths[0];
  const { duration, hasAudio, audioDefault } = trimmer.probeMedia(filePath);
  if (!duration || !hasAudio) {
    return { ok: false, error: 'That file has no audio track ffmpeg can read.' };
  }
  return {
    ok: true,
    data: { path: filePath, name: path.basename(filePath), duration, audioDefault },
  };
});

// V3.6. Edit Mask's Custom: a picture of the user's own, from pictures only.
ipcMain.handle('dialog:openMaskImage', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a picture for the mask',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: IMAGE_EXTS.map((e) => e.slice(1)) }],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
  return { ok: true, path: result.filePaths[0] };
});

// V5.1. Apply LUT: a colour table of the user's own, a .cube file.
// V5.3. Or a .3dl file.
ipcMain.handle('dialog:openLut', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a LUT file',
    properties: ['openFile'],
    filters: [{ name: 'LUT (.cube, .3dl)', extensions: ['cube', '3dl'] }],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
  return { ok: true, path: result.filePaths[0] };
});

// Its text, which the preview makes its own table of. Not ok when the file is
// gone, is no file, or is larger than any colour table is.
ipcMain.handle('lut:read', async (_event, filePath) => {
  try {
    const stat = fs.statSync(String(filePath));
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return { ok: false };
    return { ok: true, text: fs.readFileSync(String(filePath), 'utf8') };
  } catch {
    return { ok: false };
  }
});

// V5.3. A table read out of a file the encoder cannot read (a .3dl), as the
// text of a .cube: written beside the drawn pictures of an export, under a
// name made of the text itself, so the same table is written once.
ipcMain.handle('lut:cube', (_event, text) => {
  try {
    const body = String(text || '');
    if (!body || body.length > 96 * 1024 * 1024) return { ok: false };
    const name = 'lut-' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 24) + '.cube';
    const file = path.join(genImageDir(), name);
    if (fs.existsSync(file)) return { ok: true, path: file };
    fs.mkdirSync(genImageDir(), { recursive: true });
    const part = file + '.part';
    fs.writeFileSync(part, body);
    fs.renameSync(part, file);
    return { ok: true, path: file };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

// `steps` is what the compression slider reads at each of its four positions,
// or null for a format with nothing to compress, which is how WAV switches the
// control off without the renderer needing its own list of special cases.
const describeOutput = (f) => ({
  key: f, label: OUTPUT_FORMATS[f].label, steps: compressionDisplay(f),
});

ipcMain.handle('media:supportedTypes', () => {
  return {
    video: VIDEO_EXTS.map((e) => e.slice(1)),
    audio: AUDIO_EXTS.map((e) => e.slice(1)),
    image: IMAGE_EXTS.map((e) => e.slice(1)),
    // The save row builds its toggle from these, so the buttons and the
    // encoders cannot come to disagree about what the app can write.
    videoOut: outputsFor(false).map(describeOutput),
    audioOut: outputsFor(true).map(describeOutput),
  };
});

ipcMain.handle('path:quickSaveTarget', (_event, { title, isAudio, format }) => {
  return toolPaths.quickSaveTarget(title, isAudio, format);
});

// The format toggle in the save row decides what this opens on: that format is
// the pre-selected filter and the extension on the suggested name. The others
// stay in the list, so the dialog is still a way to change your mind.
ipcMain.handle('dialog:saveAs', async (_event, { title, isAudio, format, isProject }) => {
  const chosen = containerFor('x.' + String(format || ''), isAudio);
  const ordered = [chosen, ...outputsFor(isAudio).filter((f) => f !== chosen)];
  const result = await dialog.showSaveDialog(mainWindow, {
    // The same dialog serves both saves, and they are not the same act: one
    // cuts a clip out of a file, the other renders a timeline.
    title: isProject ? 'Export project as' : 'Save clip as',
    defaultPath: safeFilename(title) + '.' + chosen,
    filters: ordered.map((f) => ({ name: OUTPUT_FORMATS[f].dialogName, extensions: [f] })),
  });
  return result.canceled ? null : result.filePath;
});

/**
 * What the app needs to know about a file on disk. Shared by the Open File
 * dialog and by a dropped file, so the two cannot come to disagree about what
 * counts as loadable. Deliberately does not reject on extension: the dialog has
 * always had an "All files" option, and anything ffprobe can read a duration
 * from works, so a dropped file is held to exactly the same standard.
 */
function describeMedia(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  // A project is not media, and every route that opens a file comes through
  // here: the Open File dialog, the drop zone at the top, and a file dropped on
  // an empty track. Answering it once is what keeps three callers from each
  // having to know what a .lwc is, and it replaces the only thing they used to
  // get, which was ffprobe failing to find a duration in a JSON file.
  if (ext === '.' + PROJECT_EXT) return { ok: false, project: true, path: filePath };
  const { duration, hasAudio, width, height, fps, videoCodec, audioCodec, audioBitrate, audioStreams, audioDefault } =
    trimmer.probeMedia(filePath);
  // V2.3. A still has no duration, and until now that was the app's whole
  // definition of media: ffprobe reports no format duration for a png or a jpg,
  // so the line below refused every image before anything else got a look at
  // it. A picture is media with a size and no length, which is a third kind of
  // input rather than a broken one, so it is recognised by extension and given
  // the length the model says a still gets.
  const isImage = IMAGE_EXTS.includes(ext);
  if (isImage && !(width > 0 && height > 0)) {
    return { ok: false, error: 'ffprobe could not read that image.' };
  }
  if (!duration && !isImage) {
    return { ok: false, error: 'ffprobe could not read a duration from that file.' };
  }
  const isAudio = AUDIO_EXTS.includes(ext);
  // What the save row should open on: the format the file already is, where the
  // app can write that format, and the usual default where it cannot. Saving a
  // .mov as a .mov is the least surprising thing it can offer, and it is also
  // the one choice that might avoid a re-encode entirely.
  const sourceFormat = containerFor(filePath, isAudio);
  return {
    ok: true,
    data: {
      path: filePath,
      title: path.basename(filePath, ext),
      // A still opens at the length the model gives one, and the model is the
      // only thing that gets to say what that is.
      duration: isImage ? timelineModel.IMAGE_SECONDS : duration,
      isAudio,
      isImage,
      hasAudio,
      // V5.8. Each of its sound tracks: the timeline gives every one a row.
      audioStreams: isImage ? [] : audioStreams,
      // And the one of them Easy mode hears, see trimmer.probeMedia.
      audioDefault: isImage ? 0 : audioDefault,
      width,
      height,
      // Advanced editing seeds the project's frame rate from its first source,
      // the way it already seeds the frame size. Not from a still: ffprobe
      // reports 25 for a png, which is the png_pipe demuxer's own default and
      // says nothing at all about the picture. A project whose rate came from
      // an image would be at 25 because a jpg was dropped on it.
      fps: isImage ? 0 : fps,
      videoCodec,
      audioCodec,
      sourceFormat,
      // Where the compression slider should start for a source whose format
      // measures itself in bitrates, so an mp3 opens at its own rate.
      compressionPreset: stepForBitrate(sourceFormat, audioBitrate),
    },
  };
}

ipcMain.handle('media:describe', (_event, filePath) => describeMedia(filePath));

// ---- the project file ----
//
// Step 13. src/project.js decides what a .lwc says and what to make of one;
// everything here is the parts it refuses to do, which is touching a disk.

// src/project.js owns what a .lwc is, this included: describeMedia above reads
// it too, and two spellings of the same extension is one of them being wrong.
const PROJECT_EXT = projectFile.EXT;

function statOrNull(filePath) {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

ipcMain.handle('project:saveDialog', async (_event, suggested) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save project',
    defaultPath: suggested || path.join(app.getPath('videos'), 'Project.' + PROJECT_EXT),
    filters: [{ name: 'LWClipper project', extensions: [PROJECT_EXT] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
  return { ok: true, path: result.filePath };
});

// ---- claims: which cached downloads a project still wants ----
//
// Step 18. Clear cache deletes what is in the cache folder, and a project that
// references a download is a project whose media that deletes. The cache cannot
// know a project exists, so projects say so: saving or opening one records what
// it wants, and clearing reads the records.
//
// Written on open as well as on save, which is the user's call and the right
// one: opening is when the app first learns a project exists at all. Without it
// every project written before Step 18 would have a gap, with files at risk and
// no row to untick.

const claimFileFor = (id) =>
  path.join(toolPaths.projectsDir(), id + '.' + projectClaim.EXT);

/** Every readable claim, with whether its project is still where it said. */
function claimsOnDisk() {
  const dir = toolPaths.projectsDir();
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return []; // Nothing has ever claimed anything.
  }
  const out = [];
  for (const file of names) {
    if (path.extname(file).toLowerCase() !== '.' + projectClaim.EXT) continue;
    let parsed;
    try {
      parsed = projectClaim.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue; // Unreadable. The app wrote it and can write it again.
    }
    if (!parsed.ok) continue;
    out.push({
      id: path.basename(file, path.extname(file)),
      claim: parsed.claim,
      // The project itself, gone from where it was. Listed rather than swept:
      // a project moved to another drive would otherwise silently lose its
      // protection, and one that is really orphaned is worth saying so about.
      missing: !statOrNull(parsed.claim.project.path),
    });
  }
  return out;
}

function removeClaim(id) {
  try {
    fs.rmSync(claimFileFor(id), { force: true });
  } catch {
    // Already gone, or held open. Nothing here is worth failing a save for.
  }
}

/** Which of these sources are files sitting in the cache folder itself. */
function cacheNamesOf(sources) {
  const dir = toolPaths.cacheDir().toLowerCase();
  const names = [];
  const seen = new Set();
  for (const src of sources || []) {
    if (!src) continue;
    const full = path.resolve(String(src));
    // The same test the reveal button uses, and without case, as Windows does.
    if (path.dirname(full).toLowerCase() !== dir) continue;
    const name = path.basename(full);
    // Once each. A video with sound is two layers over one file, and a warning
    // that names what clearing would take must not name it twice.
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names;
}

/**
 * Record what this project wants from the cache, or stop recording it.
 *
 * `previous` is who the project was a moment ago, which only the caller knows:
 * a Save As arrives with a new path and a new name, so without it the old claim
 * would be left behind and a second one written beside it. That is the ever
 * growing list the user asked not to have.
 *
 * The claim file is then named after what the project is called **now**, so the
 * folder reads as a list of projects rather than a list of what they used to be
 * called. Nothing reads a claim by its name, so the rename costs nothing:
 * matchFor is what finds one again.
 *
 * A project with nothing cached has its claim removed rather than emptied. An
 * empty claim protects nothing and would sit in the list forever asking to be
 * understood.
 */
function writeClaim(filePath, name, sources, previous) {
  const files = cacheNamesOf(sources);
  const claims = claimsOnDisk();
  const existing = (previous && projectClaim.matchFor(claims, previous))
    || projectClaim.matchFor(claims, { path: filePath, name });
  if (!files.length) {
    if (existing) removeClaim(existing.id);
    return null;
  }
  // Its own id is not taken from itself: a project saved again under the same
  // name keeps its claim rather than becoming a second one with a suffix.
  const taken = claims.filter((c) => !existing || c.id !== existing.id).map((c) => c.id);
  const id = projectClaim.idFor(name, taken);
  try {
    fs.mkdirSync(toolPaths.projectsDir(), { recursive: true });
    fs.writeFileSync(claimFileFor(id), projectClaim.stringify(projectClaim.build({
      name, path: filePath, files, app: app.getVersion(),
    })), 'utf8');
  } catch {
    return null; // Read-only, or a drive that is not there. The save still stands.
  }
  if (existing && existing.id !== id) removeClaim(existing.id);
  return id;
}

/**
 * A stat per source for its fingerprint, and its path relative to `dir`.
 * V3.6.1 gave this its own function, since an auto-save needs the stats too;
 * it passes no `dir`, so it records no relative paths.
 */
function sourceFacts(state, dir) {
  const stats = {};
  const relatives = {};
  // V4.5. The Project Media files as well, which need a reference of their
  // own when they are not on the timeline.
  for (const src of sourcesOf(state)) {
    if (!src || stats[src] !== undefined) continue;
    stats[src] = statOrNull(src);
    const rel = dir ? projectFile.relativePath(dir, src, path) : null;
    if (rel) relatives[src] = rel;
  }
  return { stats, relatives };
}

/** V4.5. Every file a project holds, the timeline's and Project Media's. */
function sourcesOf(state) {
  return [...(state.layers || []).map((l) => l.src), ...(state.media || []).map((m) => m && m.src)];
}

/**
 * Write the project.
 *
 * The renderer hands over the state and this side adds what only it can know:
 * a stat per source for the fingerprints, and each source's path relative to
 * wherever the file is going.
 */
ipcMain.handle('project:save', (_event, { filePath, state, previous }) => {
  try {
    const { stats, relatives } = sourceFacts(state, path.dirname(filePath));
    const doc = projectFile.serialise(state, {
      stats, relatives, app: app.getVersion(),
      // Step 18. The file records what it is called, so that a claim in the
      // cache can still find it after it is renamed from outside the app.
      name: path.basename(filePath, '.' + PROJECT_EXT),
    });
    fs.writeFileSync(filePath, projectFile.stringify(doc), 'utf8');
    const name = path.basename(filePath, '.' + PROJECT_EXT);
    // After the write, not before: a claim for a project that failed to save is
    // a claim for a file that does not exist.
    // V4.5. A download in Project Media and not on the timeline is wanted
    // just as much, so Clear cache has to ask about it too.
    writeClaim(filePath, name, sourcesOf(state), previous);
    noteRecentProject(filePath);
    return { ok: true, path: filePath, name };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

ipcMain.handle('project:openDialog', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open project',
    properties: ['openFile'],
    filters: [
      { name: 'LWClipper project', extensions: [PROJECT_EXT] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
  return openProject(result.filePaths[0]);
});

/** Where each layer's file is now, and which custom mask pictures are gone. */
function resolveSources(parsed, dir) {
  const statuses = {};
  for (const layer of parsed.doc.layers) {
    const ref = layer.ref || (layer.src ? { path: layer.src } : null);
    if (!ref) continue;
    const found = projectFile.candidatesFor(ref, dir, path.join)
      .map((p) => ({ path: p, stat: statOrNull(p) }));
    statuses[layer.id] = projectFile.statusFor(ref, found);
  }
  // V3.6. A custom mask's picture that is no longer where it was. The track
  // still opens, without its mask, rather than being left out.
  const masksMissing = parsed.doc.layers
    .filter((l) => l.mask && typeof l.mask === 'object' && l.mask.src && !statOrNull(l.mask.src))
    .map((l) => l.id);
  // V4.5. Project Media's files, found the way a track's are, one verdict an
  // entry in the list's order.
  const mediaStatuses = (parsed.mediaRefs || []).map((ref) => projectFile.statusFor(ref,
    projectFile.candidatesFor(ref, dir, path.join).map((p) => ({ path: p, stat: statOrNull(p) }))));
  return { statuses, masksMissing, mediaStatuses };
}

/**
 * Read a project and work out where each of its files actually is.
 *
 * Every reference is resolved here rather than in the renderer, because
 * deciding it needs a stat per candidate path and the renderer is sandboxed
 * with no filesystem at all. What comes back is the document plus one verdict
 * per layer, which is exactly what the missing-files modal is a picture of.
 */
function openProject(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return { ok: false, error: 'unreadable', detail: String(err && err.message) };
  }
  const parsed = projectFile.parse(text);
  if (!parsed.ok) return { ok: false, error: parsed.error, version: parsed.version };
  // V3.6.1. An auto-save, from the restore window or opened by hand, opens
  // as the project it is a copy of.
  if (parsed.autosave) return openAutosave(filePath, parsed);

  const { statuses, masksMissing, mediaStatuses } = resolveSources(parsed, path.dirname(filePath));
  const name = path.basename(filePath, '.' + PROJECT_EXT);
  // Opening is when the app learns this project exists, so it claims here too.
  // The identity to match on is what the file says it was last called, which is
  // what catches a .lwc renamed from outside the app: the claim still carries
  // that name and the two agree without ever having met.
  writeClaim(filePath, name,
    [...parsed.doc.layers.map((l) => (statuses[l.id] && statuses[l.id].path) || l.src),
      ...parsed.doc.media.map((m, i) => (mediaStatuses[i] && mediaStatuses[i].path) || m.src)],
    { path: filePath, name: parsed.meta.name });
  noteRecentProject(filePath);
  return {
    ok: true,
    path: filePath,
    name,
    doc: parsed.doc,
    meta: parsed.meta,
    // V3.3. The editors' zoom and pan, kept beside the document.
    views: parsed.views,
    // V5.0. The notes the project has already shown.
    notes: parsed.notes,
    // V3.3. The undo stack the project was saved with.
    history: parsed.history,
    statuses,
    masksMissing,
    mediaStatuses,
  };
}

ipcMain.handle('project:open', (_event, filePath) => openProject(filePath));

// ---- V5.5. File > Save current frame as PNG ----
//
// The picture is the window's own drawing of the frame at the project's size,
// handed over as the bytes of a PNG; this side only asks where it goes and
// writes it. On the Desktop to begin with, like Quick-Save.
ipcMain.handle('frame:save', async (_event, { bytes, name }) => {
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: t('Save current frame as PNG'),
      defaultPath: path.join(app.getPath('desktop'), safeFilename(String(name || 'frame')) + '.png'),
      filters: [{ name: 'PNG', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
    const file = /\.png$/i.test(result.filePath) ? result.filePath : result.filePath + '.png';
    fs.writeFileSync(file, Buffer.from(bytes));
    return { ok: true, path: file, name: path.basename(file) };
  } catch (err) {
    log.error('main', 'the frame could not be saved: ' + log.errorText(err));
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

// ---- V5.5. Freeze frame ----
//
// The frame the window read off a clip, kept as a PNG among the downloads
// (the cache folder), because the still that shows it is a track like any
// image and needs a file to point at. Named by what is in it, so the same
// frame frozen twice is one file, and claimed by the project when it is
// saved, like every file in there that a project uses.
ipcMain.handle('frame:keep', (_event, { bytes, name }) => {
  try {
    const data = Buffer.from(bytes);
    const key = crypto.createHash('sha1').update(data).digest('hex').slice(0, 10);
    const base = safeFilename(String(name || 'frame')).slice(0, 60) || 'frame';
    const file = path.join(toolPaths.cacheDir(), base + '_frame_' + key + '.png');
    if (!statOrNull(file)) fs.writeFileSync(file, data);
    return describeMedia(file);
  } catch (err) {
    log.error('main', 'the frozen frame could not be kept: ' + log.errorText(err));
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

// ---- V5.5. File > Open recent ----
//
// The projects last saved or opened, kept in the settings as paths. Whether
// each is still there is asked now, when the list is shown: one on a drive
// that is not plugged in is listed as missing and kept.

function noteRecentProject(filePath) {
  try {
    settings.set({ recentProjects: recentProjects.add(settings.get('recentProjects'), filePath) });
  } catch {
    // The settings could not be written; the project is open all the same.
  }
}

ipcMain.handle('project:recent', () => recentProjects.listOf(settings.get('recentProjects')).map((file) => ({
  path: file,
  name: path.basename(file, '.' + PROJECT_EXT),
  folder: path.dirname(file),
  missing: !statOrNull(file),
})));

ipcMain.handle('project:clearRecent', () => {
  settings.set({ recentProjects: null });
  return true;
});

// ---- a project opened from outside the app ----
//
// V3.8.5. The window takes the waiting files one at a time, when it is ready
// to ask about one: after the restore question at startup, and never while
// another question is up or a job is running. Main only keeps the list and
// says when it grew, since only the window knows when it can ask.

/** A second start of the app: its files join the list and the window comes forward. */
app.on('second-instance', (_event, argv, cwd, data) => {
  // What the second instance worked out from its own command line, in its own
  // folder. The argv here is Chromium's copy of it with switches added, kept
  // as the fallback.
  const named = data && Array.isArray(data.open)
    ? data.open
    : launchArgs.projectArgs(argv, cwd, projectFile.EXT);
  outsideQueue = launchArgs.enqueue(outsideQueue, named);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // Brought forward even with no file named: starting the app again while it
  // is open is asking for the window.
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (named.length) mainWindow.webContents.send('project:outside');
});

ipcMain.handle('project:takeOutside', () => outsideQueue.shift() || null);

// ---- auto-save and crash restore ----
//
// V3.6.1. src/autosave.js holds the rules: what an auto-save is called, how
// many are kept, and which runs crashed. Everything here is the disk.

const session = { id: null, crashed: [] };
// This run's page crashed and was loaded again. Its own auto-saves are then
// offered too, and its marker stays at quit until that has been answered.
let pageCrashed = false;

function autosaveDir() {
  return path.join(app.getPath('userData'), autosave.FOLDER);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // There, but not ours to signal, is still there.
    return !!(err && err.code === 'EPERM');
  }
}

function markersOnDisk() {
  let names;
  try {
    names = fs.readdirSync(autosaveDir());
  } catch {
    return [];
  }
  const out = [];
  for (const file of names) {
    const id = autosave.markerId(file);
    if (!id) continue;
    let marker = null;
    try {
      marker = autosave.markerOf(fs.readFileSync(path.join(autosaveDir(), file), 'utf8'));
    } catch {
      // Unreadable still names its run, which is then taken as gone.
    }
    out.push(marker && marker.id === id ? marker : { id, pid: 0, startedAt: '' });
  }
  return out;
}

function removeMarker(id) {
  try {
    fs.rmSync(path.join(autosaveDir(), autosave.markerName(id)), { force: true });
  } catch {
    // Held open or already gone. It is read again next start either way.
  }
}

/** Which runs crashed, read before this one says it is running. */
function startSession() {
  session.id = autosave.newSessionId(Date.now(), process.pid);
  session.crashed = autosave.crashedSessions(markersOnDisk(), pidAlive, session.id);
  try {
    fs.mkdirSync(autosaveDir(), { recursive: true });
    fs.writeFileSync(path.join(autosaveDir(), autosave.markerName(session.id)),
      JSON.stringify({ id: session.id, pid: process.pid, startedAt: new Date().toISOString() }) + '\n',
      'utf8');
  } catch {
    // A data folder that cannot be written has nothing to restore from either.
  }
}

function endSession() {
  if (session.id && !pageCrashed) removeMarker(session.id);
}

function forgetCrashes() {
  for (const id of session.crashed) removeMarker(id);
  session.crashed = [];
  pageCrashed = false;
}

/** Every auto-save in the folder, with what the restore window shows of it. */
function autosavesOnDisk() {
  const dir = autosaveDir();
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const file of names) {
    if (path.extname(file).toLowerCase() !== '.' + PROJECT_EXT) continue;
    const full = path.join(dir, file);
    let parsed;
    try {
      parsed = projectFile.parse(fs.readFileSync(full, 'utf8'));
    } catch {
      continue;
    }
    if (!parsed.ok || !parsed.autosave) continue;
    out.push({
      file: full,
      savedAt: parsed.meta.savedAt,
      session: parsed.autosave.session,
      origin: parsed.autosave.origin,
      tracks: parsed.doc.layers.length,
    });
  }
  return out;
}

/**
 * Write one auto-save and let the oldest past five go. Written beside its
 * place and renamed into it, so a crash in the middle of a write leaves the
 * last good copy rather than half a file. No relative paths: they would be
 * relative to this folder, which no media is ever beside.
 */
ipcMain.handle('autosave:write', (_event, { state, origin }) => {
  try {
    const dir = autosaveDir();
    fs.mkdirSync(dir, { recursive: true });
    const from = origin && origin.path
      ? { path: String(origin.path), name: String(origin.name || '') }
      : null;
    const base = autosave.fileNameFor(new Date(),
      safeFilename((from && from.name) || t('Unsaved project'), 80), PROJECT_EXT);
    const stem = base.slice(0, -(PROJECT_EXT.length + 1));
    let target = path.join(dir, base);
    for (let n = 2; fs.existsSync(target); n += 1) {
      target = path.join(dir, stem + ' (' + n + ').' + PROJECT_EXT);
    }
    const doc = projectFile.serialise(state, {
      stats: sourceFacts(state, null).stats,
      app: app.getVersion(),
      name: from ? from.name : '',
      autosave: { session: session.id, origin: from },
    });
    const temp = target + '.tmp';
    fs.writeFileSync(temp, projectFile.stringify(doc), 'utf8');
    fs.renameSync(temp, target);
    for (const old of autosave.toPrune(autosavesOnDisk())) {
      try {
        fs.rmSync(old.file, { force: true });
      } catch {
        // Held open. It goes on the next write.
      }
    }
    return { ok: true, file: target };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
});

// What the restore window offers: the crashed runs' auto-saves, newest first.
// Nothing to offer is the answer too, so those runs are forgotten here.
ipcMain.handle('autosave:crashed', () => {
  const from = pageCrashed ? [...session.crashed, session.id] : session.crashed;
  const found = autosave.restorable(autosavesOnDisk(), from);
  if (!found.length) forgetCrashes();
  return found;
});

// The restore window was answered. The auto-saves stay; only the question goes.
ipcMain.handle('autosave:forget', () => {
  forgetCrashes();
  return true;
});

/**
 * Open an auto-save as the project it is a copy of: saving goes back to that
 * file when it is still there, and what that file holds is what the window
 * counts unsaved work against. A copy of a project never saved opens as one
 * never saved. No claim is written, since the copy is not a project of its
 * own; the file it came from has its own claim from when it was saved.
 */
function openAutosave(filePath, parsed) {
  const { statuses, masksMissing, mediaStatuses } = resolveSources(parsed, null);
  const origin = parsed.autosave.origin;
  let home = null;
  let savedDoc = null;
  if (origin && statOrNull(origin.path)) {
    home = origin.path;
    try {
      const own = projectFile.parse(fs.readFileSync(home, 'utf8'));
      // Its layers pointed where opening it would point them.
      if (own.ok && !own.autosave) {
        const resolved = resolveSources(own, path.dirname(home));
        const found = resolved.statuses;
        savedDoc = {
          ...own.doc,
          layers: projectFile.applyStatuses(own.doc, found).layers,
          // V4.5. Its media where opening it would find them.
          media: own.doc.media.map((m, i) => {
            const st = resolved.mediaStatuses[i];
            return st && st.state === 'ok' ? { ...m, src: st.path } : m;
          }),
        };
      }
    } catch {
      // Unreadable now. Everything restored counts as unsaved, which it may be.
    }
  }
  // A file the copy and the project both use, spelled the project's way, so
  // C:/a/b.mp4 against C:\a\b.mp4 is not an unsaved change. Measured: it was,
  // with every step undone.
  if (savedDoc) {
    const key = (p) => path.resolve(String(p)).toLowerCase();
    const spelled = new Map(savedDoc.layers.filter((l) => l.src).map((l) => [l.id, l.src]));
    for (const [id, status] of Object.entries(statuses)) {
      const theirs = spelled.get(id);
      if (status.state === 'ok' && theirs && status.path && key(status.path) === key(theirs)) {
        statuses[id] = { ...status, path: theirs };
      }
    }
  }
  return {
    ok: true,
    path: home,
    name: home ? path.basename(home, '.' + PROJECT_EXT) : '',
    doc: parsed.doc,
    meta: parsed.meta,
    views: parsed.views,
    notes: parsed.notes,
    history: parsed.history,
    statuses,
    masksMissing,
    mediaStatuses,
    restored: { from: filePath, savedAt: parsed.meta.savedAt },
    savedDoc,
  };
}

// The facts only this side can take: every claim on disk, and the size of
// every file in the cache. The rows and the totals are worked out in the
// window, through the same src/claim.js this side uses, so the rule that says
// what a tick would free is written once and read from both ends of the bridge.
ipcMain.handle('tools:claims', () => {
  const dir = toolPaths.cacheDir();
  const sizes = {};
  for (const f of toolPaths.cacheFileNames()) {
    try {
      sizes[f] = fs.statSync(path.join(dir, f)).size;
    } catch {
      // Gone since the listing. It counts as nothing, which it now is.
    }
  }
  return { claims: claimsOnDisk(), sizes };
});

// Which of the sources the window has open are downloads sitting in the cache,
// by the same test the claim writer uses. A warning about what clearing takes
// is only right if it asks the question the deletion asks.
ipcMain.handle('tools:cacheNames', (_event, sources) => cacheNamesOf(sources));

ipcMain.handle('dialog:openMedia', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Load a cached or local file',
    defaultPath: toolPaths.cacheDir(),
    properties: ['openFile'],
    // Projects are in the first filter rather than only in one of their own, so
    // a .lwc is visible without anyone having to know to change the dropdown
    // first. This is the design's original ask, which Step 13 deviated from
    // because the timeline header buttons had just been built; a file the app
    // can open should be openable from the button that says Open File.
    filters: [
      {
        name: 'Audio, video, images and projects',
        extensions: [...VIDEO_EXTS, ...AUDIO_EXTS, ...IMAGE_EXTS]
          .map((e) => e.slice(1)).concat([PROJECT_EXT]),
      },
      { name: 'LWClipper project', extensions: [PROJECT_EXT] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
  return describeMedia(result.filePaths[0]);
});

// V4.5. Project Media's Add Media: any number of files, media only, since a
// project is opened rather than added.
ipcMain.handle('dialog:pickMedia', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: t('Add Media'),
    defaultPath: toolPaths.cacheDir(),
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: t('Audio, video and images'),
        extensions: [...VIDEO_EXTS, ...AUDIO_EXTS, ...IMAGE_EXTS].map((e) => e.slice(1)),
      },
      { name: t('All files'), extensions: ['*'] },
    ],
  });
  return result.canceled ? [] : result.filePaths;
});

// V4.5. A Project Media tile's picture: one frame of a video, cached like the
// filmstrips.
ipcMain.handle('media:poster', async (_event, { filePath, duration }) => {
  try {
    return { ok: true, file: await filmstrip.posterFor(filePath, duration) };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

// V4.5. View > Toggle Fullscreen (F11), for the main window.
ipcMain.handle('window:toggleFullscreen', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  mainWindow.setFullScreen(!mainWindow.isFullScreen());
  return mainWindow.isFullScreen();
});

ipcMain.handle('window:isMaximized', () =>
  !!(mainWindow && !mainWindow.isDestroyed()
    && (mainWindow.isMaximized() || mainWindow.isFullScreen())));

// V4.11.2. Advanced editing switched on while the app is open: "if
// advanced-editing mode gets toggled on, switch the window to
// windowed-fullscreen on the current screen", the user on 2026-11-14.
// maximize() acts on the screen the window is on, so the current screen needs
// no working out. A fullscreen window already has that screen and is left as
// it is.
ipcMain.handle('window:maximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isFullScreen()) return false;
  if (!mainWindow.isMaximized()) mainWindow.maximize();
  return true;
});

// Step 21c. The splitter takes the height into the user's hands without
// resizing the window, so the resize listener above cannot see it happen and
// the renderer has to say so. Same switch, same one-way trip: the fit is off
// for the rest of the run.
ipcMain.handle('window:release', () => {
  autoHeight = false;
  noteWindowSize();
});

// V4.11.1. See keptWindowSize.
let windowSizeTimer = null;
function noteWindowSize() {
  clearTimeout(windowSizeTimer);
  windowSizeTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    const b = mainWindow.getNormalBounds();
    settings.set({
      windowSize: { width: b.width, height: b.height, maximized: mainWindow.isMaximized(), auto: autoHeight },
    });
  }, 400);
}

// V4.11.1. View > Restore default layout: the window back at the size it
// first opens at, fitting its own height again, and nothing kept for next
// time. A maximized or fullscreen window is left as it is; only what it goes
// back to is forgotten.
ipcMain.handle('window:resetSize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  clearTimeout(windowSizeTimer);
  autoHeight = true;
  lastAutoHeight = BASE_HEIGHT;
  if (!mainWindow.isMaximized() && !mainWindow.isFullScreen() && !mainWindow.isMinimized()) {
    mainWindow.setSize(BASE_WIDTH, BASE_HEIGHT, false);
  }
  clearTimeout(windowSizeTimer);
  settings.set({ windowSize: null });
  return true;
});

/**
 * Grows or shrinks the window by what the renderer says the preview frames are
 * short of, or have spare. Positive is short, negative is spare. Converges
 * rather than oscillating, because growing by exactly the shortfall lands on
 * the size where there is neither.
 */
ipcMain.handle('window:fit', (_event, delta) => {
  if (!autoHeight || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMaximized() || mainWindow.isFullScreen() || mainWindow.isMinimized()) return;
  const amount = Number(delta);
  if (!Number.isFinite(amount)) return;

  const [width, height] = mainWindow.getSize();
  // Never taller than the screen it is on has room for, or the bottom of the
  // window walks off the desktop on a short display.
  const room = screen.getDisplayMatching(mainWindow.getBounds()).workAreaSize.height;
  const wanted = Math.min(Math.max(height + amount, BASE_HEIGHT), room);
  // A pixel or two of rounding is not worth moving the window for, and acting
  // on it is what would turn rounding into a loop.
  if (Math.abs(wanted - height) < 4) return;

  lastAutoHeight = wanted;
  mainWindow.setSize(width, wanted, false);
});

// Takes a file to reveal, and honours it only when the file really is in the
// cache. The button that calls this passes whatever is loaded, and a clip
// dragged in from the desktop is not a cached file at all: revealing it opened
// the desktop under a button that says cache, which read as the cache having
// moved somewhere else. Compared without case, as Windows does.
ipcMain.handle('shell:openCacheFolder', (_event, reveal) => {
  const dir = toolPaths.cacheDir();
  const file = reveal ? path.resolve(String(reveal)) : '';
  if (file && path.dirname(file).toLowerCase() === dir.toLowerCase()) {
    shell.showItemInFolder(file);
    return '';
  }
  return shell.openPath(dir);
});

// Hands the file to whatever Windows opens that type with. openPath resolves to
// an empty string on success and to the reason on failure, which is how a
// missing default program or a file that has since been moved comes back.
ipcMain.handle('shell:openFile', async (_event, filePath) => {
  const error = await shell.openPath(String(filePath || ''));
  return error ? { ok: false, error } : { ok: true };
});

ipcMain.handle('clipboard:readText', () => clipboard.readText());

/**
 * V3. The PNG a generated layer was drawn into, for the export.
 *
 * Named by a hash of everything the picture depends on, which the window hands
 * over as `key`, so the same text at the same size is written once and found
 * again by every export after it. Asked first without the picture: if the file
 * is already there the window never has to encode one. The cache is in the
 * app's own folder rather than beside the downloads, because nothing in it is
 * anything the user put there, and it is never in a project: a project is
 * redrawn from its settings on opening.
 */
//
// V4.10. Everything in it was drawn by the app's own code, and a newer
// version may draw the same settings differently: found when a star iris was
// changed and an export went on using the frames the older star had left
// there. So the folder says which version filled it, and one found filled by
// another version is emptied the first time a run asks for it. Nothing in it
// is more than a picture that can be drawn again.
let genDirChecked = false;
function genImageDir() {
  const dir = path.join(appFilesDir(), 'gen');
  if (!genDirChecked) {
    genDirChecked = true;
    try {
      const mark = path.join(dir, 'version.txt');
      const filledBy = fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8').trim() : null;
      if (filledBy !== app.getVersion()) {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(mark, app.getVersion());
      }
    } catch {
      // A folder that cannot be swept is used as it is, as it was before.
    }
  }
  return dir;
}

ipcMain.handle('gen:image', (_event, { key, png }) => {
  const name = crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 24) + '.png';
  const file = path.join(genImageDir(), name);
  if (fs.existsSync(file)) return { ok: true, path: file };
  if (!png) return { ok: true, path: null };
  try {
    fs.mkdirSync(genImageDir(), { recursive: true });
    // Written beside itself and renamed into place, so an export that dies
    // halfway through writing can never leave a cut-off PNG under a name that
    // every later export trusts.
    const part = file + '.part';
    fs.writeFileSync(part, Buffer.from(png));
    fs.renameSync(part, file);
    return { ok: true, path: file };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

/**
 * V3.3. A generated layer that moves between keyframes, as numbered frames for
 * the export, in a folder of its own named like the single PNGs are, by a hash
 * of everything the frames depend on.
 *
 * Asked with `start`: a finished folder is handed back as it is; otherwise an
 * empty `.part` folder is made beside it to draw into. Each frame then comes
 * through gen:frame, and `finish` renames the folder into place, so a sequence
 * an export gave up on halfway is never found and trusted by the next one.
 */
function genFramesDirs(key) {
  const name = 'seq-' + crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 24);
  const dir = path.join(genImageDir(), name);
  return { dir, part: dir + '.part' };
}

ipcMain.handle('gen:frames', (_event, { key, start, finish }) => {
  const { dir, part } = genFramesDirs(key);
  try {
    if (start) {
      if (fs.existsSync(dir)) return { ok: true, dir, have: true };
      fs.rmSync(part, { recursive: true, force: true });
      fs.mkdirSync(part, { recursive: true });
      return { ok: true, dir, have: false };
    }
    if (finish) {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(part, dir);
      return { ok: true, dir };
    }
    return { ok: false, error: 'gen:frames needs start or finish' };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('gen:frame', (_event, { key, index, png }) => {
  const { part } = genFramesDirs(key);
  try {
    const n = Math.max(0, Math.floor(Number(index) || 0));
    fs.writeFileSync(path.join(part, String(n).padStart(5, '0') + '.png'), Buffer.from(png));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('shell:fileUrl', (_event, filePath) => {
  // pathToFileURL escapes spaces, #, % and unicode; hand-building the string
  // silently truncated any path containing a #.
  return pathToFileURL(filePath).href;
});
