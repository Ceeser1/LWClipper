'use strict';

// The crop popup's second tab, Render Position: where a layer sits in the frame.

// ---- V2.1, 21a. The second tab ----
//
// The popup edits two rectangles now: which part of the source to take, which
// is what it has always done, and where that result is placed and scaled inside
// the output frame. Both belong to one layer and are settled by one Accept, so
// they are two tabs of one popup rather than two popups.
//
// Simple editing never sees them. There is no project frame there, the output
// is the source, and a position inside it would mean nothing.

let cropTab = 'frame';

// V2.1, 21a-2. The rectangle the position tab is editing, in project pixels.
// Always concrete while the popup is open, even for a layer that has never been
// placed: it starts as the centre and fit the geometry would have worked out
// anyway, so there is something to drag. What Accept writes is null again when
// it is still that rectangle, which is the same rule the crop tab applies to
// the whole frame. A position that is the default is not a position, and
// writing it down would freeze it against a crop or a project frame that
// changes later.
let placeDraft = null;
let placeDrag = null;
// V5.6.3. Where a VFX that moves the picture (Simple Physics) has it at the
// playhead, once it has let go: `{ layer, at, placement }`, worked out by
// drawPlaceStage. Null while the keyframes place it.
let placeMoved = null;
// Whether the user has moved or scaled it. An untouched draft follows the crop
// on the other tab; a touched one is theirs and is left alone.
let placeTouched = false;
/**
 * What the placement actually is: how big, as a percentage of the fit, and
 * where its middle sits in project pixels.
 *
 * The rectangle is worked out from these two rather than being carried and
 * edited, and that is the fix for two things at once.
 *
 * Scaling used to take the draft's own centre, round the new corner, and write
 * that back, so every step lost up to half a pixel and the picture walked:
 * measured on 2026-09-23, a 404x720 placement taken from 100% down to 33% and
 * back to 100% came home three pixels right and two pixels down of where it
 * started. A centre that is never rounded cannot drift.
 *
 * And a placement made against one crop used to keep its old size when the crop
 * changed underneath it, so the Render Position tab showed a 404x720 box for a
 * 552x552 crop. A percentage of the fit follows the crop by construction, which
 * is what the user asked for: the tab should show the change without having to
 * be poked.
 */
let placeCentre = null;
let placeScalePct = 100;
/**
 * V5.1.5. The rectangle the scale and the centre were last taken from, with
 * the fit, the scale and the centre it was taken at.
 *
 * The scale is a whole percentage, so a rectangle rebuilt from it is not the
 * rectangle it was taken from: 437 wide on a fit of 1920 reads 23% and comes
 * back 442. For a placement the user set that is nothing. For the blend
 * between two keyframes it was a bug the user met on 2026-11-17: the Render
 * Position view rebuilt the blend a few pixels off, the window took that for
 * an edit, and a drag of the strip's playhead between two keyframes that
 * differ in size left a new keyframe at every step. So while the fit, the
 * scale and the centre are what they were when the rectangle came in,
 * rebuildPlaceDraft hands that rectangle back as it was.
 */
let placeHeld = null;

// V2.8 took the ceiling from 400% to 1000% and the floor from 10% to 1%, and
// put the bend between them in geometry beside the rest of the placement sums.
// The slider's own value is a position on that bend now rather than a
// percentage, which is the only reason the two are told apart here.
const PLACE_SCALE_MIN = layerGeometry.PLACE_SCALE_MIN;
const PLACE_SCALE_MAX = layerGeometry.PLACE_SCALE_MAX;

// V2.2. The anchors on the output frame, asked for on 2026-09-23: a ring in
// each corner a few pixels in from the edge, one in the middle, and a click on
// one drops the picture there at whatever size it already is.
//
// One list drives both where a ring is drawn and where the picture lands under
// it, because along each axis they are the same three positions: the near edge,
// the middle, the far edge. The ring is inset from the stage by the same shape
// of sum that insets the picture from the frame, so the ring really is standing
// where the picture will go rather than merely near it.
//
// V2.6 adds the four side centres, at the user's word: "Add more circles to the
// Render Position tab, on each side centered which place the video centered at
// each of the 4 sides." They cost nothing but their four lines, because the
// list was already the only thing that knew how many there were: anchorCentre
// has taken 0.5 on either axis since the middle ring was built, and the drawing,
// the hit test and the snap all read this list rather than counting.
const PLACE_ANCHORS = [
  { key: 'topLeft', ax: 0, ay: 0 },
  { key: 'top', ax: 0.5, ay: 0 },
  { key: 'topRight', ax: 1, ay: 0 },
  { key: 'left', ax: 0, ay: 0.5 },
  { key: 'centre', ax: 0.5, ay: 0.5 },
  { key: 'right', ax: 1, ay: 0.5 },
  { key: 'bottomLeft', ax: 0, ay: 1 },
  { key: 'bottom', ax: 0.5, ay: 1 },
  { key: 'bottomRight', ax: 1, ay: 1 },
];
// V2.6. Nine of them in the space five had, so they are smaller: "make the
// circles a bit smaller". It is the hit radius as well as the drawn one, which
// is why it is here and not only in the stylesheet.
const PLACE_RING_R = 9;
const PLACE_RING_INSET = 10;
// V3.4. The user: "The clickable fixed-position-circles at Render Position
// should shrink accordingly when the user zooms out". Below 100% the rings and
// their inset scale with the frame, down to this radius; zooming in leaves
// them as they are. The hit radius is the drawn one, as it always was.
const PLACE_RING_MIN_R = 4;

/** How big a ring is at the stage's zoom, as a share of its full size. */
function placeRingScale() {
  const v = stageViews.get(placeStage);
  const zoom = v ? v.zoom : 1;
  return Math.max(PLACE_RING_MIN_R / PLACE_RING_R, Math.min(1, zoom));
}
// How far the pointer may wander between going down and coming up and still
// have been a click. Past it the press was the start of a drag, and the user
// was plain about which of the two wins: "dragging the image disables
// repositioning".
const PLACE_RING_SLOP = 3;
// V5.5.2. How near, in screen pixels, a side or the size of the picture has to
// come to a border of the frame to land on it. The user: "let it snap about 3-5
// pixels. If the user keeps dragging, keep extending."
const PLACE_SNAP = 4;

/** PLACE_SNAP in project pixels, at the stage's zoom. */
function placeSnapReach() {
  return PLACE_SNAP / stageFrameRect(placeStage).s;
}
// The ring the pointer went down on, while it is still allowed to become a
// click. Cleared the moment the pointer leaves that ring or drags the picture.
let placeRingPress = null;
// V2.8 item 8. Which ring the picture is currently stuck to, by name, or null
// for one that was put somewhere by hand. It is the layer's own `anchor` while
// the popup is open: read from it when the popup opens and written back by
// Accept, so a picture put on a corner is still on that corner the next time.
//
// What it does while it is set: the centre is worked out from the anchor and
// the size every time the picture is rebuilt, rather than being held. So the
// scale slider grows the picture about that corner instead of about its middle,
// which is the whole of what was asked for.
let placeAnchor = null;
const placeRingEls = new Map();
// V3.4. How far the picture is turned, degrees clockwise, the layer's own or
// the keyframe's, and written back by Accept beside the placement. The user:
// "A video should have the rotation-circles at its corners like texts do".
let placeRotation = 0;

/** The room the picture takes on the frame at this size, turned as it is. */
function placeTurnedSize(size) {
  return layerGeometry.turnedSize(size.width, size.height, placeRotation);
}

const sameRect = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y
  && a.width === b.width && a.height === b.height;

/**
 * Where this layer lands with no position set.
 *
 * Against the crop being edited rather than the crop on the layer: the two tabs
 * are one popup settled by one Accept, so switching here after changing the
 * crop has to place what that crop is going to produce.
 */
function placeFitRect(layer) {
  const source = layerSource(layer);
  if (!source) return null;
  const placement = layerGeometry.placeLayer({
    source,
    crop: cropDraft,
    project: projectFrame(),
    // V5.1.5. An image added since stands at its own size, so that is its 100%.
    ownSize: !!layer.ownSize,
  });
  return placement ? { ...placement.dest } : null;
}

// V3.6.2. The views in the cycling menu's order: after Video Frame comes Layer
// Mask, then Render Position, then Video Frame again.
const CROP_TABS = ['frame', 'mask', 'place'];

/**
 * V5.7. The views the window has in the mode the app is in: the crop alone in
 * simple editing, and no Layer Mask where masks are not shown
 * (src/editingMode.js).
 */
function cropViews() {
  if (!timelineDriving()) return ['frame'];
  return modeAllows('masks') ? CROP_TABS : CROP_TABS.filter((tab) => tab !== 'mask');
}

/** The menu with `cropTab` in the middle and its neighbours either side. */
function placeCropCycle() {
  const views = cropViews();
  const i = views.indexOf(cropTab);
  const prev = views[(i + views.length - 1) % views.length];
  for (const b of cropTabs.querySelectorAll('.crop-cycle__item')) {
    const tab = b.dataset.tab;
    b.hidden = !views.includes(tab);
    b.style.order = tab === cropTab ? '2' : tab === prev ? '1' : '3';
    b.classList.toggle('crop-cycle__item--current', tab === cropTab);
  }
}

function stepCropTab(by) {
  const views = cropViews();
  const i = views.indexOf(cropTab);
  showCropTab(views[(i + by + views.length) % views.length]);
}

/**
 * V3.6.3. The parts of the window that belong to view `tab` shown and the
 * other views' parts hidden, and nothing else: split out of showCropTab so
 * measureCropStage can put each view up in turn.
 */
function showCropViewParts(tab) {
  const place = tab === 'place';
  const mask = tab === 'mask';
  const frame = tab === 'frame';
  cropFramePanel.hidden = !frame;
  placePanel.hidden = !place;
  maskPanel.hidden = !mask;
  // The crop tab's own controls go with it. The zoom is a view into the source
  // and the presets are crop ratios: neither has anything to say about where
  // the result lands.
  // V3.7.1. The hints are lines in Info, shown and hidden by the view as
  // they were in place.
  cropHint.hidden = !frame;
  cropPanHint.hidden = !frame;
  cropMode.hidden = !frame || !cropMode.textContent;
  cropSize.hidden = !frame;
  cropZoomRow.hidden = !frame;
  cropPresets.hidden = !frame;
  placeHint.hidden = !place;
  placeZoomHint.hidden = !place;
  placeSize.hidden = !place;
  placeScaleRow.hidden = !place;
  maskHint.hidden = !mask;
  maskZoomHint.hidden = !mask;
  // V3.6.4. The keyframe strip is under whichever stage is up, and Video
  // Frame's already has its lower arrow's room under it.
  cropKeys.dataset.view = tab;
}

// V3.6.3. The one size every view's stage is, as measureCropStage last found
// it. Held, since Render Position sizes its stage on every draw, a drag's
// every move included, and measuring puts all three views up in turn.
let cropStageWH = null;

