'use strict';

// V5.8. Files with more than one sound track: every track becomes a row in
// Advanced and Expert, and each row plays, draws and exports its own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tempDir } = require('../dev/testTemp');

// The modules below reach 'electron' for the app's folders. A real folder for
// userData, because the copies of a sound track are written into it.
const USER_DATA = tempDir('lwc-tracks-');
require.cache[require.resolve('electron')] = {
  exports: { app: { isPackaged: false, getPath: () => USER_DATA } },
};
const T = require('../src/timeline');
const P = require('../src/project');
const trimmer = require('../src/trimmer');
const waveform = require('../src/waveform');
const audioTracks = require('../src/audioTracks');
const toolPaths = require('../src/toolPaths');
const { buildComposeArgs, missingSoundTracks } = require('../src/composer');

const HD = { width: 1920, height: 1080, fps: 30 };

function sound(props) {
  return T.createLayer({ type: 'audio', src: 'rec.mkv', sourceDuration: 60, ...props });
}
function picture(props) {
  return T.createLayer({ type: 'video', src: 'rec.mkv', sourceDuration: 60, ...props });
}
function graphOf(args) {
  return args[args.indexOf('-filter_complex') + 1].split(';');
}

// ---- the layer ----

test('a sound layer names its sound track, and everything else is on the first', () => {
  assert.equal(sound({}).audioStream, 0, 'a layer from before 5.8 has no field and plays the first');
  assert.equal(sound({ audioStream: 1 }).audioStream, 1);
  assert.equal(sound({ audioStream: 3 }).audioStream, 3);
  assert.equal(picture({ audioStream: 2 }).audioStream, 0, 'a picture has no sound of its own');
  for (const bad of [-1, 1.5, '2x', null, NaN, {}]) {
    assert.equal(sound({ audioStream: bad }).audioStream, 0, 'nonsense is the first track: ' + String(bad));
  }
  assert.equal(T.audioStreamOf(null), 0);
  assert.equal(T.audioStreamOf({ audioStream: '2' }), 2);
});

test('a split keeps both halves on the same sound track', () => {
  const l = sound({ id: 's', audioStream: 1, duration: 20 });
  const halves = T.splitLayer([l], 's', 8);
  assert.equal(halves.length, 2);
  assert.deepEqual(halves.map((h) => h.audioStream), [1, 1]);
});

test('the sound track survives the project file, and an old file reads as the first', () => {
  const state = {
    layers: [picture({ groupId: 'g1' }), sound({ groupId: 'g1' }), sound({ groupId: 'g1', audioStream: 1, enabled: false })],
    project: HD,
    trim: { start: 0, end: 60 },
  };
  const text = P.stringify(P.serialise(state));
  // Back through the model, which is what the window does on opening.
  const back = P.parse(text);
  assert.equal(back.ok, true);
  const opened = back.doc.layers.map((l) => T.createLayer(l));
  assert.deepEqual(opened.map((l) => l.audioStream), [0, 0, 1]);
  assert.equal(opened[2].enabled, false);
  assert.equal(P.sameDocument(state, { ...state, layers: opened }), true);

  // A file written before 5.8: no field at all.
  const old = JSON.parse(text);
  assert.ok(Array.isArray(old.layers) && old.layers.length === 3);
  for (const l of old.layers) delete l.audioStream;
  const before = P.parse(JSON.stringify(old));
  assert.equal(before.ok, true);
  assert.deepEqual(before.doc.layers.map((l) => T.createLayer(l).audioStream), [0, 0, 0]);
});

// ---- where a file lands ----

test('a file aimed at no row gets rows of its own, one a sound track', () => {
  const pieces = T.mediaLanding([], 'video', 2, undefined);
  assert.deepEqual(pieces, [
    { type: 'video', lane: 0, stream: 0, enabled: true },
    { type: 'audio', lane: 0, stream: 0, enabled: true },
    { type: 'audio', lane: 1, stream: 1, enabled: false },
  ]);
  // Onto a timeline that has rows already: below them.
  const have = T.arrangeLanes([picture({ lane: 0 }), sound({ lane: 0 }), sound({ lane: 1 })]);
  assert.deepEqual(T.mediaLanding(have, 'video', 2, null).map((p) => p.lane), [1, 2, 3]);
});

