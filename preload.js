'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('lwclipper', {
  toolsStatus: () => ipcRenderer.invoke('tools:status'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  chooseCacheFolder: () => ipcRenderer.invoke('dialog:chooseCacheFolder'),
  openAppFiles: () => ipcRenderer.invoke('shell:openAppFiles'),
  // V5.4. Settings > Open log folder.
  openLogFolder: () => ipcRenderer.invoke('shell:openLogs'),
  fitWindow: (delta) => ipcRenderer.invoke('window:fit', delta),
  releaseWindowHeight: () => ipcRenderer.invoke('window:release'),
  // V4.11.1. View > Restore default layout.
  resetWindowSize: () => ipcRenderer.invoke('window:resetSize'),
  // V4.11.2. Advanced editing switched on takes the screen the window is on.
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  deleteAppFiles: () => ipcRenderer.invoke('app:deleteAppFiles'),
  clearCache: (ticked) => ipcRenderer.invoke('tools:clearCache', ticked),
  listClaims: () => ipcRenderer.invoke('tools:claims'),
  cachedNames: (sources) => ipcRenderer.invoke('tools:cacheNames', sources),
  cancelJob: () => ipcRenderer.invoke('job:cancel'),
  probe: (url, cookies) => ipcRenderer.invoke('video:probe', { url, cookies }),
  download: (videoId, sourceUrl, title, format, cookies) =>
    ipcRenderer.invoke('video:download', { videoId, sourceUrl, title, format, cookies }),
  trim: (media, destination, start, end, accurate, compression, audio, crop, video) =>
    ipcRenderer.invoke('video:trim',
      { media, destination, start, end, accurate, compression, audio, crop, video }),
  compose: (layers, project, trim, destination, compression, device) =>
    ipcRenderer.invoke('video:compose',
      { layers, project, trim, destination, compression, device }),
  gpuInfo: () => ipcRenderer.invoke('render:gpu'),
  pickMedia: () => ipcRenderer.invoke('dialog:pickMedia'),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggleFullscreen'),
  mediaPoster: (filePath, duration) => ipcRenderer.invoke('media:poster', { filePath, duration }),
  // V5.8. `stream` is which of the file's sound tracks, 0 (the first) when
  // left out.
  audioPeaks: (filePath, duration, buckets, stream) =>
    ipcRenderer.invoke('audio:peaks', { filePath, duration, buckets, stream }),
  // V5.8. A sound track other than the file's first as a file of its own,
  // which is what the preview can play.
  audioTrack: (filePath, stream) => ipcRenderer.invoke('audio:track', { filePath, stream }),
  abortAudioPeaks: () => ipcRenderer.invoke('audio:abortPeaks'),
  filmstrip: (filePath, duration, tiles, at) =>
    ipcRenderer.invoke('video:filmstrip', { filePath, duration, tiles, at }),
  // V5.6. The Loop Editor: the search, its progress, its stop, and its
  // pictures let go of when the window closes.
  loopSearch: (job) => ipcRenderer.invoke('loop:search', job),
  loopStop: () => ipcRenderer.invoke('loop:stop'),
  loopRelease: () => ipcRenderer.invoke('loop:release'),
  onLoopProgress: (callback) => {
    ipcRenderer.removeAllListeners('loop:progress');
    ipcRenderer.on('loop:progress', (_event, share) => callback(share));
  },
  openAudioTrack: () => ipcRenderer.invoke('dialog:openAudio'),
  // V3.6. Edit Mask's Custom.
  openMaskImage: () => ipcRenderer.invoke('dialog:openMaskImage'),
  // V5.1. Apply LUT: the file picked, and a file's text read.
  openLut: () => ipcRenderer.invoke('dialog:openLut'),
  readLut: (filePath) => ipcRenderer.invoke('lut:read', filePath),
  lutCube: (text) => ipcRenderer.invoke('lut:cube', text),
  saveAsDialog: (title, isAudio, format, isProject) =>
    ipcRenderer.invoke('dialog:saveAs', { title, isAudio, format, isProject }),
  quickSaveTarget: (title, isAudio, format) =>
    ipcRenderer.invoke('path:quickSaveTarget', { title, isAudio, format }),
  supportedTypes: () => ipcRenderer.invoke('media:supportedTypes'),
  loadLocalMedia: () => ipcRenderer.invoke('dialog:openMedia'),
  // A dropped File carries no usable path of its own: Electron 32 removed the
  // File.path augmentation, and the type definitions still declare it, so
  // reading file.path silently yields undefined. webUtils is one of the six
  // modules a sandboxed preload may require, which is what keeps this on the
  // preload side of the bridge rather than needing the sandbox relaxed.
  pathForFile: (file) => webUtils.getPathForFile(file),
  describeMedia: (filePath) => ipcRenderer.invoke('media:describe', filePath),
  // Step 13, the project file. The renderer holds the document; the main
  // process owns the dialogs and every stat behind a fingerprint.
  projectSaveDialog: (suggested) => ipcRenderer.invoke('project:saveDialog', suggested),
  saveProject: (filePath, state, previous) =>
    ipcRenderer.invoke('project:save', { filePath, state, previous }),
  projectOpenDialog: () => ipcRenderer.invoke('project:openDialog'),
  openProject: (filePath) => ipcRenderer.invoke('project:open', filePath),
  // V3.8.5. A .lwc opened from outside: the next one waiting, or null, and a
  // call when one more has arrived.
  takeOutsideProject: () => ipcRenderer.invoke('project:takeOutside'),
  onOutsideProject: (callback) => {
    ipcRenderer.removeAllListeners('project:outside');
    ipcRenderer.on('project:outside', () => callback());
  },
  // V3.6.1. Auto-save and crash restore. A restore opens through openProject.
  autosave: (state, origin) => ipcRenderer.invoke('autosave:write', { state, origin }),
  crashedAutosaves: () => ipcRenderer.invoke('autosave:crashed'),
  forgetCrashes: () => ipcRenderer.invoke('autosave:forget'),
  // The close guard. The window is held shut until the renderer answers, and
  // allowClose is the answer.
  onClosing: (callback) => {
    ipcRenderer.removeAllListeners('app:closing');
    ipcRenderer.on('app:closing', () => callback());
  },
  allowClose: () => ipcRenderer.invoke('app:allowClose'),
  // V4.0. File, Close LWClipper: the window's own close, guard and all.
  closeApp: () => ipcRenderer.invoke('app:close'),
  // V4.1. Settings, About, and the Rendering modal's Open Folder.
  aboutInfo: () => ipcRenderer.invoke('app:about'),
  // V5.5. File > Save current frame as PNG.
  saveFrame: (bytes, name) => ipcRenderer.invoke('frame:save', { bytes, name }),
  // V5.5. Freeze frame: the frame's PNG kept in the cache, described like an opened image.
  keepFrame: (bytes, name) => ipcRenderer.invoke('frame:keep', { bytes, name }),
  // V5.5. File > Open recent.
  recentProjects: () => ipcRenderer.invoke('project:recent'),
  clearRecentProjects: () => ipcRenderer.invoke('project:clearRecent'),
  // V5.4. Settings > Update yt-dlp.
  updateYtdlp: () => ipcRenderer.invoke('tools:updateYtdlp'),
  openGithub: () => ipcRenderer.invoke('shell:openGithub'),
  showInFolder: (filePath) => ipcRenderer.invoke('shell:showInFolder', filePath),
  // Asked once at startup, because the events only fire on a change and the
  // window can be launched maximized by the system.
  windowMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  // Maximized or not. The window's own doing, so only main can say.
  onWindowState: (callback) => {
    ipcRenderer.removeAllListeners('window:state');
    ipcRenderer.on('window:state', (_event, payload) => callback(payload));
  },
  openCacheFolder: (reveal) => ipcRenderer.invoke('shell:openCacheFolder', reveal),
  openFile: (filePath) => ipcRenderer.invoke('shell:openFile', filePath),
  readClipboardText: () => ipcRenderer.invoke('clipboard:readText'),
  fileUrl: (filePath) => ipcRenderer.invoke('shell:fileUrl', filePath),
  // V3. Where the export finds a generated layer's picture: the path when it
  // is already written, and null when the window has to send it.
  genImage: (key, png) => ipcRenderer.invoke('gen:image', { key, png }),
  genFrames: (key, step) => ipcRenderer.invoke('gen:frames', { key, ...step }),
  genFrame: (key, index, png) => ipcRenderer.invoke('gen:frame', { key, index, png }),
  // V3.7.1. An editor window as tall as its content wants, by its name.
  fitPopout: (name, height) => ipcRenderer.invoke('popout:fit', { name, height }),
  // V3.8. An editor window dragged by hand: where the pointer is over the main
  // window on every step, and when it is let go. And a window being docked,
  // so it is remembered where it was before the drag.
  onPopoutDrag: (callback) => {
    ipcRenderer.removeAllListeners('popout:drag');
    ipcRenderer.on('popout:drag', (_event, payload) => callback(payload));
  },
  onPopoutDrop: (callback) => {
    ipcRenderer.removeAllListeners('popout:drop');
    ipcRenderer.on('popout:drop', (_event, payload) => callback(payload));
  },
  popoutDocked: (name) => ipcRenderer.invoke('popout:docked', { name }),
  onProgress: (callback) => {
    ipcRenderer.removeAllListeners('job:progress');
    ipcRenderer.on('job:progress', (_event, payload) => callback(payload));
  },
});
