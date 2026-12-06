'use strict';

// The rows and clips on the timeline: grouping, moving and trimming a clip, rows
// not there yet, and how a clip is drawn.

// ---- grouping, Step 14 ----
//
// A video file dropped into a video layer also makes an audio layer for its
// sound, and the two are marked as one.

// Shape and colour together rather than colour alone, so that two green groups
// are still a star and a circle. Six shapes against five colours, so both
// change from one group to the next and thirty go by before any pair repeats.
const GROUP_SHAPES = ['★', '●', '▲', '■', '◆', '✦'];
const GROUP_COLOURS = ['#78c88c', '#78a8dc', '#dcc878', '#dc8c78', '#b48cdc'];

/**
 * The shape and colour that stand for a group.
 *
 * Chosen by where the group first appears in the layer list, so no two groups
 * on screen can be handed the same marker, and so a project reopened from a
 * file gets the same markers it was saved with: the list order is saved too.
 * The cost is that deleting a group shifts the markers of the ones after it,
 * which is visible and harmless where a hash collision would be neither.
 */
function groupMarker(groupId) {
  if (!groupId) return null;
  // V2.9. In reading order rather than list order: on a lane the list puts the
  // later clip first, and a split would otherwise hand the old group's marker
  // to the new one.
  const index = timelineModel.groupIds(timelineModel.readingOrder(layers)).indexOf(groupId);
  if (index < 0) return null;
  return {
    shape: GROUP_SHAPES[index % GROUP_SHAPES.length],
    colour: GROUP_COLOURS[index % GROUP_COLOURS.length],
  };
}

function layersOfType(type) {
  return layers.filter((l) => l.type === type);
}

// ---- V5.5.2. Lock and Solo, as the window reads them ----

// The kinds a row is soloed in, worked out once for each list `layers` is.
let soloSeen = { list: null, types: new Set() };

/**
 * Whether a layer is shown or heard now: switched on, and not quietened by
 * another row's Solo (timelineModel.layerLive). What every part of the
 * preview asks where it used to ask `enabled`.
 */
function layerOn(l) {
  if (!l || !l.enabled) return false;
  if (soloSeen.list !== layers) soloSeen = { list: layers, types: timelineModel.soloTypes(layers) };
  return !soloSeen.types.has(l.type) || !!l.solo;
}

/** Whether the clip with this id is on a locked row, which nothing may choose or change. */
function layerLocked(id) {
  const l = id && timelineModel.layerById(layers, id);
  return !!l && !!l.locked;
}

// V2.9. The row a layer is on, counted from 1. Its lane once arrangeLanes has
// seen it, which setLayers makes sure of; the old count among its own kind for
// the moment in between.
function layerOrdinal(layer) {
  if (Number.isInteger(layer.lane)) return layer.lane + 1;
  return layersOfType(layer.type).indexOf(layer) + 1;
}

/** What a layer is called, which is its position among its own kind. */
function layerLabel(type, ordinal) {
  return type === 'audio' ? t('Audio {n}', { n: ordinal }) : t('Video {n}', { n: ordinal });
}

/**
 * V3.7.1. An editor window's title with the clip it edits, the user's "Crop
 * and Mask - Editing Video [x]": `title` already translated, and the row the
 * clip is on named as its row header names it. Just `title` with no layer.
 */
function editorTitle(title, layer) {
  if (!layer) return title;
  return t('{window} - Editing {name}', { window: title, name: layerLabel(layer.type, layerOrdinal(layer)) });
}

/**
 * Selection repaints rather than rebuilding, and that is load-bearing rather
 * than an optimisation. Selecting happens on pointerdown, so rebuilding the
 * rows here would destroy the very checkbox or button the press landed on
 * before it could receive its own click: pressing Enabled on an unselected row
 * selected the row and did not switch the layer off.
 */
function paintLayerSelection() {
  // V2.9. The row lights when the selected clip is on it, and the clip itself
  // says which of the row's clips that is.
  for (const clip of timelineStack.querySelectorAll('.layer-clip[data-layer-id]')) {
    clip.classList.toggle('layer-clip--selected', layerIsSelected(clip.dataset.layerId));
  }
  for (const row of timelineStack.querySelectorAll('.layer-row[data-lane]')) {
    row.classList.toggle('layer-row--selected',
      !!row.querySelector('.layer-clip--selected'));
  }
}

/**
 * V3.8.2. Whether a clip is chosen, alone or among several. V4.3: or another
 * piece of the join it is in, which shows as the one clip it is.
 */
function layerIsSelected(id) {
  if (!id) return false;
  if (id === selectedLayerId || selectedLayerIds.has(id)) return true;
  const layer = timelineModel.layerById(layers, id);
  if (!layer || !layer.joinId) return false;
  return layers.some((l) => l.joinId === layer.joinId
    && (l.id === selectedLayerId || selectedLayerIds.has(l.id)));
}

/** V3.8.2. Every chosen clip's id. */
function selectionIds() {
  if (selectedLayerIds.size) return [...selectedLayerIds];
  return selectedLayerId ? [selectedLayerId] : [];
}

/**
 * V3.8.2. Choose these clips together. `primary` stays the one the windows
 * and keys act on, the last of them when it is not one of them.
 */
function setLayerSelection(ids, primary) {
  // V5.5.2. Nothing on a locked row is chosen.
  const list = [...new Set(ids)].filter((id) => timelineModel.layerById(layers, id) && !layerLocked(id));
  selectedLayerIds = list.length > 1 ? new Set(list) : new Set();
  selectedLayerId = list.includes(primary) ? primary : (list[list.length - 1] || null);
  paintLayerSelection();
  paintKeyframeSelection();
  updateCropBtn();
}

/** Shift and click: a clip in or out of the chosen ones. */
function toggleLayerSelection(id) {
  if (layerLocked(id)) return;
  const ids = selectionIds();
  if (ids.includes(id)) setLayerSelection(ids.filter((one) => one !== id), selectedLayerId);
  else setLayerSelection([...ids, id], id);
}

function selectLayer(id) {
  // V5.5.2. A clip on a locked row is not chosen.
  if (id && layerLocked(id)) return;
  if (selectedLayerId === id && !selectedLayerIds.size) return;
  selectedLayerIds = new Set();
  selectedLayerId = id;
  paintLayerSelection();
  // V3.6.3. The diamonds are white on the selected clip and grey elsewhere.
  paintKeyframeSelection();
  // The Crop button acts on the selected layer, so selecting one is what
  // enables it and what decides which layer its tooltip names. Step 11.
  updateCropBtn();
}

/**
 * Replace the document. Every change goes through here, so there is one place
 * that redraws and one place an undo commit will hook into at Step 12.
 */
// V2.9. The list as the last setLayers left it. Drags write straight into
// `layers` while they run, so this, not `layers`, is what the document looked
// like before the gesture that is now being committed.
let settledLayers = [];

function setLayers(next, restoring) {
  // V2.9. In lane order, whoever built the list. The composer reads the list
  // order as the stacking order and the rows are drawn from the lanes, so this
  // is the one place the two are made to agree.
  // V4.3. And every join still end to end on one row, broken where it is not.
  let arranged = timelineModel.normalizeJoins(timelineModel.arrangeLanes(next));
  // V5.5.2. Every clip of a row with the row's Lock and Solo: a clip dragged
  // or pasted onto a row takes the row's, not the one it came from. Not on a
  // restore, which puts back exactly what was saved.
  if (!restoring) arranged = timelineModel.settleRowFlags(settledLayers, arranged);
  // And the transitions brought up to date with whatever the gesture did to the
  // overlaps on each lane. Not on a restore, undo or a project opening, whose
  // fades are exactly what was saved and are put back as they were rather than
  // worked out again.
  layers = restoring ? arranged : timelineModel.crossfade(settledLayers, arranged);
  settledLayers = layers;
  // V4.5. A file new to the timeline joins Project Media.
  if (typeof noteProjectMediaLayers === 'function') noteProjectMediaLayers();
  // V5.5.2. Nor one that is on a locked row now.
  if (selectedLayerId && (!timelineModel.layerById(layers, selectedLayerId) || layerLocked(selectedLayerId))) {
    selectedLayerId = null;
  }
  if (selectedLayerIds.size) {
    const kept = [...selectedLayerIds].filter((id) => timelineModel.layerById(layers, id) && !layerLocked(id));
    selectedLayerIds = kept.length > 1 ? new Set(kept) : new Set();
    if (selectedLayerId === null || (kept.length && !kept.includes(selectedLayerId))) {
      selectedLayerId = kept[kept.length - 1] || null;
    }
  }
  dropUnusedStrips();
  renderLayerRows();
  // V3.3. A chosen keyframe the change took away, an undo say, is chosen no
  // longer, and the header's readout follows either way.
  paintKeyframeSelection();
  syncComposite();
  // Before the redraw: the markers are placed from the slider, so the slider
  // has to know how long the project is first.
  syncProjectTrim();
  // And the layers decide whether this project has a picture at all, so the
  // preview frame may have just become the equalizer or stopped being it.
  applyPreviewMode();
  // Step 15. The same answer decides which formats the save row offers, and
  // whether there is anything to export at all. syncProjectTrim below only
  // re-gates the row when the project's length changed, and unticking the last
  // video layer changes neither its length nor its media file.
  if (timelineDriving()) {
    buildFormatToggle();
    setTrimEnabled(!busy && trimmable());
  }
  // Step 11. Which layer the Crop button acts on, whether it has a crop, and
  // what size the project renders at are all answers about the list that has
  // just changed.
  updateCropBtn();
  updateRenderResolution();
  updateProjectUi();
  // A layer added, removed, moved or trimmed changes what covers the trim
  // points, so the two frames are no longer pictures of this project.
  renderTrimFrames();
  drawTimeline();
  updatePlayhead();
  fitWindow();
}

/**
 * A file becoming its layers.
 *
 * Step 14: a video file with sound in it makes a video layer and an audio
 * layer, linked. V5.8: an audio layer for each sound track it has, see
 * mediaSoundCount and mediaLanding below. That is the only way a video's own sound reaches the output,
 * because a video layer is picture only: the encoder builds its audio graph
 * from the audio layers and nothing else.
 *
 * Only on the video path. A video dropped into an audio row is a deliberate
 * "take the sound and leave the picture", and answering it with a picture as
 * well would be ignoring what was asked.
 */
/**
 * V5.8. How many sound tracks of a file become rows.
 *
 * The user: "files can have 2 audio tracks, but LWClipper only ever imports
 * one", and "the extra sound tracks should be there in advanced and expert.
 * easy mode only knows a single sound track." Every track the probe listed.
 * A description that lists none (one made before 5.8, or a file ffprobe
 * found no sound in) counts as it always did: one for a file asked for as
 * sound, one for a video that says it has sound, none for a silent video.
 */
function mediaSoundCount(type, data) {
  if (type === 'video' && data.isImage) return 0;
  const listed = Array.isArray(data.audioStreams) ? data.audioStreams.length : 0;
  if (listed) return listed;
  return type === 'audio' || data.hasAudio ? 1 : 0;
}

/**
 * V5.8. Where a file's picture and each of its sound tracks land: one entry
 * a layer to be made, `{ type, lane, stream, enabled }`, the picture first.
 * Worked out in one place so the boxes shown while a tile is dragged
 * (projectMedia.js) and the rows made when it is let go cannot disagree.
 *
 * `type` is what the file is added as ('audio' for a sound file, and for a
 * video let go on an audio row, which brings its sound alone) and `lane` the
 * row of that kind it was aimed at, none for the Add a new Layer block.
 *
 * - Aimed at nothing, everything gets a row of its own below the others of
 *   its kind, as adding a file always has.
 * - Aimed at a video row, the picture goes on it and the sound tracks on the
 *   audio rows from the top down: track 1 on Audio 1, track 2 on Audio 2,
 *   new rows where there are not enough. The user's second screenshot of
 *   Sony Vegas ("new track dragged on existing layers"), agreed 2026-12-06.
 * - Aimed at an audio row, track 1 goes on it and the others on the rows
 *   below it.
 * - A locked row takes nothing (V5.5.2): the picture or the first track aimed
 *   at one gets rows of its own, and a later track passes over one.
 *
 * Only the first track starts switched on, agreed 2026-12-06: a recording's
 * first track is often the whole mix and its second the microphone alone,
 * and both sounding would be the voice twice. Enabled is the row's, though
 * (V2.9), so a later track let go onto a row that holds clips takes that
 * row's, and it is one on a row with nothing on it that starts off.
 */
function mediaLanding(type, data, lane) {
  // The rule itself is the model's (src/timeline.js mediaLanding), where the
  // tests can reach it.
  return timelineModel.mediaLanding(layers, type, mediaSoundCount(type, data), lane);
}

/**
 * V5.8. The name of one sound track's layer: the file's, and for a file with
 * more than one track which of them it is, by the file's own name for the
 * track where it has one ("Mic") and by its number otherwise.
 */
function soundLayerName(name, data, stream, count) {
  if (count < 2) return name;
  const listed = Array.isArray(data.audioStreams) ? data.audioStreams[stream] : null;
  const title = listed && listed.title ? listed.title : t('Sound track {n}', { n: stream + 1 });
  return name + ' [' + title + ']';
}

// ---- V5.8. The boxes that show where a dragged file would land ----
//
// The user, with two screenshots of Sony Vegas: "Check if its possible to
// regocnize a file already while dragging. If its pure video only show "new"
// video layer, else also show +1 or +2 new audio layers", "1: new track
// draged on a new layer, 2: new track dragged on existing layers". One
// outlined box for each layer the file would make, at the time it would start
// and as long as it would be: on the row it would go on where that row is
// there, and stacked under the rows, named, where it would get a new one.
//
// A tile dragged from Project Media is a file the app has read, so its boxes
// are exact. A file dragged in from Explorer is not: Chromium keeps a dragged
// file's path to itself until it is let go, so nothing of it can be read, and
// all there is to go by is the kind of file it says it is. Those boxes are a
// guess (one sound track, no length) and drawn as one, see media.js.

let landingBoxes = [];
// A guessed box has no length to be as long as: this many pixels, fading out.
const LANDING_GUESS_PX = 220;
// A box for a row that is not there yet: its height and the gap to the next.
const LANDING_NEW_H = 20;
const LANDING_NEW_GAP = 2;

function clearLandingBoxes() {
  for (const box of landingBoxes) box.remove();
  landingBoxes = [];
}

/**
 * Draw the boxes for `pieces` (mediaLanding's answer) starting at second `at`.
 * `duration` is how long each runs, null for a guess. `sounds` is how many
 * sound tracks the file has, which decides whether a box says which it is.
 */
function paintLandingBoxes(pieces, at, duration, sounds) {
  clearLandingBoxes();
  if (!pieces.length) return;
  const lane = timelineLane.getBoundingClientRect();
  const guess = !(duration > 0);
  // An empty timeline has no scale yet: the first file fills the ruler.
  let x0 = 0;
  let width = lane.width;
  if (layers.length) {
    x0 = timelineView.timeToX(tlView, at);
    width = guess ? LANDING_GUESS_PX : Math.max(2, timelineView.timeToX(tlView, at + duration) - x0);
  } else if (guess) {
    width = Math.min(lane.width, LANDING_GUESS_PX);
  }
  const make = (piece, label) => {
    const box = document.createElement('div');
    box.className = 'media-landing media-landing--' + piece.type;
    if (guess) box.classList.add('media-landing--guess');
    if (!piece.enabled) box.classList.add('media-landing--off');
    if (label) {
      const text = document.createElement('span');
      text.className = 'media-landing__label';
      text.textContent = label;
      box.appendChild(text);
    }
    landingBoxes.push(box);
    return box;
  };
  const trackName = (piece) => (piece.type === 'audio' && sounds > 1 ? t('Sound track {n}', { n: piece.stream + 1 }) : '');
  const fresh = [];
  for (const piece of pieces) {
    const track = timelineStack.querySelector(
      '.layer-row--' + piece.type + '[data-lane="' + piece.lane + '"] .layer-track');
    if (!track) {
      fresh.push(piece);
      continue;
    }
    const box = make(piece, trackName(piece));
    box.style.left = x0 + 'px';
    box.style.width = width + 'px';
    track.appendChild(box);
  }
  if (!fresh.length) return;
  // The rows that are not there yet, under the rows that are: from the top of
  // the Add a new Layer block down, over whatever is below it, and held
  // inside the window. Cut off at the two sides of the track area, as a clip
  // is by its track.
  const add = timelineStack.querySelector('.layer-add');
  const top = add ? add.getBoundingClientRect().top : lane.bottom;
  const tall = fresh.length * LANDING_NEW_H + (fresh.length - 1) * LANDING_NEW_GAP;
  const y0 = Math.max(lane.top, Math.min(top + 1, window.innerHeight - tall - 2));
  const left = Math.max(lane.left, lane.left + x0);
  const right = Math.min(lane.right, lane.left + x0 + width);
  if (right - left < 2) return;
  fresh.forEach((piece, i) => {
    const name = [piece.type === 'audio' ? t('New Audio Layer') : t('New Video Layer'), trackName(piece)]
      .filter(Boolean).join(', ');
    const box = make(piece, name);
    box.classList.add('media-landing--new');
    box.style.left = left + 'px';
    box.style.width = (right - left) + 'px';
    box.style.top = (y0 + i * (LANDING_NEW_H + LANDING_NEW_GAP)) + 'px';
    box.style.height = LANDING_NEW_H + 'px';
    document.body.appendChild(box);
  });
}