test('a video with no sound is one row, and with one track the two it always was', () => {
  assert.deepEqual(T.mediaLanding([], 'video', 0, undefined), [
    { type: 'video', lane: 0, stream: 0, enabled: true },
  ]);
  assert.deepEqual(T.mediaLanding([], 'video', 1, undefined).map((p) => p.type), ['video', 'audio']);
});

test('aimed at a video row, the sound tracks take the audio rows from the top down', () => {
  const have = T.arrangeLanes([
    picture({ lane: 0 }), picture({ lane: 1 }),
    sound({ lane: 0 }), sound({ lane: 1, enabled: false }),
  ]);
  const pieces = T.mediaLanding(have, 'video', 3, 1);
  assert.deepEqual(pieces, [
    { type: 'video', lane: 1, stream: 0, enabled: true },
    { type: 'audio', lane: 0, stream: 0, enabled: true },
    // The second row is switched off, and Enabled is the row's.
    { type: 'audio', lane: 1, stream: 1, enabled: false },
    // No third audio row yet: a new one, which starts off.
    { type: 'audio', lane: 2, stream: 2, enabled: false },
  ]);
});

test('a later track on a row that is switched on is on, as the row is', () => {
  const have = T.arrangeLanes([picture({ lane: 0 }), sound({ lane: 0 }), sound({ lane: 1 })]);
  const pieces = T.mediaLanding(have, 'video', 2, 0);
  assert.deepEqual(pieces.map((p) => [p.lane, p.enabled]), [[0, true], [0, true], [1, true]]);
});

test('aimed at an audio row, the first track goes on it and the rest below', () => {
  const have = T.arrangeLanes([sound({ lane: 0 }), sound({ lane: 1 }), sound({ lane: 2, enabled: false })]);
  assert.deepEqual(T.mediaLanding(have, 'audio', 2, 1), [
    { type: 'audio', lane: 1, stream: 0, enabled: true },
    { type: 'audio', lane: 2, stream: 1, enabled: false },
  ]);
});

test('a locked row takes nothing', () => {
  const have = T.arrangeLanes([
    picture({ lane: 0, locked: true }),
    sound({ lane: 0 }), sound({ lane: 1, locked: true }), sound({ lane: 2 }),
  ]);
  // The picture aimed at a locked row: rows of their own for all of it.
  assert.deepEqual(T.mediaLanding(have, 'video', 2, 0).map((p) => [p.type, p.lane]),
    [['video', 1], ['audio', 3], ['audio', 4]]);
  // A later track passes over a locked audio row.
  const open = T.arrangeLanes([
    picture({ lane: 0 }),
    sound({ lane: 0 }), sound({ lane: 1, locked: true }), sound({ lane: 2 }),
  ]);
  assert.deepEqual(T.mediaLanding(open, 'video', 2, 0).map((p) => [p.type, p.lane]),
    [['video', 0], ['audio', 0], ['audio', 2]]);
  // The first track aimed at a locked audio row: rows of their own.
  assert.deepEqual(T.mediaLanding(open, 'audio', 2, 1).map((p) => p.lane), [3, 4]);
});

// ---- the export ----

test('the export reads the sound track each layer names', () => {
  const layers = [
    picture({ id: 'v', duration: 10 }),
    sound({ id: 'a0', duration: 10 }),
    sound({ id: 'a1', duration: 10, audioStream: 1 }),
  ];
  const args = buildComposeArgs({
    layers, project: HD, output: 'out.mp4', sources: { 'rec.mkv': { width: 1920, height: 1080 } },
  });
  const graph = graphOf(args);
  assert.ok(graph.some((s) => s.startsWith('[1:a]')), 'the first track is written as it always was');
  assert.ok(graph.some((s) => s.startsWith('[2:a:1]')), 'the second by its number');
  assert.ok(graph.some((s) => s.includes('amix=inputs=2')));
});

test('a later track switched off is left out of the export', () => {
  const layers = [
    picture({ id: 'v', duration: 10 }),
    sound({ id: 'a0', duration: 10 }),
    sound({ id: 'a1', duration: 10, audioStream: 1, enabled: false }),
  ];
  const args = buildComposeArgs({
    layers, project: HD, output: 'out.mp4', sources: { 'rec.mkv': { width: 1920, height: 1080 } },
  });
  assert.equal(args.join(' ').includes(':a:1'), false);
});