/**
 * V3.6.3. The user: "Make every layers preview in the Crop and Mask settings
 * the same size at 16:9 ratio in the window." One 16:9 size for the stages of
 * Video Frame, Render Position and Layer Mask, so stepping round the menu
 * never resizes the picture: as wide as Video Frame allows beside its side
 * arrows. In the main window as tall as its share; out in a window of its
 * own, since V3.7.2, as tall as that width makes it, the window fitted to
 * the view with the most around its stage. Each view is put up in turn to be
 * measured, all inside this call, so none of them is ever painted that way.
 *
 * A star mask's two extra fields are always counted, so picking a star does
 * not change the window's fit.
 */
function measureCropStage() {
  const panel = cropStage.closest('.modal__panel');
  if (!panel) return cropStageWH || { w: 160, h: 90 };
  // The keyframe strip is under every view's stage, so it is in each measure.
  cropKeys.hidden = !cropKeysLayer();
  cropKeysHint.hidden = cropKeys.hidden;
  const host = hostWindowOf(panel);
  const style = host.getComputedStyle(panel);
  const padLeft = parseFloat(style.paddingLeft) || 0;
  // V3.7.2. By the window's width when it is out, scrollbar or not.
  const across = popupWidth(panel);
  const content = across - padLeft - (parseFloat(style.paddingRight) || 0);
  // The side arrows may hang into the panel's own padding, which is what lets
  // the frame keep its full share: at that share the frame leaves only about
  // 20px beside it, and an arrow plus its gap wants a little more than that.
  // The cap is only here so a freakishly narrow window cannot push one out
  // past the edge and raise a scrollbar; in practice it never binds.
  const spare = Math.max(0, CROP_ARROW_SHORT + CROP_ARROW_GAP - padLeft + 2);
  let w = Math.min(Math.round(across * CROP_FRAME_SHARE), Math.round(content - 2 * spare));
  let h = Math.round(w * 9 / 16);
  let maxH;
  if (!popupFree(panel)) {
    // Not popped out: the share of the window it always was, the same for
    // every view. V3.8: docked counts as out, the cell scrolling.
    maxH = Math.round(window.innerHeight * CROP_HEIGHT_SHARE);
  } else {
    // Out in its own window: the most crowded view's controls, popupStageRoom's
    // sum for each view, for the height the window is fitted to.
    const views = cropViews();
    // V3.7.1. A star's Points and Inner Radius are the most fields a kind
    // has, a third row under Color or Gradient, Invert and Soft Edge, so
    // they are what is counted whatever the kind.
    const kindFields = [maskRingField, maskPointsField, maskInnerField, maskRadiusField];
    const kindHidden = kindFields.map((f) => f.hidden);
    let other = 0;
    for (const tab of views) {
      showCropViewParts(tab);
      if (tab === 'mask') {
        maskRingField.hidden = true;
        maskPointsField.hidden = false;
        maskInnerField.hidden = false;
        maskRadiusField.hidden = true;
      }
      const stage = tab === 'place' ? placeStage : tab === 'mask' ? maskStage : cropStage;
      other = Math.max(other, panel.scrollHeight - stage.offsetHeight);
      if (tab === 'mask') kindFields.forEach((f, i) => { f.hidden = kindHidden[i]; });
    }
    showCropViewParts(cropTab);
    // V3.7.1. What the window is fitted to: the most crowded view with the
    // stage at its width. V3.7.2: and only that, the stage no longer cut
    // down to the window's height; a window too short for it scrolls.
    notePopoutWant(panel, other + h);
    maxH = Infinity;
  }
  if (h > maxH) {
    h = maxH;
    w = Math.round(h * 16 / 9);
  }
  cropStageWH = { w: Math.max(160, w), h: Math.max(90, h) };
  return cropStageWH;
}

function showCropTab(which) {
  // Simple editing has only the crop, and no menu to choose another with.
  cropTab = cropViews().includes(which) ? which : 'frame';
  const place = cropTab === 'place';
  const mask = cropTab === 'mask';
  const frame = cropTab === 'frame';
  placeCropCycle();
  showCropViewParts(cropTab);
  // V3.6.3. One size for every view's stage, and the strip as wide.
  if (!cropModal.hidden) {
    measureCropStage();
    drawCropKeys();
  }
  // V3.6.2. The user: "Reset Crop", "Reset Position", "Remove Mask". Three
  // calls, so check-locales sees each literal.
  if (mask) cropRemoveBtn.textContent = t('Remove Mask');
  else if (place) cropRemoveBtn.textContent = t('Reset Position');
  else cropRemoveBtn.textContent = t('Reset Crop');
  if (mask) {
    showMaskTab();
    return;
  }
  cropRemoveBtn.disabled = false;
  if (frame) {
    // The crop stage is inside a panel that was hidden while the other tab was
    // up, so nothing has been able to measure it: a window resized during the
    // Render Position tab left it at the size it had before. Re-fitting on the
    // way back is what takes that up, and it is also the one moment the stage
    // is certainly visible again.
    const back = sourceSize();
    if (back && !cropModal.hidden) {
      sizeCropStage(back);
      paintCropFrame();
      placeCropDraft();
      captureCropAnchor(back);
      updateCropArrows();
    }
    return;
  }
  // The crop may have changed on the other tab, and the placement is a size
  // relative to it, so it is worked out again rather than carried. Without this
  // the tab shows the shape the crop used to be until something else is edited.
  rebuildPlaceDraft();
  showPlaceScale();
  drawPlaceStage();
}

/**
 * Work the draft out again from the scale and the centre.
 *
 * Called whenever the crop may have moved under it, which is what makes the
 * Render Position tab follow the Video Frame tab instead of showing the shape
 * the crop used to be.
 */
/**
 * Put the held ring's centre back under the picture at the size it is about to
 * be, V2.8 item 8.
 *
 * **Only when the size is actually changing**, which is the scale slider and an
 * accepted crop, and is why this is a condition rather than a line in the
 * rebuild. A picture that is not changing size has nothing to re-stick, and
 * re-sticking it anyway would mean opening the Render Position tab could move
 * the composition by itself, which is a thing no tab should do.
 *
 * That also settles what happens when the project frame changes under an
 * anchored layer: nothing. Item 7 says a frame change keeps every layer's
 * relative size and position rather than re-fitting anything, and a layer that
 * jumped to a corner because it had once been put there would be exactly the
 * re-fitting that item forbids. The ring stays lit and takes hold again the
 * next time the picture is scaled.
 */
function holdPlaceAnchor(fit, turned = false) {
  const held = placeAnchor && PLACE_ANCHORS.find((a) => a.key === placeAnchor);
  if (!held || !fit || !placeDraft) return;
  const size = placeDraftSize(fit);
  // V3.4. A turn changes the room the picture takes as much as a scale does,
  // so it re-sticks it too.
  if (!turned && size.width === placeDraft.width && size.height === placeDraft.height) return;
  const frame = projectFrame();
  // V3.4. By the box round the turned picture, the user's choice, so a picture
  // at 45 degrees touches the corner rather than hanging over it.
  const room = placeTurnedSize(size);
  placeCentre = {
    cx: layerGeometry.anchorCentre(held.ax, frame.width, room.width),
    cy: layerGeometry.anchorCentre(held.ay, frame.height, room.height),
  };
}

function rebuildPlaceDraft() {
  const fit = placeFitRect(cropTargetLayer());
  if (!fit) {
    placeDraft = null;
    return;
  }
  if (!placeTouched || !placeCentre) {
    // Untouched follows the crop whole, which is what it always did.
    placeDraft = fit;
    placeCentre = { cx: fit.x + fit.width / 2, cy: fit.y + fit.height / 2 };
    placeScalePct = 100;
    return;
  }
  // V5.1.5. Nothing has asked for another size or place: as it came in.
  if (placeHeld && sameRect(fit, placeHeld.fit) && placeScalePct === placeHeld.pct
    && placeCentre.cx === placeHeld.cx && placeCentre.cy === placeHeld.cy) {
    placeDraft = { ...placeHeld.rect };
    return;
  }
  holdPlaceAnchor(fit);
  const { width, height } = placeDraftSize(fit);
  placeDraft = {
    x: Math.round(placeCentre.cx - width / 2),
    y: Math.round(placeCentre.cy - height / 2),
    width,
    height,
  };
}

/**
 * The size the draft comes out at, for the scale it is set to.
 *
 * Its own function because the snap has to know it before the draft is built:
 * putting a right edge on the frame's right edge means knowing how wide the
 * picture is about to be, and working that out a second way would put the edge
 * a pixel out whenever the two roundings disagreed.
 */
function placeDraftSize(fit) {
  return {
    width: Math.max(2, Math.round(fit.width * placeScalePct / 100)),
    height: Math.max(2, Math.round(fit.height * placeScalePct / 100)),
  };
}

/**
 * The rings, in the stage's own pixels, as centres. V3.3: on the frame where
 * the stage's view has it, zoomed and panned, rather than on the stage.
 */
function placeRings() {
  if (!(placeStage.clientWidth > 0) || !(placeStage.clientHeight > 0)) return [];
  const r = stageFrameRect(placeStage);
  // What the ring occupies end to end, so that anchorCentre insets it by the
  // gap plus its own radius at 0 and at 1, and leaves it in the middle at half.
  const k = placeRingScale();
  const span = 2 * (PLACE_RING_INSET + PLACE_RING_R) * k;
  return PLACE_ANCHORS.map((a) => ({
    ...a,
    cx: r.left + layerGeometry.anchorCentre(a.ax, r.width, span),
    cy: r.top + layerGeometry.anchorCentre(a.ay, r.height, span),
  }));
}

/** Put the rings where they belong, making them the first time round. */
function layoutPlaceRings() {
  const on = cropTab === 'place' && !!placeDraft;
  for (const ring of placeRings()) {
    let node = placeRingEls.get(ring.key);
    if (!node) {
      node = document.createElement('div');
      node.className = 'place-ring';
      // After the box, so a ring in a corner the picture reaches is drawn over
      // its outline rather than under it.
      placeStage.appendChild(node);
      placeRingEls.set(ring.key, node);
    }
    node.hidden = !on;
    // V2.8 item 8: "Keep the selected circle highlighted green until it gets
    // dragged or another circle gets clicked." The same green hovering one
    // shows, held rather than following the pointer.
    node.classList.toggle('place-ring--held', on && ring.key === placeAnchor);
    node.style.left = ring.cx + 'px';
    node.style.top = ring.cy + 'px';
    // V3.4. Sized with the zoom, the margin keeping its centre on the spot.
    const d = 2 * PLACE_RING_R * placeRingScale();
    node.style.width = d + 'px';
    node.style.height = d + 'px';
    node.style.margin = (-d / 2) + 'px 0 0 ' + (-d / 2) + 'px';
    node.style.borderWidth = Math.max(1, Math.round(2 * placeRingScale())) + 'px';
  }
}