// V4.5. `start` is where it goes on the timeline: a tile dragged down from
// Project Media lands at the time it was let go at. 0 for everything else.
function addLayerFromMedia(type, data, lane, start = 0) {
  const duration = Math.max(0, data.duration || 0);
  if (!duration) return;
  // V2.3. A still goes in as a video layer with kind 'image' beside its type,
  // not instead of it. Everything that asks whether a layer is a picture asks
  // type === 'video' and keeps working; the handful of places that have to know
  // it is one frame rather than a file ask kind.
  const image = type === 'video' && !!data.isImage;
  // V5.8. Which rows it makes and where, see mediaLanding. V5.5.2's rule for a
  // locked row is in there: what was let go over one goes onto a row of its
  // own, as onto the Add a new Layer block.
  const pieces = mediaLanding(type, data, lane);
  if (!pieces.length) return;
  const sounds = pieces.filter((p) => p.type === 'audio').length;
  // One group for the picture and every sound track of it, and for the
  // tracks of a sound file that has several: they are one recording and
  // move, cut and trim as one until they are ungrouped.
  const groupId = pieces.length > 1 ? timelineModel.newGroupId() : null;
  const name = data.title || String(data.path).split(/[\\/]/).pop();
  const head = pieces[0];
  const layer = timelineModel.createLayer({
    type,
    kind: image ? 'image' : 'media',
    name: head.type === 'audio' ? soundLayerName(name, data, head.stream, sounds) : name,
    src: data.path,
    start: Math.max(0, Number(start) || 0),
    sourceDuration: duration,
    // Carried from the probe at the moment the layer is made, because a crop
    // set later has to be measured against the same numbers the encoder will
    // crop with. Step 11.
    sourceWidth: data.width,
    sourceHeight: data.height,
    // Step 15. The project's rate is seeded from its first source, and the
    // export is written at the project's rate.
    sourceFps: data.fps,
    // V5.1.5. The user: "A smaller picture should be displayed center at its
    // actual size when added / not modified yet." An image with no position
    // stands at its own pixels; a video goes on filling the frame.
    ownSize: image,
    groupId,
    // V2.9.1. The row it was dropped or opened into, when there was one. None
    // is a new row below the others, which is also where its sound goes.
    lane: head.lane,
    audioStream: head.stream,
  });
  let next = timelineModel.addLayer(layers, layer);
  for (const piece of pieces.slice(1)) {
    // The same file, the same place, the same part of it. addLayer puts it at
    // the end of the audio block, which is where an audio row belongs whatever
    // it is grouped with.
    next = timelineModel.addLayer(next, timelineModel.createLayer({
      type: 'audio',
      name: soundLayerName(name, data, piece.stream, sounds),
      src: layer.src,
      start: layer.start,
      sourceIn: layer.sourceIn,
      duration: layer.duration,
      sourceDuration: layer.sourceDuration,
      groupId,
      lane: piece.lane,
      audioStream: piece.stream,
      enabled: piece.enabled,
    }));
  }
  // The picture, not the sound: it is the one the eye is on and the one the
  // crop button acts on.
  selectedLayerId = layer.id;
  setLayers(next);
  commitHistory();
}

/**
 * A file chosen or dropped onto an empty row of the given type. A video dropped
 * into an audio row keeps only its sound, which costs nothing here because the
 * layer records the type it was made as and the encoder reads that.
 */
async function openIntoLayer(type, filePath, lane) {
  if (busy) return;
  const result = filePath
    ? await window.lwclipper.describeMedia(filePath)
    : await window.lwclipper.loadLocalMedia();
  if (!result || result.cancelled) return;
  // Still "open this project". There is nothing else a .lwc can mean, and
  // answering a track drop differently from the zone above would only mean
  // learning which corner of the window opens projects.
  if (result.project) {
    await openProjectPath(result.path);
    return;
  }
  if (!result.ok) {
    reportFailure(result);
    return;
  }
  // V2.8. 'auto' is the Add a new Layer block, which has no kind of its own and
  // takes whatever the file is. Resolved once, here, so everything below sees a
  // real type.
  const want = type === 'auto'
    ? (result.data.isAudio ? 'audio' : 'video')
    : type;
  // V2.3. A still has no sound in it, so an Audio row is not somewhere it can
  // go. Said rather than quietly making a silent audio layer, which would look
  // like the drop worked. An image can never resolve to audio through 'auto',
  // so this only ever answers a row that was asked for as an audio row.
  if (want === 'audio' && result.data.isImage) {
    reportFailure({ error: t('An image has no sound to put on an audio track.') });
    return;
  }
  // Into the row it was aimed at, which since V2.9.1 is a lane like any other.
  // The block at the bottom has none, and the file takes a new row.
  const onto = lane === undefined || lane === null || lane === '' ? undefined : Number(lane);
  addLayerFromMedia(want, result.data, onto);
}

/**
 * A small control living on a clip rather than in the header.
 *
 * It stops the press and not only the click, which a header button does not
 * have to: the clip underneath turns a pointerdown into a drag or a trim, so a
 * button that only stopped the click would start a drag on the way to being
 * pressed and then never be pressed at all.
 */
function makeClipMark(className, label, title, onClick) {
  const btn = document.createElement('button');
  btn.className = 'clip-mark ' + className;
  btn.textContent = label;
  btn.title = title;
  btn.addEventListener('pointerdown', (evt) => evt.stopPropagation());
  btn.addEventListener('click', (evt) => {
    evt.stopPropagation();
    onClick();
  });
  return btn;
}

function makeButton(className, label, title, onClick) {
  const btn = document.createElement('button');
  btn.className = className;
  btn.textContent = label;
  if (title) btn.title = title;
  btn.addEventListener('click', (evt) => {
    evt.stopPropagation();
    onClick();
  });
  return btn;
}

/** One row per layer, then the trailing empty row for that type. */
/**
 * One row of the timeline: a head, and a track holding every clip on the lane.
 *
 * V2.9. A row used to be one layer. It is a lane now, which can hold any number
 * of them, and the head is the row's: Enabled, Volume, the arrows and the
 * delete button act on every clip on it, which the user settled on 2026-09-24.
 * "A control that means something different depending on what was last
 * clicked is a control nobody can read." Everything about one picture stays on
 * the clip, where it is drawn.
 */
function buildLaneRow(type, lane, members) {
  const row = document.createElement('div');
  row.className = 'layer-row layer-row--' + type;
  row.dataset.type = type;
  row.dataset.lane = String(lane);
  if (members.every((l) => !l.enabled)) row.classList.add('layer-row--off');
  if (members.some((l) => layerIsSelected(l.id))) row.classList.add('layer-row--selected');
  // V5.5.2. Locked: its clips take no press and say so; soloed, or quietened
  // by another row's Solo.
  const locked = members.some((l) => l.locked);
  const soloed = members.some((l) => l.solo);
  if (locked) row.classList.add('layer-row--locked');
  if (soloed) row.classList.add('layer-row--solo');
  else if (timelineModel.soloTypes(layers).has(type)) row.classList.add('layer-row--quiet');

  const head = document.createElement('div');
  head.className = 'layer-head';
  bindLaneLift(head, row, type, lane);

  const top = document.createElement('div');
  top.className = 'layer-head__top';
  // The group marker and the crop button used to sit here, either side of the
  // name, and between them and the arrows the name had about six characters of
  // room. Both now ride the end of the clip instead, where the thing they are
  // about actually is. The head keeps the name and the two things that are not
  // about one clip: where the row sits in the stack, and whether it stays.
  const name = document.createElement('div');
  name.className = 'layer-name';
  name.textContent = layerLabel(type, lane + 1);
  name.title = members.map((l) => l.name).filter(Boolean).join(', ');
  top.appendChild(name);

  // Up and down only on video: a mix does not care what order it sums in, so
  // there is nothing for the arrows to mean on an audio row.
  if (type === 'video') {
    const count = rowsOf('video');
    const reorder = (delta) => {
      setLayers(timelineModel.reorderLane(layers, type, lane, delta, count));
      commitHistory();
    };
    const up = makeButton('layer-btn', '▲', t('Move layer up'), () => reorder(-1));
    const down = makeButton('layer-btn', '▼', t('Move layer down'), () => reorder(1));
    up.disabled = lane === 0;
    down.disabled = lane === count - 1;
    top.appendChild(up);
    top.appendChild(down);
  }

  const remove = makeButton('layer-btn layer-btn--delete', '✕', t('Delete layer'), () => {
    // The whole row. A clip grouped with something on another row loses its
    // partner by this and the partner keeps its marker, so it is visible which
    // one it was: the design's rule since Step 14, which removeLane keeps by
    // doing nothing clever, the way removeLayer did.
    deleteRow(type, lane);
  });
  // V5.5.2. A locked row stays, clips and all, until it is unlocked.
  remove.disabled = locked;
  if (locked) remove.title = t('Unlock the row to delete it');
  top.appendChild(remove);
  head.appendChild(top);

  const controls = document.createElement('div');
  controls.className = 'layer-head__row';
  const enabledLabel = document.createElement('label');
  enabledLabel.className = 'layer-enabled';
  const enabled = document.createElement('input');
  enabled.type = 'checkbox';
  // Ticked while anything on the row is on, and half ticked when only some of
  // it is, which a clip dragged in from another row can bring about. Ticking it
  // then switches the whole row on, which is what a half ticked box is for.
  const on = members.filter((l) => l.enabled).length;
  enabled.checked = on > 0;
  enabled.indeterminate = on > 0 && on < members.length;
  enabled.addEventListener('click', (evt) => evt.stopPropagation());
  enabled.addEventListener('change', () => {
    setLayers(timelineModel.setLane(layers, type, lane, { enabled: enabled.checked }));
  });
  enabledLabel.appendChild(enabled);
  enabledLabel.appendChild(document.createTextNode(t('Enabled')));
  controls.appendChild(enabledLabel);

  // V5.5.2. Solo and Lock, small toggles after Enabled. Enabled is the row's
  // mute already, so there is no third.
  const solo = makeButton('layer-btn layer-toggle layer-toggle--solo', 'S',
    soloed ? t('Solo is on: only the soloed rows of this kind are seen or heard. Click to end it.')
      : t('Solo: only this row of its kind is seen or heard, in the preview and in the file'),
    () => setRowFlag(type, lane, 'solo', !soloed));
  solo.setAttribute('aria-pressed', String(soloed));
  // V5.7. In a mode without Lock and Solo (src/editingMode.js) a toggle is
  // there only while it is on, so a row locked or soloed in Expert can still
  // be let go; setRowFlag switches nothing on there.
  const rowTools = modeAllows('lockSolo');
  if (rowTools || soloed) controls.appendChild(solo);
  const lock = makeButton('layer-btn layer-toggle layer-toggle--lock', '',
    locked ? t('Locked: nothing on this row can be chosen or changed. Click to unlock.')
      : t('Lock the row: nothing on it can be chosen, moved or changed'),
    () => setRowFlag(type, lane, 'locked', !locked));
  lock.appendChild(lockIcon(locked));
  lock.setAttribute('aria-pressed', String(locked));
  if (rowTools || locked) controls.appendChild(lock);

  // Per-row volume, which is what replaces the single global slider.
  // V5.5.2. On a line of its own under Enabled, Solo and Lock, where it has
  // the head's width; beside them it had none left.
  let levelRow = null;
  if (type === 'audio') {
    // Showing the selected clip's level when it is on this row, since that is
    // the one being looked at, and the first clip's otherwise. Moving it sets
    // every clip on the row to the same level.
    const shown = members.find((l) => l.id === selectedLayerId) || members[0];
    const vol = document.createElement('input');
    vol.type = 'range';
    vol.className = 'layer-volume';
    vol.min = '0';
    vol.max = '200';
    vol.step = '5';
    vol.value = String(Math.round(shown.volume * 100));
    const readout = document.createElement('span');
    readout.className = 'layer-volume__value';
    readout.textContent = vol.value + '%';
    vol.addEventListener('click', (evt) => evt.stopPropagation());
    // Written straight into the model on input rather than on change, but
    // without a re-render: rebuilding the rows mid-drag would take the slider
    // out from under the pointer.
    vol.addEventListener('input', () => {
      readout.textContent = vol.value + '%';
      layers = timelineModel.setLane(layers, type, lane, { volume: Number(vol.value) / 100 });
      // Live, because the slider is how a level gets found and finding it means
      // hearing it move. Read back out of the model rather than trusting the
      // value in hand, so what is heard is what was written.
      for (const member of members) {
        const updated = timelineModel.layerById(layers, member.id);
        if (updated) applyPlayerGain(updated);
      }
      // Written straight into the list, so nothing else is going to notice.
      updateProjectUi();
    });
    levelRow = document.createElement('div');
    levelRow.className = 'layer-head__row layer-head__row--level';
    levelRow.appendChild(vol);
    levelRow.appendChild(readout);
  }
  head.appendChild(controls);
  if (levelRow) head.appendChild(levelRow);

  const track = document.createElement('div');
  track.className = 'layer-track';
  track.dataset.type = type;
  track.dataset.lane = String(lane);
  for (const layer of members) buildLayerClip(track, layer);

  row.appendChild(head);
  row.appendChild(track);
  // A press anywhere on the row keeps a selection already on it, and otherwise
  // selects its first clip. On a row of one clip that is exactly what pressing
  // a row always did. A press on a clip selects that clip itself, and stops
  // there, so it never reaches this.
  row.addEventListener('pointerdown', () => {
    if (locked || members.some((l) => layerIsSelected(l.id))) return;
    selectLayer(members[0].id);
  });
  return row;
}

/**
 * V5.5.2. A row's Lock or Solo switched. Not an undo step, as Enabled is not
 * (history.js LIVE_FIELDS). Locking lets go of whatever was chosen on it.
 */
function setRowFlag(type, lane, flag, on) {
  if (busy || !timelineDriving()) return;
  if (on && !modeAllows('lockSolo')) return;
  setLayers(timelineModel.setLane(layers, type, lane, { [flag]: !!on }));
  if (flag === 'locked' && on) {
    const off = new Set(layers.filter((l) => l.type === type && l.lane === lane).map((l) => l.id));
    const kept = selectionIds().filter((id) => !off.has(id));
    if (kept.length !== selectionIds().length) setLayerSelection(kept, selectedLayerId);
  }
}

/** V5.5.2. A small padlock, shut or open, drawn in the button's own colour. */
function lockIcon(shut) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', '11');
  svg.setAttribute('height', '11');
  svg.setAttribute('aria-hidden', 'true');
  const shackle = document.createElementNS(ns, 'path');
  // Shut, both ends of the bow go into the body; open, its right end is up.
  shackle.setAttribute('d', shut ? 'M3.5 5.5V3.8a2.5 2.5 0 0 1 5 0v1.7' : 'M3.5 5.5V3.8a2.5 2.5 0 0 1 5 0');
  shackle.setAttribute('fill', 'none');
  shackle.setAttribute('stroke', 'currentColor');
  shackle.setAttribute('stroke-width', '1.4');
  const body = document.createElementNS(ns, 'rect');
  body.setAttribute('x', '2');
  body.setAttribute('y', '5.5');
  body.setAttribute('width', '8');
  body.setAttribute('height', '5.5');
  body.setAttribute('rx', '1');
  body.setAttribute('fill', 'currentColor');
  svg.appendChild(shackle);
  svg.appendChild(body);
  return svg;
}

