'use strict';

// V5.7. The three editing modes, and which tool is first shown in which.
//
// The app had two: simple editing, the one-clip trimmer, and advanced editing,
// everything else. The user split the second in two on 2026-11-28: "Easy
// should stay easy as it is - Advanced should add the timelines and cuts,
// keyframes (crop/render), Expert should add all available".
//
//   easy      the one-clip trimmer, as simple editing always was
//   advanced  the timeline: tracks, cuts, fades, groups, and keyframes for the
//             crop and the Render Position
//   expert    every tool the app has
//
// FIRST_IN is the whole of the split. A tool is shown from the mode beside it
// upwards, so moving one between Advanced and Expert is changing its row and
// nothing else: the menus, the right click, the buttons on a clip and the
// drags all ask allows().
//
// A mode hides tools, never work. A project made in Expert plays and exports
// the same in Advanced, its VFX, masks, texts and transitions included; they
// can only not be made or edited there.
//
// Pure: no DOM, no fs.

const editingMode = (() => {
  const MODES = ['easy', 'advanced', 'expert'];

  const FIRST_IN = {
    // The timeline itself with its menu bar, Project Media, the Export window
    // and the Crop and Mask window's Video Frame and Render Position views
    // with their keyframes. Everything timelineDriving() stood for.
    timeline: 'advanced',

    // Add VFX, Edit VFX, Copy and Paste VFX, the VFX button on a clip.
    vfx: 'expert',
    // Add, Edit and Remove Mask, the Layer Mask view of Crop and Mask.
    masks: 'expert',
    // Text, shapes and bars: Add Media, Edit Media, the cogwheel on the clip.
    genMedia: 'expert',
    // The nine curves on a right click of a fade.
    fadeCurves: 'expert',
    // The Transitions window, from the same right click and from its icon.
    transitions: 'expert',
    // Ctrl and drag on a clip's edge.
    speed: 'expert',
    // Alt and drag: slip, slide and roll.
    slipSlideRoll: 'expert',
    // Join selected tracks, Un-join tracks.
    join: 'expert',
    // Freeze frame.
    freeze: 'expert',
    // Loop... on a video track.
    loopEditor: 'expert',
    // Lock and Solo on a row's head.
    lockSolo: 'expert',
    // Ease in and Ease out on a keyframe.
    ease: 'expert',
    // Add or remove marker.
    markers: 'expert',
    // The preview played faster or slower.
    playRate: 'expert',
    // Settings, Key Binds.
    keyBinds: 'expert',
  };

  /** `value` when it is a mode, `fallback` when it is anything else. */
  function normalize(value, fallback = 'expert') {
    return MODES.includes(value) ? value : fallback;
  }

  /**
   * Whether `mode` shows the tool `feature`. One nobody listed is shown by no
   * mode, so a misspelt name hides its tool everywhere and is found at once.
   */
  function allows(mode, feature) {
    const first = FIRST_IN[feature];
    if (!first) return false;
    return MODES.indexOf(normalize(mode)) >= MODES.indexOf(first);
  }

  /**
   * The mode a settings file from before V5.7 means by its "Use advanced
   * Editing" tick: ticked was every tool there is, so Expert, and nobody
   * finds a tool gone that they had; unticked was the trimmer.
   */
  function fromLegacy(advancedEditing) {
    return advancedEditing ? 'expert' : 'easy';
  }

  return { MODES, FIRST_IN, normalize, allows, fromLegacy };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = editingMode;