test('a sound naming a track its file no longer has is found before the export', () => {
  const probe = (src) => ({ audioStreams: src === 'rec.mkv' ? [{}, {}] : [{}] });
  const layers = [
    sound({ id: 'ok', duration: 5, audioStream: 1 }),
    sound({ id: 'gone', duration: 5, audioStream: 1, src: 'one.mp4', name: 'one' }),
    sound({ id: 'off', duration: 5, audioStream: 4, src: 'one.mp4', enabled: false }),
    sound({ id: 'first', duration: 5, src: 'none.mp4' }),
  ];
  assert.deepEqual(missingSoundTracks(layers, probe), [{ id: 'gone', name: 'one', track: 1 }]);
});

// ---- the waveform and the copy ----

test('the waveform is read from the track asked for, never from one ffmpeg picks', () => {
  const first = waveform.decodeArgs('rec.mkv');
  assert.equal(first[first.indexOf('-map') + 1], '0:a:0');
  const second = waveform.decodeArgs('rec.mkv', 1);
  assert.equal(second[second.indexOf('-map') + 1], '0:a:1');
});

test('a track Chromium plays is copied, anything else is written as FLAC', () => {
  assert.deepEqual(audioTracks.planFor('aac'), { ext: '.m4a', copy: true });
  assert.deepEqual(audioTracks.planFor('opus'), { ext: '.webm', copy: true });
  assert.deepEqual(audioTracks.planFor('ac3'), { ext: '.flac', copy: false });
  assert.deepEqual(audioTracks.planFor('mp3'), { ext: '.flac', copy: false });
  assert.deepEqual(audioTracks.planFor(''), { ext: '.flac', copy: false });

  const copy = audioTracks.trackArgs('rec.mkv', 2, 'out.m4a', true);
  assert.equal(copy[copy.indexOf('-map') + 1], '0:a:2');
  assert.equal(copy[copy.indexOf('-c:a') + 1], 'copy');
  assert.ok(copy.includes('-vn'));
  assert.equal(copy[copy.length - 1], 'out.m4a');
  const enc = audioTracks.trackArgs('rec.mkv', 1, 'out.flac', false);
  assert.equal(enc[enc.indexOf('-c:a') + 1], 'flac');
  assert.ok(enc[enc.indexOf('-af') + 1].includes('first_pts=0'), 'laid against the file\'s zero');
});

test('the file\'s own name for a track is used, a muxer\'s is not', () => {
  assert.equal(trimmer.streamTitle({ title: ' Mic ' }), 'Mic');
  assert.equal(trimmer.streamTitle({ handler_name: 'SoundHandler' }), '');
  assert.equal(trimmer.streamTitle({ handler_name: 'Core Media Audio' }), '');
  assert.equal(trimmer.streamTitle({ handler_name: 'Game' }), 'Game');
  assert.equal(trimmer.streamTitle(undefined), '');
});

// ---- against real files ----
//
// The whole chain once with ffmpeg itself: a file with a 440 Hz track and a
// 2000 Hz track, probed, and its second track copied out. The tone in the
// copy says which track it is. Left out where the tools are not beside the
// app (a checkout without tools/).

function dominantHz(file, ffmpeg) {
  const raw = execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file,
    '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', '-',
  ], { maxBuffer: 1 << 26, windowsHide: true });
  // Zero crossings a second, halved, is the pitch of a plain tone.
  let crossings = 0;
  let last = 0;
  const n = Math.floor(raw.length / 2);
  for (let i = 0; i < n; i += 1) {
    const v = raw.readInt16LE(i * 2);
    if ((v >= 0) !== (last >= 0)) crossings += 1;
    last = v;
  }
  return crossings / 2 / (n / 8000);
}

const ffmpeg = toolPaths.findFfmpeg();
const ffprobe = toolPaths.findFfprobe();