/** Which ring a point on the stage is inside, if any. */
function ringAt(p) {
  for (const ring of placeRings()) {
    if (Math.hypot(p.x - ring.cx, p.y - ring.cy) <= PLACE_RING_R * placeRingScale()) return ring;
  }
  return null;
}

/** Drop the picture on one of the five anchors, at the size it already is. */
function snapPlaceTo(key) {
  const anchor = PLACE_ANCHORS.find((a) => a.key === key);
  const fit = placeFitRect(cropTargetLayer());
  if (!anchor || !fit || !placeDraft || placeMoved) return;
  if (!placeCentre) adoptPlaceRect(placeDraft, fit);
  // V2.8 item 8. The picture sticks here from now on, until it is dragged off
  // or another ring is clicked.
  placeAnchor = key;
  const frame = projectFrame();
  // V3.4. The box round the picture as it is turned.
  const size = placeTurnedSize(placeDraftSize(fit));
  // The centre rather than the corner, because the centre is what a placement
  // is carried as. rebuildPlaceDraft turns it back into the rectangle, so a
  // snapped picture and a dragged one are the same kind of thing afterwards and
  // the scale slider keeps working from where the snap left it.
  placeCentre = {
    cx: layerGeometry.anchorCentre(anchor.ax, frame.width, size.width),
    cy: layerGeometry.anchorCentre(anchor.ay, frame.height, size.height),
  };
  placeTouched = true;
  rebuildPlaceDraft();
  drawPlaceStage();
}

/** Take the scale and the centre from a rectangle that arrived from elsewhere. */
function adoptPlaceRect(rect, fit) {
  if (!rect) {
    placeCentre = null;
    placeScalePct = 100;
    placeHeld = null;
    return;
  }
  placeCentre = { cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 };
  // V5.5.2. Not rounded: a corner leaves the picture between two whole
  // percentages, and moving it afterwards must not change its size.
  placeScalePct = (fit && fit.width)
    ? clamp(layerGeometry.placeScaleOf(rect.width, rect.height, fit), PLACE_SCALE_MIN, PLACE_SCALE_MAX)
    : 100;
  placeHeld = fit
    ? { rect: { ...rect }, fit: { ...fit }, pct: placeScalePct, cx: placeCentre.cx, cy: placeCentre.cy }
    : null;
}

/** The draft's size as a percentage of the fit, which is what 100% means. */
function showPlaceScale() {
  const percent = clamp(Math.round(placeScalePct), PLACE_SCALE_MIN, PLACE_SCALE_MAX);
  placeScaleSlider.value = String(layerGeometry.sliderFromScale(percent));
  placeScaleValue.textContent = percent + '%';
}

function setPlaceScale(percent) {
  const fit = placeFitRect(cropTargetLayer());
  if (!fit || !placeDraft || placeMoved) return;
  // Around its own centre, so scaling changes how big the picture is and not
  // where it is. Growing from the top left corner would walk it across the
  // frame and make the slider unusable for anything but a full-frame layer.
  //
  // The centre is held rather than taken from the rectangle each time. Taking
  // it from the rectangle means reading back a number that was rounded on the
  // way in, so a slider dragged down and back does not come home.
  if (!placeCentre) adoptPlaceRect(placeDraft, fit);
  placeScalePct = clamp(Math.round(percent), PLACE_SCALE_MIN, PLACE_SCALE_MAX);
  placeTouched = true;
  rebuildPlaceDraft();
  showPlaceScale();
  drawPlaceStage();
}

placeScaleSlider.addEventListener('input',
  () => setPlaceScale(layerGeometry.scaleFromSlider(Number(placeScaleSlider.value))));

/**
 * The stage's picture, in client pixels: where it starts and how big it is.
 *
 * Inside the border rather than around it. The stage has a one pixel border and
 * the whole sheet is border-box, so getBoundingClientRect is two pixels wider
 * than the canvas in it and starts one pixel sooner. The rings are laid out
 * against clientWidth, so a hit test taken off the bounding rectangle is a
 * pixel out from the ring it is testing, and a drag taken off it stretches the
 * picture's travel by those two pixels over the width of the stage.
 */
function placeStageBox() {
  const rect = placeStage.getBoundingClientRect();
  return {
    left: rect.left + placeStage.clientLeft,
    top: rect.top + placeStage.clientTop,
    width: placeStage.clientWidth,
    height: placeStage.clientHeight,
  };
}

/** Where a point on the stage is, in the stage's own pixels. */
function placeStagePointAt(evt) {
  const box = placeStageBox();
  return { x: evt.clientX - box.left, y: evt.clientY - box.top };
}

/** Where a point on the stage is in project pixels, through the stage's view. */
function placePointAt(evt) {
  return stageProjectPoint(placeStage, evt);
}

const onPicture = (p) => {
  // V5.6.3. A picture Simple Physics is moving is not grabbed, so a press
  // anywhere on the stage pans.
  if (!placeDraft || placeMoved) return false;
  const d = placeDraft;
  // V3.4. Turned back about the picture's middle first, so a press is on the
  // picture where the turned picture is, corners included.
  const cx = d.x + d.width / 2;
  const cy = d.y + d.height / 2;
  const a = -placeRotation * Math.PI / 180;
  const x = cx + (p.x - cx) * Math.cos(a) - (p.y - cy) * Math.sin(a);
  const y = cy + (p.x - cx) * Math.sin(a) + (p.y - cy) * Math.cos(a);
  return x >= d.x && y >= d.y && x <= d.x + d.width && y <= d.y + d.height;
};

// Anywhere on the picture, because the box is moved whole and there is nothing
// on it to grab. Outside it nothing happens, so a click on the grey beside a
// small picture does not teleport it to the pointer.
placeStage.addEventListener('pointerdown', (evt) => {
  // The middle button pans, from anywhere, V3.3.
  if (evt.button !== 0 || cropTab !== 'place' || !placeDraft || placeMoved) return;
  // A ring and the picture under it are both live. Pressing a ring over the
  // picture arms the snap and starts the drag, and whichever of the two the
  // pointer then does decides which one happens: hold still and it is a click,
  // move and it is a drag with the snap called off.
  const ring = ringAt(placeStagePointAt(evt));
  if (ring) {
    placeRingPress = { key: ring.key, id: evt.pointerId, x: evt.clientX, y: evt.clientY };
    placeStage.setPointerCapture(evt.pointerId);
    evt.preventDefault();
  }
  const p = placePointAt(evt);
  if (!onPicture(p)) return;
  placeDrag = { dx: p.x - placeDraft.x, dy: p.y - placeDraft.y };
  placeStage.setPointerCapture(evt.pointerId);
  evt.preventDefault();
});

/** Whether the press that armed a snap is still allowed to become one. */
function ringPressHolds(evt) {
  if (!placeRingPress || placeRingPress.id !== evt.pointerId) return false;
  if (Math.hypot(evt.clientX - placeRingPress.x, evt.clientY - placeRingPress.y)
    > PLACE_RING_SLOP) return false;
  const under = ringAt(placeStagePointAt(evt));
  return !!under && under.key === placeRingPress.key;
}

placeStage.addEventListener('pointermove', (evt) => {
  if (cropTab !== 'place' || placeStage.dataset.panning === 'true') return;
  if (placeRingPress && !ringPressHolds(evt)) placeRingPress = null;
  const p = placePointAt(evt);
  if (!placeDrag) {
    // Empty space pans, so it says so with the stylesheet's grab.
    placeStage.style.cursor = onPicture(p) ? 'move' : '';
    return;
  }
  // V3.3. As far as wholly off the frame and 1% past it, the same reach a
  // shape or a text box has: "it should be able to let it spawn outside".
  const frame = projectFrame();
  // V3.4. Held by the box round the turned picture, so it can still leave
  // the frame wholly whichever way it is turned.
  const room = placeTurnedSize(placeDraft);
  const ox = (room.width - placeDraft.width) / 2;
  const oy = (room.height - placeDraft.height) / 2;
  // V5.5.2. And its sides land on the frame's borders when they come near.
  const reach = placeSnapReach();
  const x = layerGeometry.placeSnapSide(layerGeometry.holdOffFrame(p.x - placeDrag.dx - ox, room.width, frame.width),
    room.width, frame.width, reach) + ox;
  const y = layerGeometry.placeSnapSide(layerGeometry.holdOffFrame(p.y - placeDrag.dy - oy, room.height, frame.height),
    room.height, frame.height, reach) + oy;
  placeDraft = { ...placeDraft, x: Math.round(x), y: Math.round(y) };
  // The drag is what decides where the middle is from here on, so it is written
  // unrounded: the rectangle above is what is drawn, this is what it is drawn
  // from, and rounding both would be rounding twice.
  placeCentre = {
    cx: x + placeDraft.width / 2,
    cy: y + placeDraft.height / 2,
  };
  placeTouched = true;
  // V2.8 item 8. Dragging the picture is how it comes off the ring it was stuck
  // to, which is the same rule the click and the drag already settle between
  // them: "dragging the image disables repositioning".
  placeAnchor = null;
  drawPlaceStage();
});

function endPlaceDrag(evt, released) {
  // Read before the drag is let go, because a snap is only a snap if the press
  // that armed it came up on the same ring without the picture having moved.
  const snap = released && ringPressHolds(evt) ? placeRingPress.key : null;
  placeRingPress = null;
  placeDrag = null;
  if (placeStage.hasPointerCapture(evt.pointerId)) {
    placeStage.releasePointerCapture(evt.pointerId);
  }
  if (snap) snapPlaceTo(snap);
}
placeStage.addEventListener('pointerup', (evt) => endPlaceDrag(evt, true));

// ---- V3.4. Turning the picture ----
//
// V5.5.2: the dot above the box, no longer the corner circles, turns it about
// its middle by as far as the pointer goes round that middle, in whole degrees,
// landing on a quarter turn within two of one: the text box's rule, through the
// same textTurnDrag. The angle shows by the middle while it is dragged.

function setPlaceRotation(deg) {
  if (placeRotation === deg) return;
  placeRotation = deg;
  placeTouched = true;
  if (!placeCentre) adoptPlaceRect(placeDraft, placeFitRect(cropTargetLayer()));
  // A picture stuck to a ring stays on it, by the box round it as it turns.
  holdPlaceAnchor(placeFitRect(cropTargetLayer()), true);
  rebuildPlaceDraft();
  drawPlaceStage();
}

