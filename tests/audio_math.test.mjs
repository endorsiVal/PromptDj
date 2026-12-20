import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clamp01,
  createFrameSmoother,
  generateDemoFrame,
  isFrameSilent,
  packFrameArray,
  parseAudioMessage,
  resampleBands,
} from '../src/core/audio_math.mjs';
import { BAND_COUNT } from '../src/core/config.mjs';

test('clamp01 guards NaN, Infinity, and out-of-range values', () => {
  assert.equal(clamp01(-0.5), 0);
  assert.equal(clamp01(1.8), 1);
  assert.equal(clamp01(Number.NaN), 0);
  assert.equal(clamp01(Number.POSITIVE_INFINITY), 0);
  assert.equal(clamp01(0.42), 0.42);
});

test('parseAudioMessage parses status and quantized frames cleanly', () => {
  const st = parseAudioMessage('{"type":"status","state":"listening","backend":"coreaudio","sampleRate":48000}');
  assert.deepEqual(st, {
    type: 'status',
    state: 'listening',
    backend: 'coreaudio',
    sampleRate: 48000,
    hint: '',
    error: '',
  });

  const frame = parseAudioMessage(
    JSON.stringify({ type: 'frame', t: 123, r: 500, p: 900, b: 750, l: 800, m: 400, h: 250, c: 350, s: [0, 500, 1000] }),
  );
  assert.equal(frame.type, 'frame');
  assert.equal(frame.t, 123);
  assert.equal(frame.rms, 0.5);
  assert.equal(frame.peak, 0.9);
  assert.equal(frame.beat, 0.75);
  assert.equal(frame.bands.length, BAND_COUNT);
  assert.equal(frame.bands[0], 0);
  assert.equal(frame.bands[BAND_COUNT - 1], 1);

  assert.equal(parseAudioMessage('not json'), null);
  assert.equal(parseAudioMessage('{"type":"unknown"}'), null);
});

test('resampleBands handles empty, single, exact, and interpolated inputs', () => {
  assert.equal(resampleBands([], 8).length, 8);
  assert.deepEqual(resampleBands([0.6], 4), [0.6, 0.6, 0.6, 0.6]);
  assert.deepEqual(resampleBands([0, 1], 3), [0, 0.5, 1]);
  assert.deepEqual(resampleBands([0.1, 0.2, 0.3], 3), [0.1, 0.2, 0.3]);
});

test('packFrameArray produces compact 0..1000 integer tuples', () => {
  const demo = generateDemoFrame(1.25);
  const packed = packFrameArray(demo);
  assert.equal(packed.length, 7 + BAND_COUNT);
  for (const v of packed) {
    assert.equal(Number.isInteger(v), true);
    assert.ok(v >= 0 && v <= 1000);
  }
  assert.equal(isFrameSilent(demo), false);
  assert.equal(isFrameSilent({ rms: 0, peak: 0, beat: 0 }), true);
});

test('createFrameSmoother attacks faster than it releases', () => {
  const smoother = createFrameSmoother({ bandCount: 4 });
  const loud = { rms: 0.9, peak: 0.95, beat: 0.9, bass: 0.9, mid: 0.5, treble: 0.3, centroid: 0.6, bands: [0.9, 0.8, 0.5, 0.3] };
  const s1 = smoother.step(loud, 1 / 60, 1.0);
  const afterAttack = s1.bands[0];
  assert.ok(afterAttack > 0.2, `expected responsive attack, got ${afterAttack}`);

  const quiet = { rms: 0, peak: 0, beat: 0, bass: 0, mid: 0, treble: 0, centroid: 0.3, bands: [0, 0, 0, 0] };
  const s2 = smoother.step(quiet, 1 / 60, 1.0);
  const drop = afterAttack - s2.bands[0];
  assert.ok(drop > 0 && drop < afterAttack * 0.5, 'release should decay smoothly, not snap to 0');
});