// ---- V3.4. A row held and dragged ----
//
// The user: "Holding left-click for >200 [ms] on a layer column should make it
// highlight across the width in gold and drag-able up and down above/below
// other layers showing a faint gold glow between the layers it will be dropped
// in when click is released. While dragged the layer (e.g. Video 1 and all its
// contents, but not the track, just layer-column) should be tilted 10°".
//
// A press on the header that is held still that long lifts the row; one let
// go sooner, or moved first, or on one of the header's own controls, is what
// it always was. Among rows of its own kind, the way the arrows go; the clips
// stay where they are until the drop, then the whole lane moves, one undo step.

const LANE_HOLD_MS = 200;
const LANE_TILT_DEG = 10;

function bindLaneLift(head, row, type, lane) {
  head.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0 || busy || !timelineDriving()) return;
    if (evt.target.closest('button, input, select, textarea, label')) return;
    const x0 = evt.clientX;
    const y0 = evt.clientY;
    head.setPointerCapture(evt.pointerId);
    let lift = null;
    const stopWaiting = (ev) => {
      if (ev.type === 'pointermove' && Math.hypot(ev.clientX - x0, ev.clientY - y0) <= TIMELINE_DRAG_SLOP) return;
      clearTimeout(timer);
      head.removeEventListener('pointermove', stopWaiting);
      head.removeEventListener('pointerup', stopWaiting);
      head.removeEventListener('pointercancel', stopWaiting);
    };
    const timer = setTimeout(() => {
      stopWaiting({ type: 'held' });
      if (!head.hasPointerCapture(evt.pointerId)) return;
      lift = liftLane(head, row, type, lane, y0);
      const move = (ev) => lift.move(ev.clientY);
      const drop = (ev) => {
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', drop);
        head.removeEventListener('pointercancel', drop);
        if (head.hasPointerCapture(ev.pointerId)) head.releasePointerCapture(ev.pointerId);
        lift.drop(ev.type === 'pointerup');
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', drop);
      head.addEventListener('pointercancel', drop);
    }, LANE_HOLD_MS);
    head.addEventListener('pointermove', stopWaiting);
    head.addEventListener('pointerup', stopWaiting);
    head.addEventListener('pointercancel', stopWaiting);
  });
}

/**
 * A row lifted: gold across its width, its header tilted and following the
 * pointer, a gold glow in the gap it would land in. `move(y)` follows the
 * pointer, `drop(keep)` puts it down, moving the lane when `keep`.
 */
function liftLane(head, row, type, lane, y0) {
  const rows = [...timelineStack.querySelectorAll('.layer-row--' + type)];
  const from = rows.indexOf(row);
  const glow = document.createElement('div');
  glow.className = 'lane-drop-glow';
  glow.hidden = true;
  document.body.appendChild(glow);
  row.classList.add('layer-row--lifted');
  head.classList.add('layer-head--lifted');
  document.body.classList.add('lane-lifting');
  let to = from;
  const place = (y) => {
    head.style.transform = 'translateY(' + (y - y0) + 'px) rotate(' + LANE_TILT_DEG + 'deg)';
    // The gap the pointer is nearest: before the first row whose middle it is
    // above, or after the last.
    let gap = rows.length;
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) {
        gap = i;
        break;
      }
    }
    to = gap > from ? gap - 1 : gap;
    glow.hidden = to === from;
    if (glow.hidden) return;
    const stack = timelineStack.getBoundingClientRect();
    const edge = gap < rows.length
      ? rows[gap].getBoundingClientRect().top
      : rows[rows.length - 1].getBoundingClientRect().bottom;
    glow.style.left = stack.left + 'px';
    glow.style.width = stack.width + 'px';
    glow.style.top = edge + 'px';
  };
  place(y0);
  return {
    move: place,
    drop(keep) {
      glow.remove();
      head.style.transform = '';
      row.classList.remove('layer-row--lifted');
      head.classList.remove('layer-head--lifted');
      document.body.classList.remove('lane-lifting');
      if (!keep || to === from || from < 0) return;
      const next = timelineModel.moveLane(layers, type, lane, to, rowsOf(type));
      if (next === layers) return;
      setLayers(next);
      commitHistory();
    },
  };
}

/**
 * One clip on a lane's track: the clip itself, and beside it in the track the
 * alpha line and its bar, which V2.5 moved out of the clip so the bar could
 * straddle its edges. All three carry the layer's id, because a track holds
 * several of each now and that id is how each finds its own.
 */
function buildLayerClip(track, layer) {
  const marker = groupMarker(layer.groupId);
  const clip = document.createElement('div');
  clip.className = 'layer-clip';
  clip.dataset.layerId = layer.id;
  // V4.3. A piece of a join is drawn as part of one clip: no edge or fade
  // handle at a seam, only the join's two outer ends have them.
  const joinPlace = timelineModel.joinPlace(layers, layer);
  if (joinPlace) clip.classList.add('layer-clip--joined', 'layer-clip--join-' + joinPlace);
  const seamAt = (side) => (side === 'start' || side === 'in'
    ? joinPlace === 'mid' || joinPlace === 'last'
    : joinPlace === 'mid' || joinPlace === 'first');
  // V5.5.2. Off by its own box or by another row's Solo.
  if (!layerOn(layer)) clip.classList.add('layer-clip--off');
  if (layerIsSelected(layer.id)) clip.classList.add('layer-clip--selected');
  // Step 17. The file's own name with its extension. This was layer.src, the
  // whole path, which is longer than a tooltip usefully is; layer.name is not
  // it either, because a download's title arrives there instead of a filename.
  clip.title = (layer.src || '').split(/[\\/]/).pop();
  // V5.8. And which of the file's sound tracks, where it is not the first.
  if (layer.type === 'audio' && timelineModel.audioStreamOf(layer)) {
    clip.title += ', ' + t('Sound track {n}', { n: timelineModel.audioStreamOf(layer) + 1 });
  }
  // V3. A generated layer has no file to be named after, so it is named after
  // what it shows.
  if (layer.kind === 'gen') clip.title = genLabel(layer);
  // The thumbnails or the waveform, on a canvas only as wide as the part of the
  // clip that is actually on screen. Sizing it to the whole clip would ask for
  // a 260000px canvas at full zoom on a ten minute layer.
  const art = document.createElement('canvas');
  art.className = 'layer-clip__art';
  clip.appendChild(art);
  // V3.3. The keyframes' own strip along the bottom of a picture clip, the
  // user's: "shorten the height of videos by 10%, make that bottom 10% black and
  // show the keyframes in that sub-bar", and then "only show the vertical
  // keyframe layer zone once a keyframe is added. Else just show the normal
  // track at its 100% height". Sized in positionLayerClips; it takes no
  // presses, so the clip under it still drags and trims.
  if (hasKeyStrip(layer)) {
    const strip = document.createElement('div');
    strip.className = 'layer-clip__keys';
    clip.appendChild(strip);
  }
  // The grips, over the art. Their width is set in
  // positionLayerClips, which is the only place that knows how wide the clip
  // has ended up on screen.
  for (const side of ['start', 'end']) {
    if (seamAt(side)) continue;
    const handle = document.createElement('div');
    handle.className = 'layer-clip__edge layer-clip__edge--' + side;
    handle.dataset.edge = side;
    // Two calls rather than one with a choice inside t(, for the checker.
    // V5.7. Nor does it name the speed where Ctrl is not the speed.
    handle.title = timelineModel.isStill(layer) || !modeAllows('speed')
      ? t('Drag to trim this edge')
      : t('Drag to trim this edge, hold Ctrl to change the speed instead');
    clip.appendChild(handle);
  }

  // The group marker and the crop control, at the top right of the clip. Last,
  // so they take a press before the end grip does; placeClipMarks then insets
  // them by the grip's width so the two never actually overlap.
  //
  // Step 17 moved them from the middle of the clip's end to its top corner.
  // They stay the clip's, not the row's: they say something about this layer's
  // media and they belong where that media is.
  const marks = document.createElement('div');
  marks.className = 'layer-clip__marks';
  if (marker) {
    // One control, not a marker beside an Ungroup button. It says which group
    // the clip is in and breaking that group is the only thing there is to do
    // about it. A stray press is a normal undo step, which is what makes one
    // control safe enough to be worth the room.
    const mark = makeClipMark('clip-mark--group', marker.shape,
      t('Grouped with its sound, click to ungroup'), () => {
        setLayers(timelineModel.ungroup(layers, layer.groupId));
        commitHistory();
      });
    mark.style.color = marker.colour;
    marks.appendChild(mark);
  }
  // V3. A generated layer has the cogwheel instead, the one from Settings,
  // since there is nothing in it to crop: its picture is the frame. The user,
  // for text: "a cogwheel button on the right, use the one from settings".
  if (layer.kind === 'gen') {
    const cog = makeClipMark('clip-mark--gen', '', genKind(layer.gen).settingsTitle(), () => {
        selectLayer(layer.id);
        openGenSettings(layer.id, false);
      });
    const icon = document.createElement('img');
    icon.className = 'clip-mark__icon';
    icon.src = '../images/settings.png';
    icon.alt = '';
    cog.appendChild(icon);
    // V5.7. Only where texts, shapes and bars are edited.
    if (modeAllows('genMedia')) marks.appendChild(cog);
  } else if (layer.type === 'video') {
    // V5.0. The user: "Let each track have the effects.png left of its
    // settings.png. If VFX are applied, let it be green instead of white
    // too." On the tracks that can have VFX, a picture of a file; it opens
    // the VFX window, as the right click's Add VFX or Edit VFX does.
    const vfx = makeClipMark('clip-mark--vfx', '', t('VFX'), () => {
      selectLayer(layer.id);
      openVfx(layer.id);
    });
    const spark = document.createElement('img');
    spark.className = 'clip-mark__icon';
    spark.src = '../images/effects.png';
    spark.alt = '';
    vfx.appendChild(spark);
    vfx.classList.toggle('clip-mark--on', timelineModel.vfxList(layer).length > 0);
    // V5.7. Only where there are VFX to open.
    if (modeAllows('vfx')) marks.appendChild(vfx);
    // Video only: there is nothing to crop out of a waveform.
    // V3.6.2. The user: the crop button becomes "a cogwheel with hover text
    // Crop and Mask", opening the one window that has both.
    const crop = makeClipMark('clip-mark--crop', '', t('Crop and Mask'), () => {
      selectLayer(layer.id);
      openCrop(layer.id);
    });
    const icon = document.createElement('img');
    icon.className = 'clip-mark__icon';
    icon.src = '../images/settings.png';
    icon.alt = '';
    crop.appendChild(icon);
    // Lit when this layer is actually cropped, so the row says so without
    // anything having to be opened to find out.
    // V3.3. Or any of its keyframes is, since those are its crop now.
    // V3.6.2. Or it has a mask.
    crop.classList.toggle('clip-mark--on', !!layer.mask || (timelineModel.keyframesFor(layer).length
      ? timelineModel.keyframesFor(layer).some((k) => !!k.crop)
      : !!layer.crop));
    marks.appendChild(crop);
    // There was a second mark here for the Render Position tab, added in 21a so
    // each layer could be opened straight onto it. Removed on 2026-09-23: the
    // popup already has the tab, and a mark whose only job is to open the same
    // popup one click further along is a second door into one room.
  }
  if (marks.childElementCount) clip.appendChild(marks);

  // V2.2. The fade handles, one in each top corner, and the line each drag
  // leaves behind. On every clip and not only video ones: a fade is a property
  // of a layer, and an audio layer fades by its volume exactly as a video one
  // fades by its alpha. composer.js has written both since 22a-1.
  //
  // Last, so a press lands on them rather than on the grip or the marks under
  // them. They bind their own drag and stop the event there, which is what
  // keeps bindClipDrag from reading the same press as a move.
  for (const which of ['in', 'out']) {
    if (seamAt(which)) continue;
    const dot = document.createElement('div');
    dot.className = 'clip-fade-dot clip-fade-dot--' + which;
    dot.dataset.fade = which;
    dot.textContent = '°';
    // Two calls rather than one with a ternary inside t(, for the reason
    // spelled out over setProjectError: the checker sees a literal after t(
    // and nothing else.
    // V5.7. Four calls for the same reason: without the curves and the
    // transitions the right click has nothing to open (openFadeMenu).
    if (modeAllows('fadeCurves') || (layer.type === 'video' && modeAllows('transitions'))) {
      dot.title = which === 'in'
        ? t('Drag right to fade this layer in. Right click for the curve.')
        : t('Drag left to fade this layer out. Right click for the curve.');
    } else {
      dot.title = which === 'in'
        ? t('Drag right to fade this layer in.')
        : t('Drag left to fade this layer out.');
    }
    clip.appendChild(dot);
    // From nothing: a press on the handle starts the fade at zero and grows it
    // with the pointer, which is the gesture as described.
    bindFadeDrag(dot, layer.id, which, true);
    // V3.8.1. And a right click on it chooses the fade's shape.
    bindFadeMenu(dot, layer.id, which);

    const line = document.createElement('div');
    line.className = 'clip-fade-line clip-fade-line--' + which;
    line.dataset.fadeLine = which;
    line.hidden = true;
    clip.appendChild(line);
    // From where it stands, so moving a fade that exists does not throw it away
    // and redraw it from the corner.
    bindFadeDrag(line, layer.id, which, false);
    bindFadeMenu(line, layer.id, which);

    // V4.10. The user: "If a transition is applied, show a icon-button in the
    // center of the fade-in/out or overlap so the transition window can be
    // opened again by clicking it". Shown and placed by placeFadeGrips; a
    // press on it is its own and not the clip's, like the other marks.
    if (layer.type === 'video' && modeAllows('transitions')) {
      const mark = document.createElement('button');
      mark.className = 'clip-transition-mark';
      mark.dataset.transition = which;
      mark.hidden = true;
      mark.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      mark.addEventListener('click', (evt) => {
        evt.stopPropagation();
        openTransition(layer.id, which);
      });
      bindFadeMenu(mark, layer.id, which);
      clip.appendChild(mark);
    }
  }

  // V4.11. The user: "A speed-changed track permanently gets the "Speed x1.0"
  // with background in its center with a thin wiggly white line extending
  // towards its borders. Right-clicking the center-text with background resets
  // the playback speed and length to default". On every clip that has a clock;
  // shown and placed by placeSpeedMark while the speed is not 1, or while its
  // edge is being dragged with Ctrl. A press on the figure is the clip's own,
  // so the clip still drags by it.
  if (!timelineModel.isStill(layer)) {
    const line = document.createElement('div');
    line.className = 'clip-speed-line';
    line.hidden = true;
    clip.appendChild(line);
    const figure = document.createElement('div');
    figure.className = 'clip-speed';
    figure.hidden = true;
    figure.title = t('Right click to play this track at its own speed again');
    figure.addEventListener('contextmenu', (evt) => {
      evt.preventDefault();
      // Not on to the timeline's own right click, which opens the clip menu.
      evt.stopPropagation();
      if (busy || !timelineDriving()) return;
      closeClipMenu();
      const next = timelineModel.resetSpeed(layers, layer.id);
      if (next === layers) return;
      selectLayer(layer.id);
      setLayers(next);
      commitHistory();
    });
    clip.appendChild(figure);
  }

  bindClipDrag(clip, layer.id);
  track.appendChild(clip);

  // V3.3. The keyframes, in the track beside the clip like the alpha bar, so
  // a diamond can reach past the strip above and below without the clip's
  // edge cutting it off.
  buildClipKeyframes(track, layer);

  // V2.4. The maximum alpha: a line across the clip at the height it is set to,
  // and a bar to take hold of. Video only, unlike the fades: alpha is a thing
  // about a picture, and an audio layer already has its volume in the row's
  // head, where it has been since Step 10.
  //
  // Two elements rather than one, because they are two different things. The
  // line is the readout and runs the width of the clip, so it must not take a
  // press or the clip could no longer be dragged by its own body. The bar is
  // the control and is the only thing here a pointer reaches.
  //
  // V2.5 puts them in the track beside the clip rather than inside it, so the
  // bar can straddle the clip's top and bottom edges instead of being cut off
  // by them. After the clip, so both are drawn over it.
  if (layer.type === 'video') {
    const line = document.createElement('div');
    line.className = 'clip-alpha-line';
    line.dataset.layerId = layer.id;
    track.appendChild(line);

    const grip = document.createElement('div');
    grip.className = 'clip-alpha-grip';
    grip.dataset.layerId = layer.id;
    track.appendChild(grip);
    bindAlphaDrag(grip, layer.id);
  }
}