for (const rotor of placeBox.querySelectorAll('.place-rotor')) {
  rotor.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0 || !placeDraft || cropTab !== 'place' || placeMoved) return;
    // Or the stage underneath would take it as a move or a pan as well.
    evt.stopPropagation();
    const d = placeDraft;
    const r = stageFrameRect(placeStage);
    const box = placeStageBox();
    const cx = box.left + r.left + (d.x + d.width / 2) * r.s;
    const cy = box.top + r.top + (d.y + d.height / 2) * r.s;
    const start = placeRotation;
    const from = [evt.clientX - cx, evt.clientY - cy];
    placeAngle.style.left = (cx - box.left) + 'px';
    placeAngle.style.top = (cy - box.top) + 'px';
    placeAngle.textContent = start + '°';
    placeAngle.hidden = false;
    beginDrag(rotor, evt, (ev) => {
      const deg = layerGeometry.textTurnDrag(start, from, [ev.clientX - cx, ev.clientY - cy]);
      placeAngle.textContent = deg + '°';
      setPlaceRotation(deg);
    }, () => {
      placeAngle.hidden = true;
    });
  });
}

// ---- V5.5.2. Sizing the picture by a corner ----
//
// The user: "Using the corners to adjust the size must always maintain the
// aspect ratio from Video Frame and adjust the Scale slider accordingly." So a
// corner sets the scale and nothing else about the shape: the size still comes
// from placeDraftSize, the fit of the crop times the scale.
//
// And: "It should always scale mirrored across its center point (a fixed point
// selected out of the 9 or not), pressing shift should break the center point
// and scale alongside the dragged axis." So the middle stays where it is, and
// with Shift held the corner opposite does instead.
//
// A picture stuck to a ring grows away from it: "keep its left border on the
// left render-frame border sticked and only grow up/down and right", "never
// overlapping any border it got sticked to", "the stick-to-center has no
// borders". The ring stays selected and holdPlaceAnchor keeps the picture on it.
// Shift breaks a center point only, so it does nothing on a ring at a border.

/** A picture that has just landed on a size, put exactly on the borders it is at. */
function snapPlaceCentre(fit, reach) {
  const frame = projectFrame();
  const room = placeTurnedSize(placeDraftSize(fit));
  const left = layerGeometry.placeSnapSide(placeCentre.cx - room.width / 2, room.width, frame.width, reach);
  const top = layerGeometry.placeSnapSide(placeCentre.cy - room.height / 2, room.height, frame.height, reach);
  placeCentre = { cx: left + room.width / 2, cy: top + room.height / 2 };
}

for (const corner of placeBox.querySelectorAll('.place-corner')) {
  const name = corner.dataset.corner;
  corner.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0 || !placeDraft || cropTab !== 'place' || placeMoved) return;
    const fit = placeFitRect(cropTargetLayer());
    if (!fit) return;
    // Or the stage underneath would take it as a move or a pan as well.
    evt.stopPropagation();
    const start = { ...placeDraft };
    const startPct = layerGeometry.placeScaleOf(start.width, start.height, fit);
    const turn = placeRotation;
    // The middle as it is carried, unrounded, so sizing it again and again
    // cannot walk the picture across the frame.
    if (!placeCentre) adoptPlaceRect(placeDraft, fit);
    const middle = { ...placeCentre };
    const stuck = PLACE_ANCHORS.find((a) => a.key === placeAnchor) || null;
    // Where on the circle it was caught, so the picture does not jump to the
    // pointer on the first move.
    const p0 = placePointAt(evt);
    const at = layerGeometry.placeCornerPoint(start, name, turn);
    const grab = { x: at.x - p0.x, y: at.y - p0.y };
    beginDrag(corner, evt, (ev) => {
      const p = placePointAt(ev);
      const to = { x: p.x + grab.x, y: p.y + grab.y };
      const broken = ev.shiftKey && (!stuck || stuck.key === 'centre');
      const ring = broken ? null : stuck;
      const share = ring
        ? layerGeometry.placeAnchorShare(start, name, turn, to, ring.ax, ring.ay)
        : layerGeometry.placeCornerShare(start, name, turn, to, !broken);
      const wanted = clamp(startPct * share, PLACE_SCALE_MIN, PLACE_SCALE_MAX);
      const reach = placeSnapReach();
      const held = layerGeometry.placeHeldPoint(start, name, turn, ring, broken);
      const landed = layerGeometry.placeSnapScale(start, turn, held, fit, wanted, projectFrame(), reach);
      placeScalePct = landed === null ? wanted : clamp(landed, PLACE_SCALE_MIN, PLACE_SCALE_MAX);
      placeAnchor = ring ? ring.key : null;
      if (ring) holdPlaceAnchor(fit, true);
      else {
        placeCentre = broken
          ? layerGeometry.placeCornerCentre(start, name, turn, placeDraftSize(fit))
          : { ...middle };
        if (landed !== null) snapPlaceCentre(fit, reach);
      }
      placeTouched = true;
      rebuildPlaceDraft();
      showPlaceScale();
      drawPlaceStage();
    });
  });
}

// V5.5.2. Room over the fitted frame for the turning dot, which stands 22
// pixels above the picture's top side and would be cut off by the stage's edge
// on a picture that fills the frame.
const PLACE_FIT_PAD = 32;

// V3.3. The wheel zooms and empty space pans, so a picture put off the frame
// can be seen and grabbed there. Empty is neither the picture nor a ring, nor
// one of the box's handles hanging over its edge.
bindStageView(placeStage, {
  open: () => !cropModal.hidden && cropTab === 'place' && !!placeDraft,
  empty: (evt) => !evt.target.closest('.place-box')
    && !onPicture(placePointAt(evt)) && !ringAt(placeStagePointAt(evt)),
  redraw: () => drawPlaceStage(),
  pad: PLACE_FIT_PAD,
});
// A cancelled pointer is the window taking the gesture away, not a click.
placeStage.addEventListener('pointercancel', (evt) => endPlaceDrag(evt, false));

/**
 * The output frame's stage.
 *
 * V3.6.3. The same 16:9 size as the other two views, measureCropStage's,
 * where it used to be the project's own aspect. A portrait project still
 * looks portrait: the frame is fitted inside the stage by stageFrameRect, as
 * Shape Settings and Edit Text have always fitted it.
 */
function sizePlaceStage() {
  const { w, h } = cropStageWH || measureCropStage();
  placeStage.style.width = w + 'px';
  placeStage.style.height = h + 'px';
  return { w, h };
}

/**
 * V5.6.3. The user: the Render Position "doesnt show changed size, rotation,
 * position applied by VFX", "if its position changes over keyframe it should
 * be considered (like when i applied gravity)". So past the moment Simple
 * Physics lets go, the picture is drawn where it has fallen to at the
 * playhead, and its box with it. A VFX that changes the pixels inside the
 * picture (Rotate, Zoom, a colour) is not a placement and is left to the
 * picture as before.
 *
 * Past that moment the picture's own keyframes place nothing (gravity.js
 * keysOf keeps only the place, size and crop it had when it let go), so the
 * box is not moved or sized there: placing it is done before that moment.
 * The clip as the window's draft has it, so a keyframe being edited before
 * the fall moves the fall at once.
 */
function placeMovedNow() {
  const target = cropTargetLayer();
  if (!target || !timelineModel.gravityOf(target)) return null;
  const layer = cropDraftLayer();
  const spec = layer && timelineModel.gravityOf(layer);
  if (!spec) return null;
  const local = compositeAt - layer.start;
  if (!(local > spec.throws[0].t + 1e-6)) return null;
  const source = layerSource(layer);
  const keys = source && shownKeysFor(layer, source, projectFrame());
  const placement = keys && layerGeometry.shownPlacementAt(keys, local);
  return placement ? { layer, at: compositeAt, placement, from: spec.throws[0].t } : null;
}

function drawPlaceStage() {
  placeMoved = cropTab === 'place' ? placeMovedNow() : null;
  placeStage.classList.toggle('place-stage--moved', !!placeMoved);
  placeScaleSlider.disabled = !!placeMoved;
  placeNote.hidden = !!placeMoved;
  placeMovedNote.hidden = !placeMoved;
  sizePlaceStage();
  const w = placeStage.clientWidth;
  const h = placeStage.clientHeight;
  const dpr = hostWindowOf(placeStage).devicePixelRatio || 1;
  placeCanvas.width = Math.max(1, Math.round(w * dpr));
  placeCanvas.height = Math.max(1, Math.round(h * dpr));
  const ctx = placeCanvas.getContext('2d');
  // V3.3. The stage's view as the canvas's transform, and the canvas handed to
  // the painters as one the frame's own size: drawImageArgs maps the project
  // frame onto whatever size it is told the canvas is, so this way the frame
  // lands where the view puts it and a picture hanging off it is drawn where
  // it hangs, to be dimmed below.
  const r = stageFrameRect(placeStage);
  const frame = projectFrame();
  const virtual = { width: frame.width, height: frame.height };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, placeCanvas.width, placeCanvas.height);
  ctx.setTransform(r.s * dpr, 0, 0, r.s * dpr, r.left * dpr, r.top * dpr);
  const target = cropTargetLayer();
  // Everything except the layer being placed, which is drawn afterwards from
  // the two drafts. It is drawn whether or not the playhead covers it: a layer
  // the playhead has left is not in the composite, and placing a picture that
  // is not on screen is placing it blind. Its decoder was parked on that
  // layer's own first frame when the popup opened.
  paintLayers(ctx, virtual, compositeAt, null, target ? target.id : null);
  // V3.6.2. With the Layer Mask view's draft on it, which is the layer's own
  // mask here: the crop and the placement are handed in as drafts already.
  // V3.6.4. And none once Remove Mask has been pressed there.
  const masked = maskDraft ? { mask: maskOfDraft(maskDraft), keyframes: [] } : maskCleared ? { mask: null } : {};
  // V5.6.3. Or where Simple Physics has it now, as the preview draws it.
  if (placeMoved) drawLayerInto(ctx, virtual, placeMoved.layer, undefined, undefined, placeMoved.at);
  else if (target) drawLayerInto(ctx, virtual, { ...target, rotation: placeRotation, ...masked }, cropDraft, placeDraft);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  dimOutsideFrame(ctx, placeCanvas, placeStage);
  drawPlaceBox();
  layoutPlaceRings();
}