test('a real file with two sound tracks: both listed, the second copied out whole', { skip: !ffmpeg || !ffprobe }, async () => {
  const dir = tempDir('lwc-two-');
  const made = [];
  for (const [name, codec] of [['two.mkv', 'aac'], ['two.mka', 'ac3']]) {
    const file = path.join(dir, name);
    execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=2000:duration=2',
      '-map', '0:a', '-map', '1:a', '-c:a', codec, '-metadata:s:a:1', 'title=Mic', file,
    ], { windowsHide: true });
    made.push([file, codec]);
  }
  try {
    for (const [file, codec] of made) {
      const info = trimmer.probeMedia(file);
      assert.equal(info.hasAudio, true);
      assert.equal(info.audioStreams.length, 2, codec);
      assert.equal(info.audioStreams[1].codec, codec);
      assert.equal(info.audioStreams[1].title, 'Mic');

      const copy = await audioTracks.trackFor(file, 1, info.audioStreams[1].codec);
      assert.equal(path.dirname(copy), audioTracks.tracksPath());
      assert.equal(path.extname(copy), codec === 'aac' ? '.m4a' : '.flac');
      const hz = dominantHz(copy, ffmpeg);
      assert.ok(Math.abs(hz - 2000) < 60, 'the copy is the second track, got ' + Math.round(hz) + ' Hz');
      assert.ok(Math.abs(dominantHz(file, ffmpeg) - 440) < 30, 'sanity: the first track is the other tone');
      const length = trimmer.probeMedia(copy).duration;
      assert.ok(Math.abs(length - 2) < 0.1, 'as long as the track, got ' + length);
      // Asked again, the same file and no second copy.
      assert.equal(await audioTracks.trackFor(file, 1, codec), copy);
    }
    assert.equal(fs.readdirSync(audioTracks.tracksPath()).length, 2);
    assert.equal(fs.readdirSync(audioTracks.tracksPath()).some((n) => n.includes('.part')), false);
    // "Clear cache" takes them and the folder.
    assert.equal(audioTracks.clearTracks(), 2);
    assert.equal(fs.existsSync(audioTracks.tracksPath()), false);
  } finally {
    audioTracks.abort();
  }
});

test('a file with one sound track is played as it is, one with several by copies of each', { skip: !ffmpeg || !ffprobe }, async () => {
  const dir = tempDir('lwc-play-');
  const one = path.join(dir, 'one.mka');
  const two = path.join(dir, 'two.mp4');
  const tone = (hz) => ['-f', 'lavfi', '-i', 'sine=frequency=' + hz + ':duration=1'];
  const ff = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { windowsHide: true });
  ff([...tone(440), '-c:a', 'aac', one]);
  // The second track carries the file's default mark, the first does not.
  ff([...tone(440), ...tone(2000), '-map', '0:a', '-map', '1:a', '-c:a', 'aac',
    '-disposition:a:0', '0', '-disposition:a:1', 'default', two]);
  let probes = 0;
  const probe = (f) => {
    probes += 1;
    return trimmer.probeMedia(f);
  };
  try {
    assert.equal(await audioTracks.playableFor(one, 0, probe), one, 'nothing to choose between: the file itself');
    await assert.rejects(audioTracks.playableFor(one, 1, probe), /no sound track 2/);

    assert.equal(trimmer.probeMedia(two).audioDefault, 1, 'the mark is read');
    assert.equal(trimmer.probeMedia(one).audioDefault, 0);
    const first = await audioTracks.playableFor(two, 0, probe);
    const second = await audioTracks.playableFor(two, 1, probe);
    assert.notEqual(first, two, 'the first track of several is a copy too, a player would sound the marked one');
    assert.ok(Math.abs(dominantHz(first, ffmpeg) - 440) < 30);
    assert.ok(Math.abs(dominantHz(second, ffmpeg) - 2000) < 60);
    await assert.rejects(audioTracks.playableFor(two, 2, probe), /no sound track 3/);
    assert.equal(probes, 2, 'each file asked about once, however many of its tracks are wanted');
  } finally {
    audioTracks.abort();
    audioTracks.clearTracks();
  }
});

test('a track the file does not have is an error, and leaves nothing behind', { skip: !ffmpeg || !ffprobe }, async () => {
  const dir = tempDir('lwc-one-');
  const file = path.join(dir, 'one.mka');
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac', file,
  ], { windowsHide: true });
  await assert.rejects(audioTracks.trackFor(file, 1, 'aac'));
  let left = [];
  try {
    left = fs.readdirSync(audioTracks.tracksPath());
  } catch {
    // Never made.
  }
  assert.deepEqual(left, []);
});