// ---- moving and trimming a clip ----
//
// Step 9. Three gestures on one element: slide the clip along the timeline, or
// pull either edge in and out.
//
// The model does every piece of clamping, which is what Step 1 being a pure
// module bought. moveLayer will not go below zero, trimLayer will not run past
// the source or shrink a clip away to nothing, and both round, so nothing here
// has to know those rules or worry about drift.
//
// Trimming is non-destructive in the literal sense: the source file is never
// touched and the layer only records how much of it to show, so an edge pulled
// all the way in can always be pulled back out to where it started.

// How wide an edge grip is at most. Seven pixels is about the least a hand
// reliably lands on, and it is what the timeline's trim markers already use.
const CLIP_EDGE_GRAB = 7;

/**
 * V2.9 item 1. The row of the clip's own kind under the pointer, when it is not
 * the row the clip is on: "if there are 2 video tracks and i click to drag on
 * video 2 but move the mouse upwards to video 1, show a green box like drag
 * and drop area on video 1 layer".
 *
 * An empty row that was asked for is a target too, and is how a clip is moved
 * onto a row of its own: add one, then drag the clip into it. Rows of the other
 * kind are not, since a picture has nowhere to be drawn on an audio row.
 */
function laneTargetAt(type, fromLane, clientY) {
  for (const row of timelineStack.querySelectorAll('.layer-row--' + type + '[data-lane]')) {
    const b = row.getBoundingClientRect();
    if (clientY < b.top || clientY >= b.bottom) continue;
    const track = row.querySelector('.layer-track');
    if (!track) return null;
    const lane = Number(row.dataset.lane);
    // V5.5.2. A locked row takes nothing: the clip stays on its own.
    if (lane === fromLane || timelineModel.laneLocked(layers, type, lane)) return null;
    return { lane, track };
  }
  return null;
}

/**
 * The green box on the target row, the length of the clip, at the start the
 * horizontal half of the drag has already worked out. That is where the
 * user's "same distance from track-start to mouse click" comes from without
 * any sum of its own: the drag has carried the second the press landed on
 * since Step 9, not the pointer's position, so the box lands under the
 * pointer exactly where the clip would.
 *
 * Open ended because the track clips it: "let it open-end if it goes beyond
 * current timeline scale to the right". The clip being moved is dimmed while
 * the box is shown, so there is one place it looks as if it is going.
 */
function placeLaneGhost(drag, clip, layer) {
  const target = drag.target;
  if (!target) {
    if (drag.ghost) drag.ghost.remove();
    drag.ghost = null;
    clip.classList.remove('layer-clip--leaving');
    return;
  }
  if (!drag.ghost || drag.ghost.parentElement !== target.track) {
    if (drag.ghost) drag.ghost.remove();
    drag.ghost = document.createElement('div');
    drag.ghost.className = 'layer-drop-ghost';
    target.track.appendChild(drag.ghost);
  }
  const x0 = timelineView.timeToX(tlView, layer.start);
  const x1 = timelineView.timeToX(tlView, timelineModel.endOf(layer));
  drag.ghost.style.left = x0 + 'px';
  drag.ghost.style.width = Math.max(2, x1 - x0) + 'px';
  clip.classList.add('layer-clip--leaving');
}

// V2.9.1 item 4. How near a clip's end has to be drawn to a neighbour's before
// the two meet: "Let the end/start of tracks on the same layer snap together
// perfectly if they are only a few pixel apart when dragged". The same reach as
// FADE_SNAP_PX, and in pixels for the same reason: it is the gap on screen
// being aimed at. A number of its own rather than that name, which is declared
// further down the file and is not there yet when this line runs.
const CLIP_SNAP_PX = 5;

/**
 * Every line a dragged fade or trimmed edge can land on: the playhead, and the
 * start, the end and the two fade lines of every other clip on any row. Its
 * own group is left out, its sound starting, ending and fading where the
 * picture does, so its lines are the clip's own.
 *
 * V2.9.1, and the additions sent after it: "while trimming/extending a track
 * make it snap to fade in/out and start/end of other layers tracks", and "Let
 * fade sliders also snap to other layers tracks fade sliders". A fade line is
 * only offered while there is a fade, since a fade of nothing stands on the
 * clip's own edge, which is offered already.
 */
function snapLines(layer) {
  // V4.3. Its join is its own too, every piece and its group.
  const own = new Set(timelineModel.linkedOf(layers, layer.id).map((l) => l.id));
  // V3.8.2. Clips moving together with it are not neighbours to snap to.
  if (selectedLayerIds.has(layer.id)) {
    for (const id of selectedLayerIds) {
      for (const m of timelineModel.linkedOf(layers, id)) own.add(m.id);
    }
  }
  const lines = [{ at: compositeAt, layerId: null, part: 'playhead' }];
  // V5.5. And the timeline's markers, which are there to be cut and placed on.
  for (const m of projectMarkers) lines.push({ at: m.t, layerId: null, part: 'marker', markerId: m.id });
  for (const l of layers) {
    if (own.has(l.id)) continue;
    const end = timelineModel.endOf(l);
    const fades = timelineModel.fadesOf(l);
    lines.push({ at: l.start, layerId: l.id, part: 'start' });
    lines.push({ at: end, layerId: l.id, part: 'end' });
    if (fades.in > 0) lines.push({ at: l.start + fades.in, layerId: l.id, part: 'in' });
    if (fades.out > 0) lines.push({ at: end - fades.out, layerId: l.id, part: 'out' });
  }
  return lines;
}

/** The element on screen that stands for a snap line. */
function snapLineElement(line) {
  if (!line) return null;
  if (line.part === 'playhead') return timelinePlayhead;
  if (line.part === 'marker') return markerElement(line.markerId);
  const clip = timelineStack.querySelector('.layer-clip[data-layer-id="' + line.layerId + '"]');
  if (!clip) return null;
  return line.part === 'start' || line.part === 'end'
    ? clip.querySelector('.layer-clip__edge--' + line.part)
    : clip.querySelector('.clip-fade-line--' + line.part);
}

// "When fade or trim sliders snap by the few pixels, highlight the current
// dragged fade/trim slider and the one of the track it snapped to in green
// until it gets moved further or let go." A class on the two elements rather
// than anything drawn, so it goes with them and asks nothing of the canvas.
// Taken off and put back on each move, which is what makes it end the moment
// the pull is broken.
let snapLit = [];

function lightSnap(elements) {
  const next = elements.filter(Boolean);
  for (const e of snapLit) if (!next.includes(e)) e.classList.remove('snap-lit');
  for (const e of next) e.classList.add('snap-lit');
  snapLit = next;
}

/**
 * The value a clip drag is asking for, pulled onto a neighbour's edge when one
 * of the clip's own is within reach of it.
 *
 * The neighbours are the clips on the row the clip is on, or on the row it is
 * being carried to, since that is where it will land. A move carries both of
 * the clip's ends, so either can meet something; a trim carries the one edge.
 * Its own group is left out: those are on another row by kind anyway, and the
 * one thing they must never do is pull the clip onto itself.
 */
//
// Hands back the value, the line it landed on or null for none, and which of
// the clip's own ends met it.
//
// Both reach every row since the additions after V2.9.1. A trimmed or extended
// edge lands on any of snapLines', the playhead included: "Same as for fade
// in/out". A moved clip lands either of its ends on the other clips' starts,
// ends and fade lines: "When moving tracks across the timeline, let it snap to
// other layers tracks start/end and fade in/out sliders with highlights as
// well". Not on the playhead, which that did not ask for. `lane` is no longer
// needed to find the neighbours, since every row is searched, and is kept so
// the caller reads the same as before.
function snapClipValue(layer, edge, value, lane) {
  const lines = edge
    ? snapLines(layer)
    : snapLines(layer).filter((line) => line.part !== 'playhead');
  const offsets = edge ? [0] : [0, layer.duration];
  let best = null;
  let hit = null;
  let side = null;
  for (const line of lines) {
    for (const off of offsets) {
      const gap = line.at - (value + off);
      if (Math.abs(gap) * tlView.scale > CLIP_SNAP_PX) continue;
      if (best === null || Math.abs(gap) < Math.abs(best)) {
        best = gap;
        hit = line;
        side = edge || (off === 0 ? 'start' : 'end');
      }
    }
  }
  return best === null
    ? { value, line: null, side: null }
    : { value: value + best, line: hit, side };
}

// V3.4. How long a press on a clip may last and still be a click that moves
// the playhead. Longer is a hold, which leaves the playhead where it is.
const CLIP_CLICK_MS = 250;

function bindClipDrag(clip, layerId) {
  clip.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0 || busy) return;
    const layer = timelineModel.layerById(layers, layerId);
    // V5.5.2. A clip on a locked row takes no press (the stylesheet passes
    // it to the track under it, which moves the playhead).
    if (!layer || layer.locked) return;
    // The stage underneath would scrub, and the row above would select on the
    // way past. Selecting here instead means the press does one thing.
    evt.stopPropagation();
    evt.preventDefault();
    const grip = evt.target.closest && evt.target.closest('.layer-clip__edge');
    const edge = grip ? grip.dataset.edge : null;
    // V5.5.2. Alt held at the press: on the clip a slip (and with Ctrl a
    // slide), on an edge where another clip meets it a roll of that cut. An
    // edge that meets nothing is trimmed as ever. Read once, at the press.
    // V5.7. Only where slip, slide and roll are shown; elsewhere Alt is
    // nothing and the press is the plain move or trim.
    const altEdit = evt.altKey && modeAllows('slipSlideRoll');
    const rollWith = altEdit && edge ? timelineModel.cutNeighbour(layers, layerId, edge) : null;
    const altMode = (ev) => {
      if (!altEdit) return null;
      if (edge) return rollWith ? 'roll' : null;
      return ev.ctrlKey ? 'slide' : 'slip';
    };
    // The two sides of a rolled cut.
    const rollLeft = rollWith ? (edge === 'end' ? layerId : rollWith.id) : null;
    const rollRight = rollWith ? (edge === 'end' ? rollWith.id : layerId) : null;
    const rangeOf = (mode, list) => {
      if (mode === 'slip') return timelineModel.slipGroupRange(list, layerId);
      if (mode === 'slide') return timelineModel.slideRange(list, layerId);
      return timelineModel.rollRange(list, rollLeft, rollRight);
    };
    // V3.8.2. Shift and click chooses clips one by one and moves nothing.
    if (evt.shiftKey && !edge && !altEdit) {
      toggleLayerSelection(layerId);
      return;
    }
    // A press on one of several chosen clips keeps them, so they can all be
    // carried; they are narrowed to it only if the press turns out to be a click.
    const together = !edge && !altEdit && selectedLayerIds.has(layerId);
    if (together) {
      if (selectedLayerId !== layerId) {
        selectedLayerId = layerId;
        paintLayerSelection();
        paintKeyframeSelection();
        updateCropBtn();
      }
    } else {
      selectLayer(layerId);
    }
    // What the gesture is dragging: the clip's position, or the edge's own
    // place on the timeline.
    const valueOf = (l) => (edge === 'end' ? timelineModel.endOf(l) : l.start);
    // V4.11. The user: "When holding ctrl before or while dragging a tracks
    // edge it doesnt cut/extend a tracks length, but shorten (speeds up) or
    // extends (slows down) playback of the track". So on the edge of a clip
    // that has a clock Ctrl is the speed, where everywhere else it is still
    // the hundred times finer drag; Shift stays the ten times finer one. A
    // still has no speed, and its edge with Ctrl is trimmed finely as before.
    // V5.7. And where the speed is not shown either, every edge is.
    const stretchy = !!edge && !timelineModel.isStill(layer) && modeAllows('speed');
    const modeOf = (ev) => altMode(ev) || (stretchy && ev.ctrlKey ? 'speed' : 'trim');
    // V5.5.2. In a slip, a slide or a roll Ctrl is the slide, so only Shift
    // makes it finer.
    const factorOf = (ev) => {
      if (altMode(ev)) return ev.shiftKey ? FINE_SHIFT : 1.0;
      return stretchy && ev.ctrlKey ? (ev.shiftKey ? FINE_SHIFT : 1.0) : modifierFactor(ev);
    };
    const altEditing = (mode) => mode === 'slip' || mode === 'slide' || mode === 'roll';

    const rect = timelineLane.getBoundingClientRect();
    // The fit is frozen for the duration of the drag. A layer dragged
    // rightwards on a fitted view makes the project longer, which would rescale
    // the ruler under the drag and leave the clip forever chasing the cursor.
    // noteTimelineFit on release works out whether it is the fitted view again.
    tlFitted = false;
    const drag = {
      anchorX: evt.clientX,
      anchorY: evt.clientY,
      // V3.4. When it went down, for telling a quick click from a hold.
      pressedAt: performance.now(),
      anchorValue: valueOf(layer),
      factor: factorOf(evt),
      // V4.11. 'speed' while Ctrl is held on an edge, 'trim' otherwise.
      mode: modeOf(evt),
      // Where the pointer last was, for a key pressed while it holds still.
      at: { x: evt.clientX, y: evt.clientY },
      moved: false,
      // V2.9. The row a move is aimed at, and the box drawn on it. A trim
      // never has one: an edge belongs to the row its clip is on.
      target: null,
      ghost: null,
      // V5.5.2. A slip, slide or roll is counted from the list as it was when
      // it began (`base`), by `shift` seconds, inside `range`.
      base: layers,
      range: null,
      shift: 0,
    };
    if (altEditing(drag.mode)) {
      drag.anchorValue = 0;
      drag.range = rangeOf(drag.mode, layers);
    }
    clip.classList.add('layer-clip--dragging');
    document.body.classList.add(edge ? 'layer-trimming' : 'layer-dragging');
    setDragHint(drag.factor);

    // Written straight into the list without setLayers, for the same reason the
    // volume slider is: setLayers rebuilds the rows, which would destroy the
    // very clip the pointer is captured on. The commit happens on release.
    // Step 14. A grouped clip drags its whole group, which for the common case
    // is a picture and its own sound. moveGroup and trimGroup fall through to
    // the single-layer versions when there is no group, so there is one path
    // here rather than two.
    // V4.11. The speed beside the pointer and in the middle of the clip
    // while Ctrl is held: "show a text right next to the mouse and in the
    // center of the track with a background while dragging "Speed: x1.0",
    // changing to the actualy values".
    const showSpeed = () => {
      const now = timelineModel.layerById(layers, layerId);
      if (drag.mode !== 'speed' || !now) {
        hideSpeedTip();
        return;
      }
      showSpeedTip(drag.at.x, drag.at.y, timelineModel.speedOf(now));
    };
    const apply = (value) => {
      // V5.5.2.
      if (altEditing(drag.mode)) {
        drag.shift = Math.min(drag.range.hi, Math.max(drag.range.lo, value));
        if (drag.mode === 'slip') layers = timelineModel.slipGroup(drag.base, layerId, drag.shift);
        else if (drag.mode === 'slide') layers = timelineModel.slideGroup(drag.base, layerId, drag.shift);
        else layers = timelineModel.rollCut(drag.base, rollLeft, rollRight, drag.shift);
        drawTimeline();
        updatePlayhead();
        showEditTip(drag.at.x, drag.at.y, drag.mode, drag.shift);
        // The picture under the playhead follows, which is how a slip is
        // aimed. Not while playing, which moves the picture on by itself.
        if (!compositePlaying) seekComposite(compositeAt);
        return;
      }
      layers = edge
        ? (drag.mode === 'speed'
          ? timelineModel.stretchGroup(layers, layerId, edge, value)
          : timelineModel.trimGroup(layers, layerId, edge, value))
        : (together
          ? timelineModel.moveSet(layers, [...selectedLayerIds], layerId, value)
          : timelineModel.moveGroup(layers, layerId, value));
      drawTimeline();
      updatePlayhead();
    };

    const onMove = (ev) => {
      drag.at = { x: ev.clientX, y: ev.clientY };
      if (!drag.moved) {
        // Either way counts now that a clip can be carried up or down as well.
        const far = Math.max(Math.abs(ev.clientX - drag.anchorX),
          edge ? 0 : Math.abs(ev.clientY - drag.anchorY));
        if (far < TIMELINE_DRAG_SLOP) {
          // Not a drag yet, but Ctrl may have gone down or up meanwhile.
          const was = drag.mode;
          drag.mode = modeOf(ev);
          // V5.5.2. A slip that became a slide before it moved is measured
          // as a slide.
          if (altEditing(drag.mode) && drag.mode !== was) drag.range = rangeOf(drag.mode, layers);
          drag.factor = factorOf(ev);
          speedDragIds = drag.mode === 'speed'
            ? new Set(timelineModel.groupOf(layers, layerId).map((l) => l.id))
            : new Set();
          showSpeed();
          drawTimeline();
          return;
        }
        drag.moved = true;
      }
      const factor = factorOf(ev);
      const mode = modeOf(ev);
      if (factor !== drag.factor || mode !== drag.mode) {
        // Re-anchored on the layer as it stands now, so the new rate carries on
        // from where the clip is rather than jumping. Read back from the model
        // rather than tracked, because the model may have clamped the last move.
        const now = timelineModel.layerById(layers, layerId);
        if (!now) return;
        drag.anchorX = ev.clientX;
        if (altEditing(mode) && mode !== drag.mode) {
          // V5.5.2. From a slip to a slide or back: the one so far is kept and
          // the other counted on from it.
          drag.base = layers;
          drag.range = rangeOf(mode, layers);
          drag.anchorValue = 0;
          drag.shift = 0;
        } else {
          drag.anchorValue = altEditing(mode) ? drag.shift : valueOf(now);
        }
        drag.factor = factor;
        drag.mode = mode;
        setDragHint(factor);
      }
      // Seconds per pixel is the zoom, so a clip travels with the cursor at
      // whatever the view is showing rather than at some fixed rate.
      const delta = ((ev.clientX - drag.anchorX) / tlView.scale) * drag.factor;
      const here = timelineModel.layerById(layers, layerId);
      if (!here) return;
      // V5.5.2. A slip, a slide or a roll stays on its row and snaps to nothing.
      if (altEditing(drag.mode)) {
        apply(drag.anchorValue + delta);
        return;
      }
      // The row first, because the neighbours to snap to are the ones on the row
      // the clip will land on.
      if (!edge && !together) drag.target = laneTargetAt(here.type, here.lane, ev.clientY);
      const lane = drag.target ? drag.target.lane : here.lane;
      const snap = snapClipValue(here, edge, drag.anchorValue + delta, lane);
      // Before the redraw apply ends with, which is what writes it on the clip.
      if (drag.mode === 'speed') speedDragIds = new Set(timelineModel.groupOf(layers, layerId).map((l) => l.id));
      else speedDragIds = new Set();
      apply(snap.value);
      showSpeed();
      // Green on the end that met something and on what it met, while it is
      // held: the grip being dragged for a trim, and for a move whichever of
      // the clip's two ends it was.
      lightSnap(snap.line
        ? [clip.querySelector('.layer-clip__edge--' + snap.side), snapLineElement(snap.line)]
        : []);
      if (!edge && !together) {
        const now = timelineModel.layerById(layers, layerId);
        if (now) placeLaneGhost(drag, clip, now);
      }
    };
    // Ctrl pressed or let go while the pointer holds still changes what the
    // drag is doing at once, not at the next move.
    const onKey = (ev) => {
      if (ev.key !== 'Control' && ev.key !== 'Shift') return;
      onMove({ clientX: drag.at.x, clientY: drag.at.y, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey });
    };
    // V5.5.2. Ctrl turns a slip into a slide while the pointer holds still too.
    if (stretchy || altEdit) {
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('keyup', onKey, true);
      showSpeed();
      if (drag.mode === 'speed') {
        speedDragIds = new Set(timelineModel.groupOf(layers, layerId).map((l) => l.id));
        drawTimeline();
      }
    }
    const onUp = (ev) => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      hideSpeedTip();
      hideEditTip();
      speedDragIds = new Set();
      clip.classList.remove('layer-clip--dragging');
      document.body.classList.remove('layer-dragging', 'layer-trimming');
      lightSnap([]);
      setDragHint(1.0);
      noteTimelineFit(rect.width);
      // V2.9. The row and the start in one commit, so one undo takes back the
      // whole move. Only this clip changes row: its group went with it in time
      // and stays where it is in rows, which the user settled on 2026-09-25 and
      // asked for again in V2.9.1: "the sound should not follow into Audio 1
      // but stay on Audio 2". The row it leaves stays, empty if it was the only
      // clip there, for the reason a deleted clip's row does.
      const target = drag.target;
      drag.target = null;
      placeLaneGhost(drag, clip, null);
      if (drag.moved && target) {
        // V4.3. A joined clip goes to the row whole.
        for (const piece of timelineModel.joinOf(layers, layerId)) {
          layers = timelineModel.setLayer(layers, piece.id, { lane: target.lane });
        }
      }
      // The commit point, and so Step 12's undo snapshot. A press that never
      // moved changed nothing and does not rebuild the rows, let alone take a
      // step.
      if (drag.moved) {
        setLayers(layers);
        commitHistory();
      }
      // V3.4. The user: "A single fast click on a track should bring the
      // playhead right at that position". Empty track space already seeks on
      // the press; a clip takes the press to select and drag, so a quick
      // click that never became a drag seeks here, on its release. Not on a
      // trim edge, whose press means the edge.
      else {
        // V4.11. Ctrl held on an edge and let go without a move: the figure
        // shown meanwhile goes again.
        if (stretchy) drawTimeline();
        // V3.8.2. A click on one of several chosen clips narrows them to it.
        if (together) selectLayer(layerId);
        if (!edge && ev.type === 'pointerup' && performance.now() - drag.pressedAt <= CLIP_CLICK_MS) {
          seekTimeline(timelineView.xToTime(tlView, ev.clientX - rect.left));
        }
      }
    };
    beginDrag(clip, evt, onMove, onUp);
  });
}