/** Where the layer being placed lands, and the numbers under the stage. */
function drawPlaceBox() {
  const target = cropTargetLayer();
  // V5.6.3. Where Simple Physics has the picture, while it does.
  const moved = placeDraft && placeMoved ? placeMoved.placement : null;
  const d = moved ? moved.dest : placeDraft;
  const turn = moved ? (moved.rotation || 0) : placeRotation;
  placeBox.hidden = !d;
  if (!d) {
    placeSize.textContent = '';
    return;
  }
  const r = stageFrameRect(placeStage);
  placeBox.style.left = Math.round(r.left + d.x * r.s) + 'px';
  placeBox.style.top = Math.round(r.top + d.y * r.s) + 'px';
  placeBox.style.width = Math.round(d.width * r.s) + 'px';
  placeBox.style.height = Math.round(d.height * r.s) + 'px';
  // V3.4. Turned about its middle, as the picture is.
  placeBox.style.transform = turn ? 'rotate(' + turn + 'deg)' : '';
  if (moved) {
    placeSize.textContent = t('Placed by Simple Physics, {w} x {h} at {x}, {y}',
      { w: Math.round(d.width), h: Math.round(d.height), x: Math.round(d.x), y: Math.round(d.y) });
    const deg = Math.round(turn);
    if (deg) placeSize.textContent += ', ' + deg + '°';
    return;
  }
  // Said rather than left to be worked out: a draft that is still the fit is
  // what Accept will store as no position at all.
  //
  // Two calls rather than one with a ternary in it, for the reason spelled out
  // over setProjectError: the checker sees a literal after t( and nothing else.
  // V5.1.5. Three calls now: an image standing at its own pixels says that.
  const fit = placeFitRect(target);
  const own = !!(target && target.ownSize) && !!cropDraft && sameRect(d, fit)
    && d.width === cropDraft.width && d.height === cropDraft.height;
  if (own) {
    placeSize.textContent = t('Centred at actual size, {w} x {h}',
      { w: d.width, h: d.height });
  } else if (sameRect(d, fit)) {
    placeSize.textContent = t('Centred and fitted, {w} x {h}',
      { w: d.width, h: d.height });
  } else {
    placeSize.textContent = t('{w} x {h} at {x}, {y}',
      { w: d.width, h: d.height, x: d.x, y: d.y });
  }
  // V3.4. The turn, when there is one.
  if (placeRotation) placeSize.textContent += ', ' + placeRotation + '°';
}

// V3.6.2. Each item opens its view, and the arrows step round the menu.
for (const b of cropTabs.querySelectorAll('.crop-cycle__item')) {
  b.addEventListener('click', () => {
    if (b.dataset.tab !== cropTab) showCropTab(b.dataset.tab);
  });
}
cropCyclePrev.addEventListener('click', () => stepCropTab(-1));
cropCycleNext.addEventListener('click', () => stepCropTab(1));

// The popup is sized against the window, so resizing it while the popup is open
// has to redo the lot: the frame, the snapshot in it, and the box on top.
/**
 * V3.7.1. Something in the window came or went, the mask's gradient for one:
 * the stage measured again and the window fitted to what it now holds.
 */
function cropContentChanged() {
  if (cropModal.hidden) return;
  resizeCropStage();
  fitPopOut(cropModal);
}

function resizeCropStage() {
  if (cropModal.hidden || !cropDraft) return;
  // V3.6.3. The one stage size, measured again for the window's new size, and
  // the keyframe strip drawn as wide.
  measureCropStage();
  drawCropKeys();
  if (cropTab === 'place') {
    drawPlaceStage();
    return;
  }
  // V3.6.2. Layer Mask's stage.
  if (cropTab === 'mask') {
    resizeMaskStage();
    return;
  }
  const size = sourceSize();
  if (!size) return;
  sizeCropStage(size);
  paintCropFrame();
  placeCropDraft();
  // The frame changed size, not the crop, so the anchor is restated against the
  // new one rather than the crop being re-derived from the old fractions.
  captureCropAnchor(size);
  updateCropArrows();
}

function markActivePreset() {
  for (const btn of cropPresets.children) {
    btn.classList.toggle('btn--active', btn === cropActivePreset);
  }
}

function updateCropNote() {
  // Advanced editing composites, which is an encode however it is asked for:
  // there is no stream copy here for a crop to be ruling out, so there is
  // nothing to warn about.
  if (timelineDriving()) {
    cropEncodeNote.hidden = true;
    return;
  }
  const size = sourceSize();
  cropEncodeNote.hidden = accurateToggle.checked || !size || isFullFrame(cropDraft, size);
}

function placeCropDraft() {
  const size = sourceSize();
  if (!size) return;
  const screen = boxScreenRect(size);
  cropBox.style.left = screen.left + 'px';
  cropBox.style.top = screen.top + 'px';
  cropBox.style.width = screen.width + 'px';
  cropBox.style.height = screen.height + 'px';
  cropSize.textContent = cropDraft.width + ' x ' + cropDraft.height;
  // A box with room to move inside the frame says so; one filling it hands the
  // cursor over to the stage, which is what pans the picture underneath.
  const room = (cropPicture.w - screen.width) > 1 || (cropPicture.h - screen.height) > 1;
  cropBox.style.cursor = room ? 'move' : '';
  cropStage.dataset.pannable = String(viewZoom > 1);
  updateCropNote();
}

/**
 * V3.7.1. What a drag on the crop or render frame's bars is doing, or '' for
 * the plain move, which needs no saying. These were the hint line's other
 * texts; the hint itself is in Info now.
 */
function cropModeText(mirrored, diagonal = false, locked = false) {
  if (locked) return t('Locked: the frame keeps the shape selected below');
  if (mirrored && diagonal) return t('Mirrored and diagonal: all four borders, 1 px each');
  if (mirrored) return t('Mirrored: both bars moving together, 1 px each');
  if (diagonal) return t('Diagonal: both borders of the corner, 2 px each');
  return '';
}

// V3.7.1. Beside the size readout, and only while it says something.
function setCropHint(mirrored, diagonal = false, locked = false) {
  cropMode.textContent = cropModeText(mirrored, diagonal, locked);
  cropMode.hidden = cropTab !== 'frame' || !cropMode.textContent;
}

// The bounds a bar may travel between: what is on the frame, rounded inward to
// an even number so the box can still land on one. The half pixel of slack
// stops a rounding error at 100%, where the window is the whole picture, from
// quietly shaving two pixels off the far edge.
function viewBounds(size) {
  // 21e. The picture's own edges until extending is allowed, and a fixed
  // allowance around it once it is. Never cropOuter, which grows with the frame
  // and would therefore be no limit on it at all.
  const lim = cropLimit(size);
  // And at 100% the allowance is the whole of it, with no window to intersect.
  // The window there is everything the stage holds, which is the frame itself
  // once the frame is the larger of the two, so intersecting would hold the
  // frame to its own size: the bar could not be dragged out by a single pixel,
  // which is exactly what the first run of the probe measured.
  //
  // The reason for the intersection below is a zoom reason. It stays for one.
  if (cropExtendable() && viewZoom <= 1) {
    return { minX: lim.x, maxX: lim.x + lim.w, minY: lim.y, maxY: lim.y + lim.h };
  }
  const v = viewWindow(size);
  return {
    minX: Math.max(lim.x, 2 * Math.ceil((v.x - 0.5) / 2)),
    maxX: Math.min(lim.x + lim.w, 2 * Math.floor((v.x + v.w + 0.5) / 2)),
    minY: Math.max(lim.y, 2 * Math.ceil((v.y - 0.5) / 2)),
    maxY: Math.min(lim.y + lim.h, 2 * Math.floor((v.y + v.h + 0.5) / 2)),
  };
}

// Shared by the bars and the corners: a drag is no longer whatever preset last
// set the box, and the hint follows whether Shift is down. A drag is a real
// edit of the box, so this is one of the places the anchor is rewritten.
function applyDraft(shifted, diagonal = false, locked = false) {
  const size = sourceSize();
  setCropHint(shifted, diagonal, locked);
  clearActivePreset();
  // 21e. The frame may have just crossed the edge of the picture, which changes
  // what the stage has to hold and so what everything on it is drawn at. Before
  // the box is placed and before the anchor is taken, both of which are read
  // against the scale this settles.
  if (size) refitCropView(size);
  placeCropDraft();
  if (size) captureCropAnchor(size);
}

/**
 * Everything the bars and the corners need to know about the box they move.
 *
 * V2.7. Gathered so that the Crop Render Frame window can hand the same two
 * binders its own answers: a different rectangle, its own stage scale, its own
 * hint line. Nothing in here is new. Each entry is the popup global that the
 * binders read directly until now, and this object is the only thing that
 * reads them on their behalf.
 *
 * rect is a function rather than the rectangle itself because cropDraft is
 * replaced outright in several places, so a reference taken once would go
 * stale. The binders call it again on every move, which is what the code they
 * came from did by naming the global.
 */
const cropBoxCtx = {
  size: sourceSize,
  rect: () => cropDraft,
  bounds: viewBounds,
  scale: () => cropScale,
  ratio: cropLockRatio,
  hint: setCropHint,
  commit: applyDraft,
};

// One bar at a time, or with Shift the bar opposite it as well. Both work on
// the pair of edges the bar belongs to, lo and hi, which is what keeps the
// clamping to the frame in one place instead of four.
function bindGrip(grip, ctx) {
  const edge = grip.dataset.edge;
  const vertical = edge === 'top' || edge === 'bottom';
  const movesLo = edge === 'left' || edge === 'top';

  grip.addEventListener('pointerdown', (evt) => {
    const size = ctx.size();
    const draft = ctx.rect();
    if (!size || !draft) return;
    const bounds = ctx.bounds(size);
    const lo0 = vertical ? draft.y : draft.x;
    const hi0 = lo0 + (vertical ? draft.height : draft.width);
    const anchor = vertical ? evt.clientY : evt.clientX;
    // 21e. The scale the gesture started at, not the live one. Dragging the
    // frame out past the picture re-fits the stage under it, and reading the
    // scale back each time would make the travel worth more source pixels the
    // further it went: a drag that fed on itself rather than following the
    // pointer. The box's place on the stage moves less and less instead, which
    // is the picture shrinking inside a growing frame.
    const scale0 = ctx.scale();
    ctx.hint(evt.shiftKey);
    // Stops the pointerdown from also starting a move of the whole box.
    evt.stopPropagation();

    // 21e-3. The shape to hold if the two modifiers are down, taken now for
    // the reason cropLockRatio gives.
    const locked = { ...draft };
    const ratio0 = ctx.ratio();

    if (ctx.begin) ctx.begin({ el: grip, vertical, movesLo });

    beginDrag(grip, evt, (ev) => {
      // Read here rather than at the press: see the note above bindGrip.
      const floor = vertical ? bounds.minY : bounds.minX;
      const limit = vertical ? bounds.maxY : bounds.maxX;
      const least = (vertical ? bounds.leastY : bounds.leastX) || CROP_MIN;
      const travel = (vertical ? ev.clientY : ev.clientX) - anchor;
      if (ev.shiftKey && ev.ctrlKey && ratio0) {
        // The edge opposite this bar stays put, and the other axis grows about
        // its own middle so that changing the shape does not slide the box up
        // or down the frame. A bar on the vertical drives the height, so what
        // is asked for is converted through the ratio: one number drives both,
        // which is what stops the two sides from disagreeing.
        const grown = (vertical ? locked.height : locked.width)
          + (movesLo ? -1 : 1) * (travel / scale0);
        const rect = layerGeometry.ratioResize(locked, ratio0,
          vertical
            ? { x: 'mid', y: movesLo ? 'hi' : 'lo' }
            : { x: movesLo ? 'hi' : 'lo', y: 'mid' },
          vertical ? grown * ratio0 : grown, bounds, CROP_MIN);
        if (rect) {
          const live = ctx.rect();
          live.x = rect.x;
          live.y = rect.y;
          live.width = rect.width;
          live.height = rect.height;
          ctx.commit(false, false, true);
          return;
        }
      }
      const { lo, hi } = layerGeometry.resizeEdge(lo0, hi0, limit, movesLo,
        ev.shiftKey, travel / scale0, travel, floor, least);
      const live = ctx.rect();
      if (vertical) {
        live.y = lo;
        live.height = hi - lo;
      } else {
        live.x = lo;
        live.width = hi - lo;
      }
      ctx.commit(ev.shiftKey);
    }, () => {
      ctx.hint(false);
      if (ctx.end) ctx.end();
    });
  });
}

// A corner is simply both of its bars at once, one per axis, which is why it
// needs no arithmetic of its own. Shift therefore mirrors on both axes at once,
// and the corner diagonally opposite is the one that follows. Ctrl ties the two
// axes together so the corner runs along the box's own diagonal, and the two
// chain: Ctrl and Shift together move all four borders, a pixel at a time.
function bindCorner(dot, ctx) {
  const key = dot.dataset.corner;
  const movesLeft = key === 'tl' || key === 'bl';
  const movesTop = key === 'tl' || key === 'tr';

  dot.addEventListener('pointerdown', (evt) => {
    const size = ctx.size();
    const draft = ctx.rect();
    if (!size || !draft) return;
    const start = { ...draft };
    const bounds = ctx.bounds(size);
    const anchorX = evt.clientX;
    const anchorY = evt.clientY;
    // The scale the gesture started at, for the reason given on the bars.
    const scale0 = ctx.scale();
    ctx.hint(evt.shiftKey, evt.ctrlKey);
    evt.stopPropagation();

    const ratio0 = ctx.ratio();
    if (ctx.begin) ctx.begin({ el: dot, corner: true, movesLo: movesLeft });

    beginDrag(dot, evt, (ev) => {
      let travelX = ev.clientX - anchorX;
      let travelY = ev.clientY - anchorY;
      if (ev.shiftKey && ev.ctrlKey && ratio0) {
        // The corner opposite this one stays put and the box grows away from
        // it. Whichever way the pointer has travelled further is the axis that
        // drives, so the drag answers to both directions rather than going
        // dead in one of them, and the other side follows through the ratio.
        const outX = (movesLeft ? -travelX : travelX) / scale0;
        const outY = (movesTop ? -travelY : travelY) / scale0;
        const want = Math.abs(travelY) > Math.abs(travelX)
          ? (start.height + outY) * ratio0
          : start.width + outX;
        const rect = layerGeometry.ratioResize(start, ratio0,
          { x: movesLeft ? 'hi' : 'lo', y: movesTop ? 'hi' : 'lo' },
          want, bounds, CROP_MIN);
        if (rect) {
          const live = ctx.rect();
          live.x = rect.x;
          live.y = rect.y;
          live.width = rect.width;
          live.height = rect.height;
          ctx.commit(false, false, true);
          return;
        }
      }
      if (ev.ctrlKey) {
        // Averaged along the diagonal rather than taken per axis, so whatever
        // the pointer does the two borders move by the same amount. Which way
        // each axis has to go to close the box in depends on which corner this
        // is, which is what the two flips are for.
        const closeX = movesLeft ? travelX : -travelX;
        const closeY = movesTop ? travelY : -travelY;
        const along = (closeX + closeY) / 2;
        travelX = movesLeft ? along : -along;
        travelY = movesTop ? along : -along;
      }
      const across = layerGeometry.resizeEdge(start.x, start.x + start.width,
        bounds.maxX, movesLeft, ev.shiftKey, travelX / scale0, travelX, bounds.minX,
        bounds.leastX || CROP_MIN);
      const down = layerGeometry.resizeEdge(start.y, start.y + start.height,
        bounds.maxY, movesTop, ev.shiftKey, travelY / scale0, travelY, bounds.minY,
        bounds.leastY || CROP_MIN);
      const live = ctx.rect();
      live.x = across.lo;
      live.width = across.hi - across.lo;
      live.y = down.lo;
      live.height = down.hi - down.lo;
      ctx.commit(ev.shiftKey, ev.ctrlKey);
    }, () => {
      ctx.hint(false);
      if (ctx.end) ctx.end();
    });
  });
}

for (const grip of cropBox.querySelectorAll('.crop-grip')) bindGrip(grip, cropBoxCtx);
for (const dot of cropBox.querySelectorAll('.crop-corner')) bindCorner(dot, cropBoxCtx);

// Dragging the middle slides the whole box, which is the only way to choose
// which part of the frame a smaller box keeps.
cropBox.addEventListener('pointerdown', (evt) => {
  const size = sourceSize();
  if (!size || !cropDraft || !cropAnchor) return;
  // Measured against the picture rather than the frame: the bars beside a clip
  // that is not 16:9 are not somewhere the box may be moved to.
  const room = cropPicture;
  const screen0 = anchorScreenRect();
  // A box filling the picture has nowhere to go inside it, so that press is
  // left alone and carries on up to the stage, which pans instead. Any smaller
  // box moves, at whatever zoom.
  if (room.w - screen0.width <= 1 && room.h - screen0.height <= 1) return;
  evt.stopPropagation();
  const anchorX = evt.clientX;
  const anchorY = evt.clientY;

  beginDrag(cropBox, evt, (ev) => {
    // Snapped in source pixels, so the box lands on even numbers however far
    // the frame is zoomed, then held inside the frame: past its edge the box
    // would be neither visible nor grabbable, and panning is what reaches the
    // rest of the picture.
    const step = CROP_STEP * cropScale;
    const dx = Math.round((ev.clientX - anchorX) / step) * step;
    const dy = Math.round((ev.clientY - anchorY) / step) * step;
    const rect = {
      left: clamp(screen0.left + dx, room.left, room.left + room.w - screen0.width),
      top: clamp(screen0.top + dy, room.top, room.top + room.h - screen0.height),
      width: screen0.width,
      height: screen0.height,
    };
    cropDraft = sourceRectFromScreen(rect, size);
    // From the rectangle being dragged rather than back from the rounded crop,
    // so a long drag cannot shrink the box a pixel at a time.
    setCropAnchorFrom(rect);
    placeCropDraft();
    // 21e. Not refitted here. A move cannot grow what the stage has to show,
    // since it is held inside that already, but it can leave less of it in use,
    // and re-fitting for that mid-gesture would slide the box out from under
    // the pointer for nothing. Settled on release instead.
  }, () => {
    refitCropView(size);
    placeCropDraft();
  });
});

// Zoom holds the box where it sits on the frame and lets the source rectangle
// underneath it shrink, which is what tightens the crop. The pan moves with it
// so the box keeps looking at the same part of the picture rather than drifting
// toward the middle of the frame.
function setCropZoom(percent) {
  const size = sourceSize();
  if (!size || !cropAnchor) return;
  const before = anchorScreenRect();
  // The point of the picture sitting under the middle of the box, read off the
  // view rather than off the box, so no rounding of the box can reach the pan.
  const view = viewWindow(size);
  const holdX = view.x + (before.left + before.width / 2 - cropPicture.left) / cropScale;
  const holdY = view.y + (before.top + before.height / 2 - cropPicture.top) / cropScale;

  viewZoom = clamp(percent / 100, CROP_ZOOM_MIN, CROP_ZOOM_MAX);
  cropScale = cropBaseScale * viewZoom;
  // The picture is placed again before the box is asked where it now sits: on a
  // clip that is not 16:9 the picture grows into the bars as it zooms, and the
  // box, being anchored to the picture rather than to the frame, grows with it.
  placePicture(size);
  const after = anchorScreenRect();
  // Keep that same point under the box instead of letting the crop drift toward
  // the middle of the frame as it tightens.
  viewPanX = holdX + (cropPicture.left + cropPicture.w / 2 - (after.left + after.width / 2)) / cropScale;
  viewPanY = holdY + (cropPicture.top + cropPicture.h / 2 - (after.top + after.height / 2)) / cropScale;
  applyView(size);

  cropDraft = sourceRectFromScreen(anchorScreenRect(), size);
  // The slider is set here rather than only by whoever moved it, so the wheel
  // and the slider cannot drift apart about what the zoom currently is.
  cropZoomSlider.value = String(Math.round(viewZoom * 100));
  cropZoomValue.textContent = Math.round(viewZoom * 100) + '%';
  clearActivePreset();
  paintCropFrame();
  placeCropDraft();
  updateCropArrows();
}

cropZoomSlider.addEventListener('input', () => setCropZoom(Number(cropZoomSlider.value)));

// A wheel notch reports about 100 pixels of travel, so a twentieth of a point
// per pixel makes one notch a 5% step. The slider is finer than that, a point
// at a time, for placing an exact figure; the wheel is for getting there. A
// trackpad sends much smaller amounts far more often, which is why the
// leftovers are carried rather than rounded away: without that a slow scroll
// would round to nothing every time and never zoom at all.
const CROP_WHEEL_STEP = 5;
const CROP_WHEEL_RATE = 0.05;
let zoomWheelResidue = 0;

// Electron reports pixels, but a wheel is allowed to report lines or pages
// instead. The multipliers are chosen so a notch is worth about the same
// whichever unit it arrives in: at a line height of 16 a three line notch came
// to 4.8 points, just short of a step, so the first notch did nothing at all.
function wheelPixels(evt) {
  if (evt.deltaMode === 1) return evt.deltaY * 40;    // lines
  if (evt.deltaMode === 2) return evt.deltaY * 400;   // pages
  return evt.deltaY;
}

cropStage.addEventListener('wheel', (evt) => {
  if (cropModal.hidden || !cropAnchor) return;
  // Without this the popup scrolls behind the frame instead, which is also why
  // the listener cannot be a passive one.
  evt.preventDefault();
  const step = CROP_WHEEL_STEP;
  zoomWheelResidue += -wheelPixels(evt) * CROP_WHEEL_RATE;
  const steps = Math.trunc(zoomWheelResidue / step);
  if (!steps) return;
  zoomWheelResidue -= steps * step;
  const now = Math.round(viewZoom * 100);
  const next = clamp(now + steps * step, CROP_ZOOM_MIN * 100, CROP_ZOOM_MAX * 100);
  // Already as far as it goes that way: drop the leftovers rather than banking
  // them, or scrolling back would do nothing until the debt was paid off.
  if (next === now) {
    zoomWheelResidue = 0;
    return;
  }
  setCropZoom(next);
}, { passive: false });