// ---- V5.5.2. A slip, slide or roll, shown ----

let editTip = null;

/** How far, signed, in seconds to two places: +0.53, -1.20, 0.00. */
function signedSeconds(s) {
  const v = Math.round(s * 100) / 100;
  return (v > 0 ? '+' : '') + (v === 0 ? '0.00' : v.toFixed(2));
}

/** The figure beside the pointer while a clip is slipped, slid or rolled. */
function showEditTip(x, y, mode, shift) {
  if (!editTip) {
    editTip = document.createElement('div');
    editTip.className = 'edit-tip';
    document.body.appendChild(editTip);
  }
  const n = signedSeconds(shift);
  // One call each, so the checker sees the three literals.
  if (mode === 'slip') editTip.textContent = t('Slip: {n} s', { n });
  else if (mode === 'slide') editTip.textContent = t('Slide: {n} s', { n });
  else editTip.textContent = t('Roll: {n} s', { n });
  editTip.hidden = false;
  const w = editTip.offsetWidth;
  const h = editTip.offsetHeight;
  editTip.style.left = Math.max(4, Math.min(x + 14, window.innerWidth - w - 4)) + 'px';
  editTip.style.top = Math.max(4, Math.min(y + 16, window.innerHeight - h - 4)) + 'px';
}

function hideEditTip() {
  if (editTip) editTip.hidden = true;
}

// ---- V4.11. The speed of a clip, shown ----

// The clips whose edge is being dragged with Ctrl right now, which show their
// speed even at 1, and as the drag's readout rather than the standing one.
let speedDragIds = new Set();
let speedTip = null;

/**
 * A speed as it is written: one decimal where that says it, x1.0 or x2.5,
 * and two where it does not, x1.37, since an edge can be let go anywhere.
 */
function speedText(speed) {
  const r = Math.round(speed * 100) / 100;
  return Math.abs(r * 10 - Math.round(r * 10)) < 1e-9 ? r.toFixed(1) : r.toFixed(2);
}

/** The speed beside the pointer while an edge is dragged with Ctrl. */
function showSpeedTip(x, y, speed) {
  if (!speedTip) {
    speedTip = document.createElement('div');
    speedTip.className = 'speed-tip';
    document.body.appendChild(speedTip);
  }
  speedTip.textContent = t('Speed: x{n}', { n: speedText(speed) });
  speedTip.hidden = false;
  // Below and to the right of the pointer, and kept inside the window.
  const w = speedTip.offsetWidth;
  const h = speedTip.offsetHeight;
  speedTip.style.left = Math.max(4, Math.min(x + 14, window.innerWidth - w - 4)) + 'px';
  speedTip.style.top = Math.max(4, Math.min(y + 16, window.innerHeight - h - 4)) + 'px';
}

function hideSpeedTip() {
  if (speedTip) speedTip.hidden = true;
}

/**
 * The speed in the middle of a clip, with the wavy line through it: while the
 * clip plays at another speed than its own, and while its edge is dragged
 * with Ctrl. In the middle of the part of the clip that is on screen, like
 * the alpha bar, so a clip longer than the window still shows it.
 */
function placeSpeedMark(clip, layer, from, visible) {
  const figure = clip.querySelector('.clip-speed');
  const line = clip.querySelector('.clip-speed-line');
  if (!figure || !line) return;
  const speed = timelineModel.speedOf(layer);
  const live = speedDragIds.has(layer.id);
  const shown = (live || speed !== 1) && visible >= 76;
  figure.hidden = !shown;
  line.hidden = !shown;
  if (!shown) return;
  // Two calls, so the checker sees both literals.
  const text = live ? t('Speed: x{n}', { n: speedText(speed) }) : t('Speed x{n}', { n: speedText(speed) });
  if (figure.textContent !== text) figure.textContent = text;
  figure.style.left = (from + visible / 2) + 'px';
}

// How far the pointer moves before a press on a fade handle is a drag. Smaller
// than the clip's own slop: the handle does one thing, so there is no second
// meaning for a short movement to be mistaken for.
const FADE_DRAG_SLOP = 2;

// V2.6. How near the playhead a fade's end has to be drawn before it lands on
// it: "Make the fade in/out sliders snap to the current position slider within
// a few pixels range." Pixels rather than seconds, because a few pixels is a
// different number of seconds at every zoom, and what the user is aiming at is
// the line they can see.
const FADE_SNAP_PX = 5;

/**
 * A fade length, snapped to the playhead when the two would be drawn together.
 *
 * The length that would put this fade's inner end exactly on the playhead is
 * worked out first, and the gap between that and the length the pointer is
 * asking for is the gap between the two lines on screen, because both go
 * through the same scale. So the test is the distance the user can see.
 *
 * Nothing is clamped here. A playhead outside the clip gives a length outside
 * the clip, and fadeGroup already holds every fade inside its own layer, which
 * is where that rule lives and where it should stay.
 */
function snapFadeToPlayhead(layer, which, want) {
  // V2.9.1 item 6: "When dragging a fade in/out slider, make it snap to the
  // start/end of tracks in other layers if its only a few pixel away", and the
  // addition after it, to their fade lines too. So the playhead is one of
  // several lines the fade's inner end can land on, all of them snapLines',
  // and the nearest within reach wins. Hands back the length and the line it
  // landed on, or null for none, so the two can be lit.
  let best = want;
  let hit = null;
  let gap = FADE_SNAP_PX;
  for (const line of snapLines(layer)) {
    const span = which === 'in' ? line.at - layer.start : timelineModel.endOf(layer) - line.at;
    const off = Math.abs(span - want) * tlView.scale;
    if (off <= gap) {
      gap = off;
      best = span;
      hit = line;
    }
  }
  return { value: best, line: hit };
}

/**
 * Drag a fade, from the handle in the corner or from the line it left behind.
 *
 * Both gestures are the same sum with a different starting point, which is why
 * they share this: the handle starts at nothing and the line starts at whatever
 * the fade already is. Inward from its own end, so a fade in grows as the
 * pointer goes right and a fade out grows as it goes left, which is what the
 * user described from each corner.
 *
 * Written into `layers` directly during the drag, exactly as bindClipDrag does
 * and for the same reason: setLayers rebuilds the rows and would destroy the
 * element the pointer is captured on. The commit, and so the undo step, is on
 * release, which answers the other half of the request: fades are undoable.
 */
function bindFadeDrag(node, layerId, which, fromZero) {
  node.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0 || busy) return;
    const layer = timelineModel.layerById(layers, layerId);
    if (!layer) return;
    // Nothing else gets this press: not the clip's move, not the edge's trim,
    // not the row's selection, which is done here instead.
    evt.stopPropagation();
    evt.preventDefault();
    selectLayer(layerId);
    // The fit is frozen for the drag, the same as a trim: a fade does not
    // change the project's length, but committing on release goes through
    // noteTimelineFit either way and this keeps the two paths alike.
    tlFitted = false;
    const rect = timelineLane.getBoundingClientRect();
    const sign = which === 'in' ? 1 : -1;
    const drag = {
      x: evt.clientX,
      from: fromZero ? 0 : timelineModel.fadesOf(layer)[which],
      moved: false,
    };
    document.body.classList.add('layer-fading');

    const onMove = (ev) => {
      if (!drag.moved) {
        if (Math.abs(ev.clientX - drag.x) < FADE_DRAG_SLOP) return;
        drag.moved = true;
      }
      // Seconds per pixel is the zoom, so the line travels with the cursor at
      // whatever the view is showing. The model clamps it to the clip.
      const want = drag.from + ((ev.clientX - drag.x) / tlView.scale) * sign;
      const snap = snapFadeToPlayhead(layer, which, want);
      layers = timelineModel.fadeGroup(layers, layerId, which, snap.value);
      // The fade's own line is what stands at its end, whichever of the handle
      // or the line is being dragged, so that is the one lit.
      const mine = node.closest('.layer-clip');
      lightSnap(snap.line
        ? [mine && mine.querySelector('.clip-fade-line--' + which), snapLineElement(snap.line)]
        : []);
      drawTimeline();
      // The picture at the playhead is what the fade is for, so it is redrawn
      // as the ramp changes rather than only once the drag is over.
      drawComposite();
    };
    const onUp = (ev) => {
      document.body.classList.remove('layer-fading');
      lightSnap([]);
      noteTimelineFit(rect.width);
      if (drag.moved) {
        setLayers(layers);
        commitHistory();
      }
    };
    beginDrag(node, evt, onMove, onUp);
  });
}

// ---- V3.8.1. The shape of a fade ----
//
// "While hovering the Fade-in/out circle, right clicking should bring up a
// little box menu where you can select which type of fade you want to pick."
// Three rows of three, nine curves at most: "Clicking anywhere while the pop-up
// is opened or selecting one of the types closes the pop-up."
//
// The menu is the clip menu's own element and variable, so everything that
// already closes that one (a press outside it, Escape, the window losing focus,
// a resize, the wheel) closes this one as well, and only one of the two is ever
// open. Its order is timelineModel.FADE_CURVE_IDS, row by row.

/**
 * What each curve is called under its picture. Each name is a literal in a t()
 * call and not built, which is what the locale checker can see.
 */
function fadeCurveLabels() {
  return {
    linear: t('Linear'),
    quadIn: t('In Quad'),
    quadOut: t('Out Quad'),
    quadInOut: t('In-Out Quad'),
    cubicIn: t('In Cubic'),
    cubicOut: t('Out Cubic'),
    cubicInOut: t('In-Out Cubic'),
    quartInOut: t('In-Out Quart'),
    sineInOut: t('In-Out Sine'),
  };
}

// A picture of one curve, in the shape it has on this end of the clip: the
// same traceFadeRamp the clip itself is drawn with.
// V4.9. `doubled` is the fade of a transition between two overlapping clips:
// the curve and the same one the other way up, the crossing pair the clip is
// drawn with, since choosing it sets both.
function drawFadeCurveIcon(canvas, curve, out, on, doubled = false) {
  const ratio = window.devicePixelRatio || 1;
  const w = 40;
  const h = 24;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  ctx.strokeStyle = '#45454e';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  ctx.strokeStyle = on ? '#8fe0a4' : '#d2d2d8';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  traceFadeRamp(ctx, curve, doubled ? false : out, 4, w - 4, 4, h - 4);
  if (doubled) traceFadeRamp(ctx, curve, true, 4, w - 4, 4, h - 4);
  ctx.stroke();
}

/**
 * Open the curve menu for one end of a layer's fade, at the pointer.
 *
 * Chooses for the layer's whole group, as the fade length does, so a picture
 * and its own sound change shape together. The commit is the undo step.
 */