// Above 100% a drag on the picture pans it, which is how a new centre is
// chosen once part of it is out of frame. The box is anchored to the frame, so
// its source rectangle follows the pan rather than travelling with the picture.
cropStage.addEventListener('pointerdown', (evt) => {
  const size = sourceSize();
  if (!size || !cropAnchor || viewZoom <= 1) return;
  const screen = anchorScreenRect();
  const anchorX = evt.clientX;
  const anchorY = evt.clientY;
  const panX0 = viewPanX;
  const panY0 = viewPanY;
  cropStage.dataset.panning = 'true';

  beginDrag(cropStage, evt, (ev) => {
    viewPanX = panX0 - (ev.clientX - anchorX) / cropScale;
    viewPanY = panY0 - (ev.clientY - anchorY) / cropScale;
    applyView(size);
    cropDraft = sourceRectFromScreen(screen, size);
    clearActivePreset();
    paintCropFrame();
    placeCropDraft();
    updateCropArrows();
  }, () => { cropStage.dataset.panning = 'false'; });
});

for (const preset of CROP_PRESETS) {
  const btn = document.createElement('button');
  btn.textContent = preset.label;
  btn.addEventListener('click', () => {
    const size = sourceSize();
    if (!size) return;
    // Fitted to what is on the frame, not to the whole picture: at a zoom the
    // largest 16:9 in the source would be far bigger than the frame can show,
    // and its edges would sit somewhere off in the part that is out of view.
    //
    // 21e. And to the part of the frame the picture is on, not to the room
    // around it. That is the whole of "clicking any AR button restores the
    // original frame size": a preset is never measured against an extension, so
    // every one of them, Original included, is the way back inside the picture.
    //
    // Which means the stage is about to be holding the picture and nothing more,
    // whatever it was holding a moment ago. Settled first, because every number
    // below is measured at the scale and the pan this sets, and a preset worked
    // out against a stage still zoomed out for an extension lands beside itself:
    // measured at 22px, on an Original that should have been the whole picture.
    cropDraft = fullRect(size);
    refitCropView(size);
    const view = viewWindow(size);
    const seen = pictureOnStage(size, view);
    const window_ = { w: evenDown(seen.w), h: evenDown(seen.h) };
    const rect = preset.ratio === null ? fullRect(window_) : ratioRect(window_, preset.ratio);
    // Offset onto the picture, since what comes back is measured from the
    // corner of the visible window and sourceRectFromScreen wants a place on
    // the frame. Without this a preset on a clip that is not 16:9 lands a
    // bar's width off, which a 16:9 clip never shows because its bars are zero.
    const onFrame = {
      left: cropPicture.left + (seen.x - view.x + rect.x) * cropScale,
      top: cropPicture.top + (seen.y - view.y + rect.y) * cropScale,
      width: rect.width * cropScale,
      height: rect.height * cropScale,
    };
    cropDraft = sourceRectFromScreen(onFrame, size);
    // From what the preset asked for, not from what came back rounded.
    setCropAnchorFrom(onFrame);
    cropActivePreset = btn;
    cropActiveRatio = preset.ratio;
    markActivePreset();
    placeCropDraft();
  });
  cropPresets.appendChild(btn);
}

/**
 * V3.6.2. `tab` is the view it opens on: 'frame', the default and what the
 * clip's cogwheel opens, or 'mask' from the right click's Add Mask and Edit
 * Mask, where `addMask` starts a layer with none on a circle, as Add Mask did.
 */
function openCrop(layerId, tab = 'frame', addMask = false) {
  if (busy) return;
  // V3.3. The main window stays usable while a crop window is out, so this can
  // be asked for with one already open. On the same layer and keyframe it is
  // brought forward; anything else asks before the open one is thrown away,
  // and so does Crop Render Frame, whose Accept would move the frame under it.
  // V3.8.2. A media window open beside it is no longer in the way: they are
  // other tracks' windows, and each shows its own draft in the preview.
  if (!cropModal.hidden || !renderModal.hidden) {
    const want = timelineDriving()
      ? ((layerId && timelineModel.layerById(layers, layerId)) || cropTargetLayer())
      : null;
    const same = !cropModal.hidden && (!timelineDriving() || sameCropTarget(want));
    if (same && renderModal.hidden) {
      focusPopOut(cropModal);
      // Brought forward on the view asked for.
      if (tab !== cropTab) showCropTab(tab);
      if (addMask && !maskDraft) startMaskDraft('circle');
      return;
    }
    confirmPopoutConflict([
      !cropModal.hidden && {
        message: t('Another crop window is open. Going on closes it and discards what it has not accepted.'),
        close: closeCrop,
      },
      renderWindowConflict(),
    ], () => openCrop(layerId, tab, addMask));
    return;
  }
  cropFrozen = null;
  if (timelineDriving()) {
    // Opened on a named row, or on whichever one is selected. Fixed here for
    // the life of the popup, which is what cropTargetLayer then reads.
    const target = (layerId && timelineModel.layerById(layers, layerId)) || cropTargetLayer();
    // V3. Nothing to crop out of a generated layer, whose picture is the frame.
    if (!target || target.type !== 'video' || target.kind === 'gen') return;
    cropLayerId = target.id;
    // V3.7. The window's draft of the whole clip, which everything below
    // reads the clip from.
    startCropWork(target);
    // V3.3. Before anything reads the crop, since what it reads is this.
    cropKeyframe = keyframeToEdit(target);
  } else {
    cropLayerId = null;
    cropKeyframe = null;
  }
  const size = sourceSize();
  if (!size) {
    cropLayerId = null;
    cropKeyframe = null;
    return;
  }
  const accepted = currentCrop();
  // A rectangle left over from a frame of a different size would be nonsense,
  // so anything that does not fit the current one starts over.
  const kept = accepted
    && accepted.x + accepted.width <= size.w
    && accepted.y + accepted.height <= size.h;
  cropDraft = kept ? { ...accepted } : fullRect(size);
  clearActivePreset();
  // Back to the zoom and pan the crop was accepted at, so it opens on the view
  // it closed on rather than snapping out to the whole picture. The box is
  // carried in source pixels and drawn through that view, so it comes back the
  // size it was rather than the size it would be at 100%. With no crop to
  // return to there is nothing to restore, and it opens on the whole picture.
  const view = kept ? currentCropView() : null;
  viewZoom = view ? clamp(view.zoom, CROP_ZOOM_MIN, CROP_ZOOM_MAX) : 1;
  viewPanX = view ? view.panX : size.w / 2;
  viewPanY = view ? view.panY : size.h / 2;
  const percent = Math.round(viewZoom * 100);
  cropZoomSlider.value = String(percent);
  cropZoomValue.textContent = percent + '%';
  // Whatever a previous session left part way towards a step is not this one's.
  zoomWheelResidue = 0;
  // V3.6.2. Crop and Mask in advanced editing, where it has the three views.
  // Two calls, so check-locales sees both literals.
  // V3.7.1. With the clip it edits, "Crop and Mask - Editing Video 2".
  if (timelineDriving()) {
    cropTitle.textContent = editorTitle(t('Crop and Mask'),
      cropLayerId ? timelineModel.layerById(layers, cropLayerId) : null);
  } else {
    cropTitle.textContent = t('Crop');
  }
  cropModal.hidden = false;
  // V3.3. The Render Position tab opens on the view this keyframe, or this
  // layer, was last left at, and fitted when there is none.
  recallStageView(placeStage, cropLayerId, cropKeyframe);
  // V3.6.2. And Layer Mask's.
  if (cropLayerId) recallStageView(maskStage, cropLayerId, cropKeyframe);
  // V3.3. Out into a window of its own, before anything below measures it.
  cropPreviewKey = '';
  popOut(cropModal, 'crop', {
    title: cropTitle.textContent,
    cancel: closeCrop,
    relayout: resizeCropStage,
    preview: previewCropDraft,
  });
  // Before the first paint, so a layer the playhead has left is not cropped
  // against whatever frame its decoder was last asked for.
  const target = cropTargetLayer();
  if (target) seedCropFrame(target);
  // V3.6.3. Measured for this opening, not left at the last one's: a window
  // that could not pop out never runs the relayout that would.
  measureCropStage();
  sizeCropStage(size);
  paintCropFrame();
  placeCropDraft();
  captureCropAnchor(size);
  updateCropArrows();
  setCropHint(false);
  // Every opening starts on the crop, which is what the button that opened it
  // says it does. The tabs themselves are advanced editing only.
  cropTabs.hidden = !timelineDriving();
  // Always the crop, which is what every button that opens this says it does.
  // Render Position is reached by its tab, and since 2026-09-23 that is the
  // only way in: the clip mark that opened it directly has gone.
  //
  // Wherever this layer is now, placed or not, so the position tab has a
  // rectangle to drag the moment it is opened.
  placeTouched = !!(target && target.render);
  // V2.8 item 8. Whatever this layer was stuck to last time, so the ring is lit
  // and the scale slider goes on growing it about the same corner.
  placeAnchor = (target && target.anchor) || null;
  // V3.4. And however far it is turned.
  placeRotation = (target && target.rotation) || 0;
  placeDraft = target ? (target.render ? { ...target.render } : placeFitRect(target)) : null;
  // The scale and the centre are what the placement really is, so they are
  // taken from whatever it opens on rather than being left at their defaults
  // for the first slider move to invent.
  adoptPlaceRect(placeDraft, target ? placeFitRect(target) : null);
  // V3.6.2. The layer's mask, or none, for the Layer Mask view; Add Mask's
  // circle when that is what opened it.
  if (target) startMaskTab(target, addMask);
  showCropTab(tab);
}

/**
 * V3.3. The main window's picture of what a popped out crop window is doing,
 * POPOUT_FPS times a second and only when the drafts have changed: the layer
 * drawn from them in advanced editing, the crop outlined over the picture in
 * simple editing.
 */
let cropPreviewKey = '';
let cropPreviewLayers = null;
let cropPreviewAt = -1;
/** V3.6.2. The placement Accept would store, or null for centre and fit. */
function cropRenderDraft() {
  return placeTouched && placeDraft ? { ...placeDraft } : null;
}

function previewCropDraft() {
  if (cropModal.hidden || !cropDraft) return;
  const render = cropRenderDraft();
  // V3.7. The draft of the clip carried through a trim made in the main
  // window, and the keyframe edited following the playhead.
  if (cropWork) {
    rebaseCropWork();
    cropSession.follow();
  }
  // V3.6.2. The Layer Mask view's draft is part of what the preview shows.
  // V3.7. And the clip's draft, which the strip changes.
  const key = JSON.stringify([cropLayerId, cropDraft, render, placeAnchor, placeRotation, maskDraft, maskCleared,
    cropWork, cropKeyframe && [cropKeyframe.id, cropKeyframe.t]]);
  // V3.6.3. And the keyframe strip follows a keyframe moved, added or deleted
  // there, or the clip trimmed. V3.7: and the playhead.
  if (layers !== cropPreviewLayers || compositeAt !== cropPreviewAt) drawCropKeys();
  // V3.3. The main window stays usable, so the Render Position tab's picture
  // of the other layers follows the playhead and any edit made there too.
  if (cropTab === 'place' && placeDraft && (layers !== cropPreviewLayers || compositeAt !== cropPreviewAt)) {
    drawPlaceStage();
  }
  const moved = layers !== cropPreviewLayers || compositeAt !== cropPreviewAt;
  cropPreviewLayers = layers;
  cropPreviewAt = compositeAt;
  if (key === cropPreviewKey && !moved) return;
  cropPreviewKey = key;
  if (!timelineDriving()) {
    updateCropOverlays({ ...cropDraft });
    return;
  }
  if (!cropLayerId || !timelineModel.layerById(layers, cropLayerId)) return;
  // Built at every draw rather than held, so a clip moved or trimmed in the
  // main window is drawn where it now is, not where the last tick left it.
  setPopoutPreview('crop', { layerId: cropLayerId, layerNow: () => cropDraftLayer(render) });
  // Playing, the compositor's own tick draws it at its rate.
  if (!compositePlaying) drawComposite();
}

/**
 * V3.3. The layer as Accept would leave it, for the main window's preview: so
 * with the playhead anywhere on the clip it shows the final picture with this
 * crop in it, a keyframe's crop blended along the move like any other.
 */
// V3.6.2. With the Layer Mask view's draft as well, unless `withMask` is
// false, which is how that view asks where the picture it masks lands.
// V3.7. The clip's draft with the views' drafts folded in, cropFoldedLayer,
// so the preview shows every keyframe the window has moved, added or deleted.
// `render` is no longer read: the fold works the placement out itself.
function cropDraftLayer(render, withMask = true) {
  return cropFoldedLayer('draft', withMask);
}

/**
 * V3.3. Whether opening the crop popup on `layer` now would open what it
 * already has open: the same layer and the same keyframe, or the same new
 * keyframe's moment, or neither having any.
 */
// V3.7. Since the window holds every keyframe of the clip and follows the
// playhead, any keyframe of the same clip is the same window.
function sameCropTarget(layer) {
  return !!layer && layer.id === cropLayerId;
}

/** V3.3. Whether the crop popup is open on this layer. */
function cropWindowOn(layerId) {
  return !cropModal.hidden && !!cropLayerId && cropLayerId === layerId;
}

/** V3.3. The open crop popup as a conflict confirmPopoutConflict can name. */
function cropWindowConflict() {
  if (cropModal.hidden) return null;
  return {
    message: t('The crop window is open on this track. Going on closes it and discards what it has not accepted.'),
    close: closeCrop,
  };
}

function closeCrop() {
  // V3.3. Kept before the keyframe it belongs to is let go, Accept or Cancel.
  rememberStageView(placeStage, cropLayerId, cropKeyframe);
  // V3.6.2. And Layer Mask's, whose draft goes with the window.
  if (cropLayerId) rememberStageView(maskStage, cropLayerId, cropKeyframe);
  stopMaskTab();
  // V3.3. Back from its own window, and the main window's preview back to
  // the layer as it is, which Accept has by now made it.
  cropFrozen = null;
  cropPreviewLayers = null;
  placeAngle.hidden = true;
  const wasPopped = isPoppedOut(cropModal);
  popIn(cropModal);
  clearPopoutPreview('crop');
  if (wasPopped && !timelineDriving()) updateCropOverlays();
  cropModal.hidden = true;
  // V3.7. The clip's draft goes with the window, Accept having written it.
  stopCropWork();
  cropDraft = null;
  placeDraft = null;
  placeDrag = null;
  placeRingPress = null;
  placeTouched = false;
  placeAnchor = null;
  placeRotation = 0;
  // Back to following the selection. Cleared after the modal is hidden and
  // before anything redraws, so nothing reads it as still open on a layer.
  cropLayerId = null;
  cropKeyframe = null;
  setCropHint(false);
  updateCropArrows();
}

// Wrapped rather than passed: the click hands its event to the first argument,
// which is where openCrop now takes a layer id. V2.7 sends advanced editing to
// the other window, which is what the button now says it does.
cropBtn.addEventListener('click', () => {
  if (timelineDriving()) openRenderCrop();
  else openCrop();
});
cropCancelBtn.addEventListener('click', closeCrop);

/**
 * V3.6.4. Reset Crop: the whole picture at 100%, the zoom and pan the window
 * opens on with no crop to come back to. The draft's side of it; V3.7.1's
 * saveCropReset writes it onto the clip.
 */
function resetCropDraft() {
  const size = sourceSize();
  if (!size) return;
  cropDraft = fullRect(size);
  viewZoom = 1;
  viewPanX = size.w / 2;
  viewPanY = size.h / 2;
  cropZoomSlider.value = '100';
  cropZoomValue.textContent = '100%';
  zoomWheelResidue = 0;
  clearActivePreset();
  sizeCropStage(size);
  paintCropFrame();
  placeCropDraft();
  captureCropAnchor(size);
  updateCropArrows();
  setCropHint(false);
}

/**
 * V3.6.4. Reset Position: centred and fitted, not turned and on no ring, so it
 * follows the crop again, which is what a layer with no position does. The
 * draft's side of it, as Reset Crop.
 */
function resetPlaceDraft() {
  placeAnchor = null;
  placeRotation = 0;
  placeTouched = false;
  placeDrag = null;
  placeRingPress = null;
  placeAngle.hidden = true;
  rebuildPlaceDraft();
  showPlaceScale();
  drawPlaceStage();
}

// V2.1. Whichever view is up: Reset Crop takes the crop off, Reset Position
// puts the layer back to centre and fit, and V3.6.2's Remove Mask takes the
// mask off. One button rather than three, because the views are three sides
// of one layer and the button means "take back what this view does".
//
// V3.6.4. The user: "Reset Crop/Mask/Position shouldnt close the window, it
// should just reset it." Each resets its own view's draft and the window
// stays open. V3.7.1, the user: "Clicking Reset/Remove buttons should
// immediatly apply the removing, not only after accepting and closing the
// window." So the reset is saved onto the clip at once as well, see
// saveCropReset.
cropRemoveBtn.addEventListener('click', () => {
  const tab = cropTab;
  if (tab === 'mask') dropMaskDraft();
  else if (tab === 'place') resetPlaceDraft();
  else resetCropDraft();
  saveCropReset(tab);
});

/**
 * V3.7.1. A reset written onto the clip the moment it is pressed, one undo
 * step of its own, with the window staying open on the result, as the button
 * did before V3.6.4 bar the closing. Reset Crop and Reset Position are that
 * view's settings on the keyframe being edited, made on the clip when it has
 * no such keyframe yet, the rule an edit between two keyframes has always had;
 * Remove Mask is the mask off the whole clip, keyframes and all, as the right
 * click's is. Only the reset: whatever else the window has changed stays in
 * its draft for Accept, and Cancel no longer takes the reset back.
 */
function saveCropReset(tab) {
  if (!timelineDriving()) {
    // Simple editing: the one picture's crop.
    if (tab === 'frame' && currentCrop()) {
      setCurrentCrop(null, null);
      commitHistory();
      updateCropOverlays();
      updateCropBtn();
    }
    return;
  }
  if (!cropLayerId || !cropWork) return;
  // The draft first, so its keyframe for the playhead exists if the reset
  // made one there.
  cropFold();
  const live = timelineModel.layerById(layers, cropLayerId);
  if (!live) return;
  let next = layers;
  if (tab === 'mask') {
    if (live.mask) next = timelineModel.removeMask(layers, cropLayerId);
  } else {
    const fields = tab === 'place' ? { render: null, anchor: null, rotation: 0 } : { crop: null };
    const keys = timelineModel.keyframesFor(live);
    const k = cropKeyframe;
    if (!keys.length || !k) {
      next = timelineModel.setLayer(layers, cropLayerId, fields);
    } else {
      const there = k.id ? keys.find((o) => o.id === k.id) : null;
      if (there) next = timelineModel.putKeyframe(layers, cropLayerId, { ...there, ...fields });
      else if (k.id) next = timelineModel.putKeyframe(layers, cropLayerId, { ...keyframeSeed(live, k.t), id: k.id, t: k.t, ...fields });
    }
  }
  const after = timelineModel.layerById(next, cropLayerId);
  if (after && JSON.stringify(ownedOf(after, CROP_OWNED)) !== JSON.stringify(ownedOf(live, CROP_OWNED))) {
    setLayers(next);
    commitHistory();
    // Not a trim made in the main window, which is what a change to the live
    // keyframes otherwise means to the draft.
    cropWorkBase = after.keyframes;
  }
  // The views read again from the draft, which has the reset in it now.
  cropReseed();
  updateCropOverlays();
  updateCropBtn();
}

cropAcceptBtn.addEventListener('click', () => {
  // One step for the whole popup: opening it on one side and accepting it on
  // the other, with nothing in between. The user set that boundary.
  // V2.1. One Accept settles both tabs, which is the boundary the user drew
  // when the popup gained the second one. A placement that is still the centre
  // and fit is stored as null, for the same reason the whole frame is not a
  // crop: it is what the geometry works out on its own, and writing it down
  // would freeze it against a crop or a project frame that changes later.
  // V3.3. On a layer with keyframes the popup was editing one, the one at the
  // playhead, and Accept writes that keyframe or makes it there: the user's
  // rule for an edit between two of them.
  // V3.6.2. The mask the Layer Mask view settled on: what the layer keeps,
  // and the box and soft edge for the keyframe when they moved on one.
  // V3.7. In advanced editing the window holds a draft of the whole clip: the
  // views' drafts go into it at the keyframe being edited (cropFoldedLayer has
  // every rule above), and the lot is written onto the clip as one step, or
  // nothing when nothing changed.
  if (cropLayerId && cropWork) {
    cropFold();
    const live = timelineModel.layerById(layers, cropLayerId);
    const next = ownedOf(cropLayerNow(), CROP_OWNED);
    if (live && JSON.stringify(ownedOf(live, CROP_OWNED)) !== JSON.stringify(next)) {
      setLayers(timelineModel.setLayer(layers, cropLayerId, next));
      commitHistory();
    }
    const kept = cropKeyframe && cropKeyframe.id && next.keyframes.some((k) => k.id === cropKeyframe.id);
    if (kept) selectKeyframe(cropLayerId, cropKeyframe.id);
    closeCrop();
    updateCropOverlays();
    updateCropBtn();
    return;
  }
  // Simple editing: the one picture's crop. The whole frame is not a crop:
  // storing it would cost a re-encode and show a box around the entire
  // picture, for nothing. Where the popup was looking from when the crop was
  // settled on is only worth keeping alongside one.
  const size = sourceSize();
  const rect = (size && cropDraft && !isFullFrame(cropDraft, size)) ? { ...cropDraft } : null;
  setCurrentCrop(rect, rect ? { zoom: viewZoom, panX: viewPanX, panY: viewPanY } : null);
  commitHistory();
  closeCrop();
  updateCropOverlays();
  updateCropBtn();
});

bindPopup(cropModal, closeCrop);