function openFadeMenu(evt, layerId, which) {
  // The same guards as the clip menu: not while busy, and only where the
  // timeline is what is driving.
  if (busy || !timelineDriving()) return;
  const layer = timelineModel.layerById(layers, layerId);
  if (!layer) return;
  // V5.7. The curves and the Transitions row are a tool each. In a mode that
  // shows neither there is no menu here, and the press goes on to the
  // timeline's own right click, the clip menu.
  const curves = modeAllows('fadeCurves');
  const transitions = layer.type === 'video' && modeAllows('transitions');
  if (!curves && !transitions) return;
  evt.preventDefault();
  // Not on to the timeline's own right click, which would open the clip menu
  // over this one.
  evt.stopPropagation();
  selectLayer(layerId);
  closeClipMenu();

  // V4.9. Where this end is part of a transition between two overlapping
  // clips, the curve is the transition's: each choice is drawn as the pair of
  // ramps it gives, and choosing it sets it on both clips.
  const cross = timelineModel.overlapOf(layers, layerId, which);
  const current = cross ? cross.curve : timelineModel.fadeCurvesOf(layer)[which];
  const labels = fadeCurveLabels();
  const menu = document.createElement('div');
  menu.className = 'clip-menu clip-menu--fade';
  menu.setAttribute('role', 'menu');
  for (const id of curves ? timelineModel.FADE_CURVE_IDS : []) {
    const b = document.createElement('button');
    b.className = 'clip-fade-choice' + (id === current ? ' clip-fade-choice--on' : '');
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', id === current ? 'true' : 'false');
    b.title = labels[id];
    const icon = document.createElement('canvas');
    drawFadeCurveIcon(icon, id, which === 'out', id === current, !!cross);
    const name = document.createElement('span');
    name.textContent = labels[id];
    b.append(icon, name);
    b.addEventListener('click', () => {
      // fadeCurveAcross hands back the list it was given when both ends
      // already have this curve, which is not a change and so not an undo
      // step. The ticked one can still be one: the other clip's end may not
      // have it yet.
      const next = timelineModel.fadeCurveAcross(layers, layerId, which, id);
      if (next === layers) return;
      setLayers(next);
      commitHistory();
    });
    menu.appendChild(b);
  }
  // V4.10. Under them, the row that opens the Transitions window on this end,
  // naming the transition in force. A picture's only: a sound has nothing to
  // wipe or slide.
  if (transitions) {
    const row = document.createElement('button');
    row.className = 'clip-menu__item clip-fade-transition';
    row.setAttribute('role', 'menuitem');
    const label = document.createElement('span');
    label.textContent = t('Transition');
    const now = document.createElement('span');
    now.textContent = transitionName(cross ? cross.transition : timelineModel.transitionsOf(layer)[which]);
    row.append(label, now);
    row.addEventListener('click', () => openTransition(layerId, which));
    menu.appendChild(row);
  }
  // Any click inside it closes it, the gaps between the choices included. A
  // choice has already acted by the time this runs.
  menu.addEventListener('click', closeClipMenu);
  menu.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    closeClipMenu();
  });
  document.body.appendChild(menu);

  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = Math.max(4, Math.min(evt.clientX, window.innerWidth - w - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(evt.clientY, window.innerHeight - h - 4)) + 'px';
  clipMenu = menu;
}

/** Right click on a fade's handle, or on the line it left, opens its curves. */
function bindFadeMenu(node, layerId, which) {
  node.addEventListener('contextmenu', (evt) => openFadeMenu(evt, layerId, which));
}

// How far the pointer moves before a press on the alpha bar is a drag. The
// same two pixels the fade handles use, on the other axis.
const ALPHA_DRAG_SLOP = 2;

/**
 * Drag the alpha bar up and down.
 *
 * The clip's own height is the scale, so a drag from the bottom of a clip to
 * the top is 0% to 100% whatever the rows have been set to. That is the same
 * arithmetic placeAlphaLine draws with, read backwards, which is what keeps the
 * bar under the pointer rather than near it.
 *
 * Written straight into `layers` during the drag and committed on release, for
 * the reason bindClipDrag and bindFadeDrag both are: setLayers rebuilds the
 * rows and would destroy the element the pointer is captured on. The commit is
 * also the undo step, so one drag is one Ctrl+Z.
 */
function bindAlphaDrag(node, layerId) {
  node.addEventListener('pointerdown', (evt) => {
    if (evt.button !== 0 || busy) return;
    const layer = timelineModel.layerById(layers, layerId);
    if (!layer) return;
    // Nothing else gets this press: not the clip's move, not a trim, not the
    // row's selection, which is done here instead.
    evt.stopPropagation();
    evt.preventDefault();
    selectLayer(layerId);
    // V2.5. The bar is the clip's sibling now, not its child, so the clip is
    // found through the track they share. The scale is the clip's border box
    // less one, which is alphaRow's, read backwards: the rectangle has that
    // many rows between its first and its last.
    const track = node.closest('.layer-track');
    const clip = track && track.querySelector('.layer-clip[data-layer-id="' + layerId + '"]');
    // V3.3. The picture's part of it, above the keyframe strip.
    const span = Math.max(1, clip ? clipPictureHeight(clip) - 1 : 1);
    const rect = timelineLane.getBoundingClientRect();
    const drag = { y: evt.clientY, from: timelineModel.alphaOf(layer), moved: false };
    document.body.classList.add('layer-alpha');

    const onMove = (ev) => {
      if (!drag.moved) {
        if (Math.abs(ev.clientY - drag.y) < ALPHA_DRAG_SLOP) return;
        drag.moved = true;
      }
      // Up is more, because the line's height is its value and a line that fell
      // as the hand rose would be a control that argues with its own readout.
      // The model clamps it to 0 and 1.
      layers = timelineModel.setAlpha(layers, layerId, drag.from + (drag.y - ev.clientY) / span);
      drawTimeline();
      // The picture at the playhead is the whole point of the control, so it is
      // redrawn as the bar moves rather than once the drag is over.
      drawComposite();
    };
    const onUp = (ev) => {
      document.body.classList.remove('layer-alpha');
      noteTimelineFit(rect.width);
      if (drag.moved) {
        setLayers(layers);
        commitHistory();
      }
    };
    beginDrag(node, evt, onMove, onUp);
  });
}

// ---- tracks that are not there yet, V2.8 item 5 ----
//
// renderLayerRows used to append one empty video row and one empty audio row
// every time it ran, so the rows were derived and always there. The user, on
// 2026-09-24: "Instead of having an 'Video 2 / Audio 2' or X layer prepared,
// simply put an 'Add a new Track' as title after the active/used layers".
//
// An empty row is therefore something asked for, which means it is state. It is
// deliberately **not** in `layers` and not in history: an empty row has nothing
// to save, nothing to undo and nothing to export.
//
// V2.9.1. The state is now how many rows of each kind are shown, rather than a
// list of empty ones kept after the full ones. Two things asked for at once
// made the change: "When a track gets deleted and the layer is empty now, do
// not auto-delete it", which means an empty row can sit between two full ones,
// and "Make empty layers right-clickable" and every other way into a row,
// which is simplest when an empty row is a lane like any other that happens to
// have nothing on it. So every row is lane 0 to rowsOf(type) - 1, full or not,
// and the count only ever grows by itself: renderLayerRows writes back what it
// drew, so a row that loses its last clip is still counted. It shrinks when a
// row's delete button is pressed, and it starts again from what the layers
// need when a project is opened or a step is undone.
let laneRows = { video: 0, audio: 0 };

// At least one of each kind, which is the user's amendment to V2.8 item 5:
// "Video 1 and Audio 1 should be default".
function rowsOf(type) {
  return Math.max(1, laneRows[type] || 0, timelineModel.laneCount(layers, type));
}

function resetLaneRows() {
  laneRows = { video: 0, audio: 0 };
}

function addEmptyRow(type) {
  laneRows[type] = rowsOf(type) + 1;
  renderLayerRows();
}

/**
 * A row's delete button, full or empty. The rows under it move up, which is the
 * one time lanes are renumbered.
 */
function deleteRow(type, lane) {
  // V3.8.2. A row holding grouped tracks asks first: their partners go with it
  // (Delete Group) or are left ungrouped (Delete Single).
  const members = layers.filter((l) => l.type === type && l.lane === lane);
  const grouped = members.filter((l) => timelineModel.groupOf(layers, l.id).length > 1);
  if (grouped.length) {
    const groupIds = [...new Set(grouped.map((l) => l.groupId))];
    const partners = layers.filter((l) => groupIds.includes(l.groupId) && !members.includes(l)).map((l) => l.id);
    confirmGroupedDelete(t('This layer contains grouped tracks.'),
      () => deleteRowNow(type, lane, [], groupIds),
      () => deleteRowNow(type, lane, partners, []));
    return;
  }
  deleteRowNow(type, lane, [], []);
}

/**
 * The row, and `alsoIds`, the tracks of other rows that were grouped with it;
 * or `disband`, the groups to dissolve in what is left.
 */
function deleteRowNow(type, lane, alsoIds, disband) {
  // V3.3. A row holding the track a crop window is open on asks first.
  const hit = !cropModal.hidden && layers.some((l) => l.id === cropLayerId && l.type === type && l.lane === lane);
  // V3.6.2. And one holding the track a media window is open on.
  const genHits = layers.filter((l) => genWindowOn(l.id) && l.type === type && l.lane === lane);
  const alsoHits = alsoIds.flatMap((id) => [!cropModal.hidden && cropLayerId === id && cropWindowConflict(), genWindowConflict(id)]);
  confirmPopoutConflict([hit && cropWindowConflict(), ...genHits.map((l) => genWindowConflict(l.id)), ...alsoHits], () => {
    laneRows[type] = rowsOf(type) - 1;
    let next = timelineModel.removeLane(layers, type, lane);
    for (const id of alsoIds) next = timelineModel.removeLayer(next, id);
    for (const g of disband) next = timelineModel.ungroup(next, g);
    setLayers(next);
    commitHistory();
  });
}

function buildEmptyRow(type, lane, removable) {
  const row = document.createElement('div');
  row.className = 'layer-row layer-row--' + type + ' layer-row--empty';
  row.dataset.type = type;
  row.dataset.lane = String(lane);

  const head = document.createElement('div');
  head.className = 'layer-head';
  bindLaneLift(head, row, type, lane);
  const top = document.createElement('div');
  top.className = 'layer-head__top';
  const name = document.createElement('div');
  name.className = 'layer-name';
  name.textContent = layerLabel(type, lane + 1);
  top.appendChild(name);
  // A row that was asked for has to be refusable as well, or one added by
  // mistake stays for the rest of the session with nothing to do about it. The
  // same button the real rows carry, doing the only thing there is to do to a
  // track with nothing in it.
  //
  // The last row of a kind has no button: one of each always stands ready, so
  // there is nothing to take back and a button would only put it straight
  // back on the next draw.
  if (removable) {
    top.appendChild(makeButton('layer-btn layer-btn--delete', '✕', t('Delete layer'),
      () => deleteRow(type, lane)));
  }
  head.appendChild(top);

  const track = document.createElement('div');
  track.className = 'layer-track';
  track.dataset.emptyType = type;
  track.dataset.type = type;
  track.dataset.lane = String(lane);
  const empty = document.createElement('div');
  empty.className = 'layer-empty';
  const text = document.createElement('span');
  text.textContent = type === 'audio' ? t('No Audio track') : t('No Video track');
  empty.appendChild(makeButton('', t('Open File'), '',
    () => openIntoLayer(type, null, lane)));
  empty.appendChild(text);
  track.appendChild(empty);

  row.appendChild(head);
  row.appendChild(track);
  return row;
}

/**
 * The block under the rows: a title, the two ways to make a track, a way to
 * open a file straight into one, and the words that say a file can simply be
 * dropped here.
 *
 * **It is also the drop zone advanced editing now depends on.** V2.6 took the
 * frame at the top out of the drop path on the argument that there is always an
 * empty layer row to drop onto; item 5 takes those rows away, so the argument
 * has to survive somewhere, and this is where. It is always present, whatever
 * the timeline holds.
 *
 * 'auto' rather than a type: a file dropped here becomes the kind of track the
 * file is, which is the same rule the frame at the top followed before V2.6.
 */
function buildAddRow() {
  const row = document.createElement('div');
  row.className = 'layer-add';

  const head = document.createElement('div');
  head.className = 'layer-add__head';
  head.textContent = t('Add a new Layer');
  row.appendChild(head);

  const body = document.createElement('div');
  body.className = 'layer-add__body';
  body.dataset.emptyType = 'auto';
  body.appendChild(makeButton('layer-add__btn', t('New Video Layer'), '',
    () => addEmptyRow('video')));
  body.appendChild(makeButton('layer-add__btn', t('New Audio Layer'), '',
    () => addEmptyRow('audio')));
  body.appendChild(makeButton('layer-add__btn', t('Open File'), '',
    () => openIntoLayer('auto', null, null)));
  const hint = document.createElement('span');
  hint.className = 'layer-add__hint';
  hint.textContent = t('or drag and drop any supported file here');
  body.appendChild(hint);
  row.appendChild(body);
  return row;
}

function renderLayerRows() {
  const stack = timelineStack;
  stack.replaceChildren();
  // Each kind's empty rows follow its real ones, so the video block and the
  // audio block stay whole, and the numbering carries on from the layers that
  // are already there.
  for (const type of ['video', 'audio']) {
    // V2.9. A row per lane, holding every clip on it. V2.9.1: and a row for
    // every lane with nothing on it, wherever it is, down to the number of rows
    // this kind has been showing. One row of each kind stands ready while there
    // is nothing of that kind at all, which is the user's amendment to V2.8
    // item 5: "Video 1 and Audio 1 should be default, but no auto-adding Video
    // 2 if Video 1 gets track loaded in it".
    const lanes = timelineModel.lanesOf(layers, type);
    const shown = rowsOf(type);
    for (let lane = 0; lane < shown; lane += 1) {
      const members = lanes[lane];
      stack.appendChild(members && members.length
        ? buildLaneRow(type, lane, members)
        : buildEmptyRow(type, lane, shown > 1));
    }
    laneRows[type] = shown;
  }
  stack.appendChild(buildAddRow());
  positionLayerClips();
}

/**
 * V4.12. A clip's own box: its height inside its border, where it starts in
 * its track, and its height with the border. All three come from the row the
 * clip is on (the stylesheet holds a clip 4px off the top and the bottom of
 * its track), so nothing positionLayerClips writes changes them.
 */
function clipBoxOf(clip) {
  return { inner: clip.clientHeight, top: clip.offsetTop, outer: clip.offsetHeight };
}

/** Every clip placed against the same view the ruler is drawn against. */
function positionLayerClips() {
  const trackW = timelineLane.clientWidth;
  // V2.9. Clip by clip rather than track by track, since a track holds several.
  const clips = [...timelineStack.querySelectorAll('.layer-clip[data-layer-id]')];
  // V4.12. Every clip measured first, and only then anything written. Read
  // where it was needed, after the styles of the clip before had been
  // written, each read made the browser lay the whole timeline out again:
  // three times a clip, over a list as long as the clips. Measured, an edit
  // with 120 clips on the timeline took 1.4 s, nearly all of it that, and
  // 64 ms read this way, every clip and part landing where it did.
  const boxes = clips.map(clipBoxOf);
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    const box = boxes[i];
    const layer = timelineModel.layerById(layers, clip.dataset.layerId);
    const track = clip.parentElement;
    if (!layer || !track) continue;
    const x0 = timelineView.timeToX(tlView, layer.start);
    const x1 = timelineView.timeToX(tlView, timelineModel.endOf(layer));
    const width = Math.max(2, x1 - x0);
    clip.style.left = x0 + 'px';
    clip.style.width = width + 'px';

    // A clip too narrow to spare two full grips gives each of them a third of
    // itself, so there is always a body left in the middle and a short clip can
    // still be moved rather than only trimmed.
    const gripW = Math.min(CLIP_EDGE_GRAB, Math.floor(width / 3));
    for (const handle of clip.querySelectorAll('.layer-clip__edge')) {
      handle.style.width = gripW + 'px';
    }

    // The canvas covers only the part of the clip inside the frame, placed at
    // its offset within the clip, so its width is bounded by the track however
    // far the view is zoomed in.
    const art = clip.querySelector('.layer-clip__art');
    if (!art) continue;
    const from = Math.max(0, -x0);
    const to = Math.min(width, trackW - x0);
    const visible = Math.max(0, to - from);
    art.style.left = from + 'px';
    art.style.width = visible + 'px';
    // V3.3. The keyframe strip's tenth of the clip, in whole pixels so the
    // picture above it and everything measured on the picture agree on where
    // it ends.
    const strip = clip.querySelector('.layer-clip__keys');
    const stripH = strip ? keyStripHeight(box.inner) : 0;
    clip.dataset.keyStrip = String(stripH);
    if (strip) {
      strip.style.height = stripH + 'px';
      clip.style.setProperty('--key-strip', stripH + 'px');
    }
    art.style.height = stripH ? (box.inner - stripH) + 'px' : '';
    // Before the marks, which inset themselves past the fade handle once they
    // know whether it is on show.
    placeFadeGrips(clip, layer, x0, width, gripW);
    placeClipKeyframes(clip, layer, box);
    placeClipMarks(clip, width, from, visible, gripW);
    placeAlphaLine(track, clip, layer, x0, from, visible, gripW, box);
    placeSpeedMark(clip, layer, from, visible);
    drawClipArt(layer, art, x0 + from, visible, box.inner - stripH);
  }
}

// V3.3. The keyframe strip's share of the clip's inside: a tenth first, then
// half as high again at the user's word, "make the keyframes line 50% higher".
// Never less than nine pixels.
function keyStripHeight(inner) {
  return Math.max(9, Math.round(inner * 0.15));
}

/**
 * The height the picture part of a clip has, its top border included: the
 * whole clip less its keyframe strip and the bottom border under that, which
 * belongs to the strip now. The alpha line, its bar's drag and the fade ramps
 * are all measured on this, so at nothing they all stop on the picture's last
 * row and not on the strip.
 */
//
// V4.12. `outer` is the clip's height with its border when the caller has
// already measured it (positionLayerClips, for every clip at once).
function clipPictureHeight(clip, outer = clip.offsetHeight) {
  const strip = Number(clip.dataset.keyStrip) || 0;
  return outer - (strip ? strip + CLIP_BORDER : 0);
}

// The same measure from the art canvas's side, which is the clip's content
// box: the picture's rows above the strip on a clip that has one, the whole
// clip on any other.
function artAlphaSpan(layer, height) {
  return height + (hasKeyStrip(layer) ? CLIP_BORDER : 2 * CLIP_BORDER);
}

/** Whether a clip shows the keyframe strip: a picture with keyframes. */
function hasKeyStrip(layer) {
  return layer.type === 'video' && timelineModel.keyframesFor(layer).length > 0;
}

// How wide one clip mark is, and the gap between two, matching the stylesheet.
// Taken as numbers rather than measured: this runs for every clip on every pan
// and zoom frame, and reading offsetWidth there is a layout per clip per frame
// to learn something that never changes.
const CLIP_MARK_W = 17;
const CLIP_MARK_GAP = 3;
// And how wide a fade handle is, for the same reason.
const CLIP_FADE_W = 19;
// And the alpha bar, matching the stylesheet on both counts. The height is the
// grab area's, not the three pixels drawn down the middle of it.
const CLIP_ALPHA_W = 44;
const CLIP_ALPHA_H = 11;
// The clip's own border, also from the stylesheet. The alpha row is measured
// against the rectangle a person sees, and that includes it.
//
// The row itself is layerGeometry.alphaRow, in the file the main process shares,
// because four drawings read it: the line, the bar that moves it, and the top of
// each of the two fade ramps.
const CLIP_BORDER = 1;

/**
 * The two fade handles, and the line each fade has left on the clip.
 *
 * The handles are hidden on a clip with no room for them beside the grips, the
 * same rule the marks follow and for the same reason: a control the width of
 * its own row is not a control. The lines are not, because a line is a fact
 * about the layer rather than something to press, and a clip zoomed down to
 * nothing should still show that it fades.
 */
function placeFadeGrips(clip, layer, x0, width, gripW) {
  const fades = timelineModel.fadesOf(layer);
  const room = width >= 2 * (CLIP_FADE_W + gripW) + 12;
  for (const dot of clip.querySelectorAll('.clip-fade-dot')) dot.hidden = !room;
  for (const line of clip.querySelectorAll('.clip-fade-line')) {
    const which = line.dataset.fadeLine;
    const span = fades[which];
    line.hidden = !(span > 0);
    if (!(span > 0)) continue;
    // Against the clip's own left edge, since that is what it is positioned in.
    const at = which === 'in'
      ? layer.start + span
      : timelineModel.endOf(layer) - span;
    line.style.left = (timelineView.timeToX(tlView, at) - x0) + 'px';
  }
  // V4.10. The button of a fade that has a transition, in the middle of the
  // fade. Where two clips overlap the fade is the later clip's way in, so the
  // one button there is that clip's, and the earlier clip's is left out.
  const tr = timelineModel.transitionsOf(layer);
  for (const mark of clip.querySelectorAll('.clip-transition-mark')) {
    const which = mark.dataset.transition;
    const span = fades[which];
    // Shown however short the fade is drawn, as long as the clip has room
    // for it: it is the way back into the window.
    const shown = !!tr[which] && span > 0 && width >= 30
      && !(which === 'out' && transitionOutOf(layer));
    mark.hidden = !shown;
    if (!shown) continue;
    const mid = which === 'in' ? layer.start + span / 2 : timelineModel.endOf(layer) - span / 2;
    // In the middle of the fade, and wholly inside the clip, which cuts off
    // whatever of its own hangs past its edge.
    const at = timelineView.timeToX(tlView, mid) - x0;
    mark.style.left = Math.min(Math.max(at, 13), width - 13) + 'px';
    // Two calls rather than one with the name built in, for the checker.
    mark.title = t('Transition: {name}. Click to change it.', { name: transitionName(tr[which]) });
  }
}

/**
 * The marks at the top right of a clip.
 *
 * They float at the right of whatever part of the clip is on screen rather
 * than at its true end, or a clip wider than the frame would keep them
 * somewhere off to the side of it. Their height is the stylesheet's; this only
 * decides how far in from the right they sit.
 *
 * Inset by the grip's width, but only when the clip's own end is on screen. If
 * the clip runs off the right of the frame there is no grip there to clear, and
 * insetting anyway would leave the marks floating short of the edge.
 */
function placeClipMarks(clip, width, from, visible, gripW) {
  const marks = clip.querySelector('.layer-clip__marks');
  if (!marks) return;
  const n = marks.childElementCount;
  const needed = n * CLIP_MARK_W + (n - 1) * CLIP_MARK_GAP;
  const endOnScreen = from + visible >= width - 0.5;
  // Room for the marks, the grip they sit beside, and enough clip left over to
  // still be a clip. Below that they go, because a control the width of its own
  // row is not a control, it is the row.
  marks.hidden = visible < needed + gripW + 24;
  if (marks.hidden) return;
  // And past the fade handle in that corner, when there is one. It stands at
  // the clip's true right edge, so it is only in the way under the same
  // condition the grip is: when that edge is on screen at all.
  const fade = clip.querySelector('.clip-fade-dot--out');
  const fadeW = (endOnScreen && fade && !fade.hidden) ? CLIP_FADE_W + CLIP_MARK_GAP : 0;
  marks.style.right = (width - (from + visible)
    + (endOnScreen ? gripW : 0) + fadeW) + 'px';
}

/**
 * The alpha line and the bar that moves it.
 *
 * The user set the scale: "From 100% to 0% height of the track." So the line's
 * height inside the clip **is** the value, top for whole and bottom for gone,
 * and nothing has to be read anywhere to see what a layer is set to.
 *
 * The bar sits in the middle of whatever part of the clip is on screen rather
 * than in the middle of the clip. A clip can be a quarter of a million pixels
 * wide at full zoom, and a control at its true centre is a control nobody can
 * reach. The line is given the same stretch, for the reason the art canvas is:
 * out here in the track it is no longer a child of the thing that was clipping
 * it, and an element as wide as a fully zoomed clip is an element nobody needs.
 *
 * V2.5. Both are placed in the track's pixels, which is why every measurement
 * here starts from the clip's own offset within it.
 */
function placeAlphaLine(track, clip, layer, x0, from, visible, gripW, box = clipBoxOf(clip)) {
  // By id, because the track holds a line and a bar for every video clip on it.
  const mine = '[data-layer-id="' + layer.id + '"]';
  const line = track.querySelector('.clip-alpha-line' + mine);
  if (!line) return;
  const alpha = timelineModel.alphaOf(layer);
  // V4.12. From the clip's box as positionLayerClips measured it, not read
  // here, where every read was a layout of the whole timeline.
  const row = box.top + layerGeometry.alphaRow(clipPictureHeight(clip, box.outer), alpha);

  // V2.8. The line runs between the fades rather than under them: "Hide the max
  // alpha horizontal line inside the fade in/out areas, there is already the
  // diagonal". Inside a fade the ramp is what the alpha is, so a flat line
  // across it would be drawing a value the layer does not have there.
  //
  // Both ends are already known to two other drawings: the ramps stop at this
  // row and the two vertical fade lines stand at these exact seconds. Taking
  // the seconds and converting here, rather than reading the elements, keeps
  // this the same kind of sum as everything else in this function.
  const fades = timelineModel.fadesOf(layer);
  const lo = Math.max(x0 + from,
    timelineView.timeToX(tlView, layer.start + fades.in));
  const hi = Math.min(x0 + from + visible,
    timelineView.timeToX(tlView, timelineModel.endOf(layer) - fades.out));
  const span = hi - lo;
  // Fades that meet leave no middle to draw in, and then the two diagonals are
  // the whole picture, which is what the user says is enough.
  line.hidden = span < 1;
  line.style.top = Math.round(row) + 'px';
  line.style.left = Math.round(lo) + 'px';
  line.style.width = Math.max(0, Math.round(span)) + 'px';

  const grip = track.querySelector('.clip-alpha-grip' + mine);
  if (!grip) return;
  // Room between the two trim grips and the two fade handles, or it goes: the
  // rule the marks already follow, because a control the width of its own row
  // is not a control. The handles are in it because the bar now outranks them
  // for a press, being the later element, and on a clip this narrow the bar at
  // full alpha would sit across both corners and swallow them.
  grip.hidden = visible < 2 * (gripW + CLIP_FADE_W) + CLIP_ALPHA_W + 16;
  if (grip.hidden) return;
  // V2.8. The bar rides the line now. It is the line's handle, and a handle
  // standing over a stretch with no line under it is pointing at nothing. The
  // middle of the visible part is still where it wants to be, for the reason
  // above, so that is where it goes whenever the line reaches that far.
  const half = CLIP_ALPHA_W / 2;
  const want = span >= CLIP_ALPHA_W
    ? Math.min(Math.max(x0 + from + visible / 2, lo + half), hi - half)
    : (lo + hi) / 2;
  // And inside the visible part whatever the fades are doing, or a clip scrolled
  // half off screen would put its only alpha control off the screen with it.
  const mid = Math.min(Math.max(want, x0 + from + half),
    x0 + from + visible - half);
  grip.style.left = Math.round(mid - half) + 'px';
  // Centred on the line and not held anywhere: the track has four pixels of
  // room above the clip and four below, which is more than the bar needs to
  // straddle either edge, and that is the whole reason it moved out here. The
  // grab area is the element and the bar is the three pixels down the middle of
  // it, so the row lands under the bar when the element is lifted by half.
  grip.style.top = Math.round(row - (CLIP_ALPHA_H - 1) / 2) + 'px';
  // The percentage after the sentence rather than inside it, so the checker
  // still sees a plain literal after t( and the number never has to be
  // translated.
  grip.title = t('Drag up or down to set this layer maximum alpha')
    + ' (' + Math.round(alpha * 100) + '%)';
}

// ---- what a clip looks like ----
//
// Thumbnails for a video layer, a waveform for an audio one. Both are derived
// data fetched from the main process and cached here as well as on disk: this
// runs on every pan and zoom frame, and a round trip per frame would be absurd.
//
// Each cache entry records what density it was fetched at. A finer one is
// requested when the view has zoomed past what the current one can draw, and
// the coarse one keeps being drawn until the finer one arrives, so zooming
// never blanks the strip it is refining.
//
// Step 21d. A filmstrip is no longer one sheet. Past the density a single sheet
// can hold, a sheet covers a window of the source instead of all of it, so a
// layer holds several: the whole-clip one, which covers every second of it and
// is what keeps the strip drawn, and the windows the view is over. A column
// draws from the densest sheet that covers its own second of the source.

const stripCache = new Map();   // src -> { sheets, pending, dead, maxDensity }
const peakCache = new Map();    // peakKey(layer) -> { want, buckets, peaks, pending }

/**
 * V5.8. What a sound layer's waveform is kept under: its file, and which of
 * the file's sound tracks where that is not the first. The first keeps the
 * bare path, which is what a Project Media tile looks its picture up by.
 */
function peakKey(layer) {
  const track = timelineModel.audioStreamOf(layer);
  return track ? layer.src + '|a' + track : layer.src;
}

// How many windowed sheets one layer holds. The visible span can straddle one
// boundary and never more than one, so two is enough to draw with and the third
// is what makes panning back across a boundary free. This is memory rather than
// bookkeeping: each one is a decoded JPEG of up to about 2300x1900.
const STRIP_SHEETS = 3;

function clipArtColours(type) {
  return type === 'audio'
    ? { wave: '#a6d8b4', mid: 'rgba(200, 235, 210, 0.35)' }
    : { wave: '#8fa8d8', mid: 'rgba(200, 215, 240, 0.3)' };
}

/**
 * Forget the sheets of sources no layer holds any more.
 *
 * Step 21d, and it is about memory rather than tidiness. A sheet is a decoded
 * JPEG of up to about 2300x1900, and a source now keeps up to four of them
 * where it used to keep one, so a session that opened several long clips in
 * turn would hold every sheet it had ever fetched for the rest of its life.
 *
 * The peaks are left alone: an audio layer's entry is an array of numbers, and
 * it was not costing anything before this step either.
 */
function dropUnusedStrips() {
  const used = new Set(layers.map((l) => l.src));
  for (const src of [...stripCache.keys()]) {
    if (!used.has(src)) stripCache.delete(src);
  }
}

/**
 * The sheet to draw second `at` of the source from: the densest one covering it.
 *
 * Thumbnails per second is what makes two sheets comparable when one covers the
 * whole clip in 1024 and another covers a sixteenth of it in 1024.
 */
function sheetAt(entry, at) {
  let best = null;
  for (const sheet of (entry && entry.sheets) || []) {
    const { start, span, tiles } = sheet.info;
    // Inclusive at the far end, so the last second of the clip is covered by
    // the window that ends on it rather than by nothing.
    if (at < start || at > start + span) continue;
    if (!best || tiles / span > best.info.tiles / best.info.span) best = sheet;
  }
  return best;
}

/** The whole-clip sheet, the one that covers every second of the source. */
const wholeSheet = (entry) =>
  ((entry && entry.sheets) || []).find((s) => s.info.chunks === 1) || null;

/**
 * The sheets worth keeping once another has arrived.
 *
 * A sheet covering the same window replaces the one that was there, which is
 * what carries a whole-clip sheet from 32 thumbnails up to 1024 as the view
 * zooms without leaving the coarse ones lying about. The whole-clip sheet
 * itself is never evicted: it is the fallback the strip stays drawn from.
 */
function keepSheets(sheets, added) {
  const key = (s) => s.info.chunks + ':' + s.info.index;
  const kept = [added, ...sheets.filter((s) => key(s) !== key(added))];
  const whole = kept.find((s) => s.info.chunks === 1);
  const windows = kept.filter((s) => s !== whole).slice(0, STRIP_SHEETS);
  return whole ? [...windows, whole] : windows;
}

/**
 * Make sure something dense enough to draw second `at` of this layer exists.
 *
 * One request in flight per source, as before: a reply calls drawTimeline, which
 * asks again for whatever is still missing, so two windows on screen are fetched
 * one after the other rather than at once.
 */
async function ensureStrip(layer, want, at) {
  const entry = stripCache.get(layer.src);
  if (entry && (entry.pending || entry.dead)) return;
  const sheets = (entry && entry.sheets) || [];

  // The whole-clip sheet comes first whatever the zoom is, because it is the
  // one that covers every second of the source. A project opened already zoomed
  // in would otherwise have nothing to draw the moment it panned past the edge
  // of the one window it had fetched. Asking with no want is asking for the
  // coarsest, which is a sheet that cannot be windowed.
  let ask = want;
  let askAt = at;
  if (!wholeSheet(entry)) {
    ask = 0;
    askAt = 0;
  } else {
    // What the view is asking for, in thumbnails per second of source, held to
    // what this source can be extracted at. Past that the reply is the same
    // sheet every time, and asking for it on every frame is what this would
    // otherwise become.
    const density = Math.min(
      layer.sourceDuration > 0 ? want / layer.sourceDuration : 0,
      entry.maxDensity || Infinity);
    const have = sheetAt(entry, at);
    if (have && have.info.tiles / have.info.span >= density) return;
  }

  stripCache.set(layer.src, { ...(entry || {}), sheets, pending: true });
  try {
    const result = await window.lwclipper
      .filmstrip(layer.src, layer.sourceDuration, ask, askAt);
    const now = stripCache.get(layer.src) || {};
    if (result.stopped) {
      // V4.12. Ended on purpose, by a clear say: not a file without a
      // picture, so it is not written off, and it is asked for again.
      stripCache.set(layer.src, { ...now, pending: false });
      redrawTimelineSoon();
      return;
    }
    if (!result.ok || !result.data) {
      // No video stream, or ffmpeg could not read one. The clip keeps its plain
      // bar rather than the frame going quiet about it.
      stripCache.set(layer.src, { ...now, dead: true, pending: false });
      return;
    }
    const url = await window.lwclipper.fileUrl(result.data.file);
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {});
    stripCache.set(layer.src, {
      ...now,
      sheets: keepSheets(now.sheets || [], { info: result.data, img }),
      maxDensity: result.data.maxDensity,
      pending: false,
    });
    drawTimeline();
  } catch {
    stripCache.set(layer.src,
      { ...(stripCache.get(layer.src) || {}), dead: true, pending: false });
  }
}

// V4.12. The timeline drawn once more a moment after an extraction came back
// stopped, which is what asks for it again: nothing else would until the
// next pan or zoom.
let timelineRedrawTimer = null;
function redrawTimelineSoon() {
  clearTimeout(timelineRedrawTimer);
  timelineRedrawTimer = setTimeout(() => {
    timelineRedrawTimer = null;
    drawTimeline();
  }, 300);
}

async function ensurePeaks(layer, want) {
  // V5.8. By the layer's sound track as well as its file.
  const key = peakKey(layer);
  const entry = peakCache.get(key);
  if (entry && entry.pending) return;
  if (entry && entry.want >= want) return;
  peakCache.set(key, { ...(entry || {}), want, pending: true });
  try {
    const result = await window.lwclipper.audioPeaks(layer.src, layer.sourceDuration, want,
      timelineModel.audioStreamOf(layer));
    if (result.stopped) {
      // V4.12. The analysis was ended on purpose. That used to be taken for
      // a file with no sound and never asked about again; now the clip keeps
      // whatever it drew before and asks once more.
      peakCache.set(key, { ...(entry || {}), pending: false });
      redrawTimelineSoon();
      return;
    }
    if (!result.ok) {
      peakCache.set(key, { want: Infinity, pending: false });
      return;
    }
    peakCache.set(key, {
      want, peaks: result.data.peaks, buckets: result.data.buckets, pending: false,
    });
    drawTimeline();
  } catch {
    peakCache.set(key, { want: Infinity, pending: false });
  }
}

/**
 * Draw the visible slice of one clip.
 *
 * `leftX` is where the canvas starts in lane coordinates, which is what turns a
 * pixel into a time and then into a position in the source.
 */
function drawClipArt(layer, canvas, leftX, width, height) {
  if (!(width > 0) || !(height > 0) || (!layer.src && layer.kind !== 'gen')) return;
  const dpr = window.devicePixelRatio || 1;
  const wantW = Math.max(1, Math.round(width * dpr));
  const wantH = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== wantW || canvas.height !== wantH) {
    canvas.width = wantW;
    canvas.height = wantH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (layer.type === 'audio') drawClipWaveform(layer, ctx, leftX, width, height);
  else if (layer.kind === 'gen') drawClipGen(layer, ctx, leftX, width, height);
  else if (layer.kind === 'image') drawClipStill(layer, ctx, leftX, width, height);
  else drawClipFilmstrip(layer, ctx, leftX, width, height);
  drawClipFades(layer, ctx, leftX, width, height);
}

/**
 * The two fade ramps, drawn over whatever the clip shows.
 *
 * The picture the user described, in their words: "For fade in: A diagonal grey
 * line goes from the bottom left of the tracks start to the top right of the
 * fade-in-end line. For fade-out its reversed, from the top left of the
 * fade-out-start line to the bottom right end of the track."
 *
 * Straight until V3.8.1, because the ramp really was straight: "Only linear
 * fading for now, no curves." Now each ramp is drawn as the curve its fade has
 * (traceFadeRamp), which is the one fadeAlphaAt and the file both use, so the
 * line is still a drawing of something that happens.
 *
 * V2.5. It stops at the alpha line rather than at the top of the clip, and so
 * its angle follows the bar: "The diagonal fade in/out bar should only get as
 * high as the max alpha bar is." That is also the truer picture, and the
 * clearest evidence that the two controls really do multiply. The file does the
 * same sum in the same order: colorchannelmixer stands after the fade filters
 * and multiplies what they hand it, so a layer at 60% that fades in really does
 * level off at 60% and never reaches the top of anything.
 *
 * The vertical line at each fade's inner end is not drawn here: it is the
 * element that drags it, so that what is on the screen and what takes the
 * pointer are one thing rather than two kept level by hand.
 */
// V2.9.1 item 5. Which clip each transition's later clip covers, and by how
// much, worked out once per list rather than once per clip per frame: this is
// read from drawClipFades, which runs for every clip on every pan and zoom.
let transitionCache = { of: null, into: new Map(), out: new Map() };

function transitionPairs() {
  if (transitionCache.of !== layers) {
    const into = new Map();
    const out = new Map();
    for (const [pair, o] of timelineModel.overlapsOf(layers)) {
      const [a, b] = pair.split('|');
      into.set(b, { from: a, overlap: o });
      out.set(a, { into: b, overlap: o });
    }
    transitionCache = { of: layers, into, out };
  }
  return transitionCache;
}

function transitionInto(layer) {
  return transitionPairs().into.get(layer.id) || null;
}

/**
 * V4.10. The overlap a clip goes out under, when the later clip's fade in is
 * still the overlap's own: then the two ends are one transition, and it is
 * drawn and opened from the later clip.
 */
function transitionOutOf(layer) {
  const pair = transitionPairs().out.get(layer.id);
  if (!pair) return null;
  const into = timelineModel.layerById(layers, pair.into);
  return into && Math.abs(timelineModel.fadesOf(into).in - pair.overlap) < 1e-6 ? pair : null;
}

/**
 * One fade's ramp as a path from x0 to x1, between the clip's bottom (nothing)
 * and `top` (all of it). `out` runs it the other way up, the fade out's
 * 1 - curve. Straight ramps stay the two points they have always been; a curve
 * is traced in steps of about three pixels so it reads as smooth at any zoom.
 */
function traceFadeRamp(ctx, curve, out, x0, x1, top, height) {
  const level = (p) => {
    const shape = timelineModel.fadeShape(curve, p);
    return height - (out ? 1 - shape : shape) * (height - top);
  };
  ctx.moveTo(x0, level(0));
  if (curve === 'linear') {
    ctx.lineTo(x1, level(1));
    return;
  }
  const steps = Math.max(8, Math.min(120, Math.ceil(Math.abs(x1 - x0) / 3)));
  for (let i = 1; i <= steps; i += 1) ctx.lineTo(x0 + ((x1 - x0) * i) / steps, level(i / steps));
}

function drawClipFades(layer, ctx, leftX, width, height) {
  const fades = timelineModel.fadesOf(layer);
  if (!fades.in && !fades.out) return;
  // The canvas covers only the part of the clip on screen, so a ramp that runs
  // off the side is clipped by the canvas rather than by any sum here.
  const xAt = (t) => timelineView.timeToX(tlView, t) - leftX;
  // The canvas is the clip's content box and the row is measured in its border
  // box, so the border comes back off. An audio layer has no alpha and reads as
  // 1, which puts the top of its ramp where it has been since V2.2.
  const top = layerGeometry.alphaRow(artAlphaSpan(layer, height),
    timelineModel.alphaOf(layer)) - CLIP_BORDER;
  ctx.save();
  ctx.strokeStyle = 'rgba(224, 228, 238, 0.85)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  // V3.8.1. Each ramp is the curve it was given: opacity at a point p of the
  // way through, the same fadeShape the preview and the file use, so what is
  // drawn here is what plays. A straight one is still the two-point line.
  const curves = timelineModel.fadeCurvesOf(layer);
  if (fades.in > 0) {
    traceFadeRamp(ctx, curves.in, false, xAt(layer.start), xAt(layer.start + fades.in), top, height);
  }
  if (fades.out > 0) {
    const end = timelineModel.endOf(layer);
    traceFadeRamp(ctx, curves.out, true, xAt(end - fades.out), xAt(end), top, height);
  }
  // V2.9.1 item 5. Where this clip is the later of two overlapping on a lane,
  // the earlier one's way out is drawn across the overlap too, so the two
  // ramps cross: "When Tracks overlap one should fade out while the other fades
  // in". On screen that is exactly what happens, and the sum is why only one of
  // them carries a fade: the clip on top covering the one under it by t is
  // what takes the one under it down by t, so out = t * right + (1 - t) * left.
  // Giving the one underneath a fade of its own as well would take it down
  // twice and leave the middle at three quarters of the light. The earlier
  // clip is under this one here and cannot show its own ramp, so this one
  // draws it. Only while the fade is still the one the overlap wrote: a fade
  // changed by hand since is somebody's own and is drawn as just that.
  //
  // V3.3. Where either clip is see-through, a text say, the earlier one does
  // carry the fade, since nothing covers it; the line drawn is then its own
  // ramp, the same line either way.
  const cross = transitionInto(layer);
  if (cross && Math.abs(fades.in - cross.overlap) < 1e-6) {
    const under = timelineModel.layerById(layers, cross.from);
    const underTop = under
      ? layerGeometry.alphaRow(artAlphaSpan(layer, height), timelineModel.alphaOf(under)) - CLIP_BORDER
      : top;
    // V3.8.1. What this clip's fade in covers of the one under it, so the
    // under one's ramp is the same curve the other way up.
    // V4.9. Where the one under it fades out itself, a sound or a see-through
    // picture, the line is its own curve, which a curve chosen for the
    // transition keeps the same as this one's.
    const underOut = under && Math.abs(timelineModel.fadesOf(under).out - cross.overlap) < 1e-6
      ? timelineModel.fadeCurvesOf(under).out
      : curves.in;
    traceFadeRamp(ctx, underOut, true, xAt(layer.start), xAt(layer.start + cross.overlap), underTop, height);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * A layer's crop as fractions of its source frame.
 *
 * Fractions rather than pixels because that is the one form that works against
 * anything measured in that frame whatever size it has been reduced to: a
 * thumbnail on a sheet here, a video element's intrinsic size in paintLayers.
 * The whole frame when there is no crop, or when nothing has measured the
 * source to put one against.
 */
function cropWindow(layer) {
  const whole = { x: 0, y: 0, w: 1, h: 1 };
  const source = layerSource(layer);
  // V3.3. A layer with keyframes is cropped by them; the strip shows the
  // first one's, which is where the clip opens.
  const keyed = timelineModel.keyframesFor(layer);
  const crop = keyed.length ? keyed[0].crop : layer.crop;
  if (!crop || !source) return whole;
  const rect = layerGeometry.sourceRect(source, crop);
  if (!rect) return whole;
  // Against the even-down frame sourceRect clamps to, not against the raw
  // numbers, so the fractions describe the rectangle it actually returned.
  const w = source.width - (source.width % 2);
  const h = source.height - (source.height % 2);
  return { x: rect.x / w, y: rect.y / h, w: rect.width / w, h: rect.height / h };
}

/**
 * A still's clip: its own picture, over and over.
 *
 * No filmstrip and no round trip to ffmpeg. Every second of a still is the same
 * second, so asking the main process to extract a sheet of identical thumbnails
 * and cache it on disk would be work done to learn something already decoded
 * and sitting in the window.
 *
 * Tiled from the clip's own left edge rather than from the canvas's, which is
 * only the visible part of it. Anchored anywhere else the tiles would slide
 * under a pan while the picture stood still.
 */
function drawClipStill(layer, ctx, leftX, width, height) {
  const entry = decoders.get(layer.id);
  if (!entry || !entry.width || !entry.height) return;
  // The same rule the filmstrip follows: the strip shows what the render will,
  // so a cropped layer shows the cropped part of its picture.
  const win = cropWindow(layer);
  const sw = entry.width * win.w;
  const sh = entry.height * win.h;
  if (!(sw > 0) || !(sh > 0)) return;
  const drawW = Math.max(4, sw * (height / sh));
  const clipX = timelineView.timeToX(tlView, layer.start);
  let x = -((((leftX - clipX) % drawW) + drawW) % drawW);
  for (; x < width; x += drawW) {
    ctx.drawImage(entry.el,
      entry.width * win.x, entry.height * win.y, sw, sh,
      x, 0, drawW, height);
  }
}

/**
 * V3. What a generated clip looks like on the timeline: a bar is its colour,
 * over a checkerboard so its alpha shows, and a text is its own words in its
 * own font, held at the left of whatever part of the clip is on screen so a
 * long clip scrolled halfway still says what it is.
 *
 * Not the picture, which is what an image clip shows: a frame of mostly
 * nothing with a line of text in the middle is unreadable at clip height.
 */
function drawClipGen(layer, ctx, leftX, width, height) {
  if (layer.gen) genKind(layer.gen).drawClip(layer, ctx, leftX, width, height);
}

function drawClipFilmstrip(layer, ctx, leftX, width, height) {
  const entry = stripCache.get(layer.src);
  // Step 11. The sheet holds whole source frames, so a crop is the same
  // fractions of a tile that it is of the frame, and the strip shows what the
  // render will rather than what the file happens to contain.
  const win = cropWindow(layer);
  // Any sheet answers for the tile size: every sheet of one source has the same
  // one, since it comes from the source frame and the extraction height and not
  // from how much of the clip the sheet covers.
  const sized = entry && entry.sheets && entry.sheets[0];
  const tileW = sized ? sized.info.tileWidth * win.w : 0;
  const tileH = sized ? sized.info.tileHeight * win.h : 0;
  // How wide one thumbnail is on screen once scaled to the row's height. The
  // cropped part of it, so a 9:16 crop shows as a narrow thumbnail.
  const drawW = sized ? Math.max(4, tileW * (height / tileH)) : 48;
  // Thumbnails across the whole source. It follows the zoom and not the clip's
  // length: thirty minutes at fit-to-width asks for the same handful a thirty
  // second clip does. Past what one sheet holds it is the density that carries
  // on rising, and the sheets cover windows instead of the whole source.
  // V4.11. At the clip's speed: a slowed clip spreads its source over more of
  // the row and needs as many more thumbnails, a faster one as many fewer.
  const want = Math.ceil((layer.sourceDuration * tlView.scale) / timelineModel.speedOf(layer) / drawW);
  const atFor = (px) =>
    timelineModel.sourceTimeFor(layer, timelineView.xToTime(tlView, leftX + px));
  // Step 21d. Both ends of what is on screen, because the visible span can
  // straddle one window boundary. Only one of the two can start a fetch, and
  // the other is asked again on the redraw that fetch ends with.
  ensureStrip(layer, want, atFor(0));
  ensureStrip(layer, want, atFor(Math.max(0, width - 1)));
  if (!entry || !entry.sheets || !entry.sheets.length) return;

  for (let px = 0; px < width; px += drawW) {
    const at = atFor(px);
    const sheet = sheetAt(entry, at) || wholeSheet(entry);
    if (!sheet) continue;
    const info = sheet.info;
    const index = Math.min(info.tiles - 1,
      Math.max(0, Math.floor((at - info.start) / info.interval)));
    const sx = (index % info.cols) * info.tileWidth + info.tileWidth * win.x;
    const sy = Math.floor(index / info.cols) * info.tileHeight + info.tileHeight * win.y;
    ctx.drawImage(sheet.img, sx, sy, tileW, tileH,
      px, 0, Math.min(drawW, width - px), height);
  }
}

function drawClipWaveform(layer, ctx, leftX, width, height) {
  // One bucket per pixel of the source at this zoom, which is what the frame
  // can actually show.
  // V4.11. By the clip's speed, as the filmstrip is.
  const want = Math.ceil((layer.sourceDuration * tlView.scale) / timelineModel.speedOf(layer));
  ensurePeaks(layer, want);
  const entry = peakCache.get(peakKey(layer));
  if (!entry || !entry.peaks) return;

  const { peaks, buckets } = entry;
  const mid = height / 2;
  const half = mid - 2;
  const colours = clipArtColours(layer.type);
  ctx.fillStyle = colours.wave;
  for (let px = 0; px < width; px += 1) {
    const t = timelineView.xToTime(tlView, leftX + px);
    const at = timelineModel.sourceTimeFor(layer, t);
    const b = Math.min(buckets - 1,
      Math.max(0, Math.floor((at / layer.sourceDuration) * buckets)));
    const lo = peaks[b * 2];
    const hi = peaks[b * 2 + 1];
    const top = mid - hi * half;
    const bottom = mid - lo * half;
    ctx.fillRect(px, top, 1, Math.max(1, bottom - top));
  }
  ctx.fillStyle = colours.mid;
  ctx.fillRect(0, mid, width, 1);
}
