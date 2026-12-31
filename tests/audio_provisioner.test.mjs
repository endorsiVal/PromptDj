import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  computeNativeSourceHash,
  ensureMacAudioHelper,
  getReleaseAssetUrls,
  validateTarEntryList,
  verifySha256File,
} from '../src/bridge/audio_provisioner.mjs';
import { getLegacySidecarStateDir, getStateDir, loadConfig } from '../src/bridge/runtime.mjs';

test('validateTarEntryList enforces safe relative PromptDjAudio.app entries', () => {
  assert.equal(
    validateTarEntryList([
      'PromptDjAudio.app/',
      'PromptDjAudio.app/Contents/Info.plist',
      'PromptDjAudio.app/Contents/MacOS/PromptDjAudio',
    ]).ok,
    true,
  );
  assert.equal(validateTarEntryList(['./PromptDjAudio.app/Contents/MacOS/PromptDjAudio']).ok, true);
  assert.equal(validateTarEntryList([]).ok, false);
  assert.equal(validateTarEntryList(['../evil']).ok, false);
  assert.equal(validateTarEntryList(['PromptDjAudio.app/../../etc/passwd']).ok, false);
  assert.equal(validateTarEntryList(['/etc/passwd']).ok, false);
  assert.equal(validateTarEntryList(['OtherApp.app/Contents/MacOS/Run']).ok, false);
});

test('verifySha256File accepts raw hex and shasum file format and detects mismatch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdj-sha-'));
  try {
    const file = join(dir, 'sample.tar.gz');
    writeFileSync(file, 'promptdj-test-bytes');
    const digest = createHash('sha256').update('promptdj-test-bytes').digest('hex');

    assert.equal(verifySha256File(file, digest).ok, true);
    assert.equal(verifySha256File(file, `${digest}  PromptDjAudio-macos-universal.tar.gz\n`).ok, true);
    assert.equal(verifySha256File(file, '0'.repeat(64)).ok, false);
    assert.equal(verifySha256File(file, 'not-a-hash').ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureMacAudioHelper skips cleanly on non-darwin platforms', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdj-prov-'));
  try {
    const res = await ensureMacAudioHelper({
      pluginRoot: dir,
      stateDir: dir,
      deps: { platform: 'linux' },
    });
    assert.equal(res.ok, false);
    assert.equal(res.skipped, true);
    assert.equal(res.reason, 'non-darwin');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureMacAudioHelper compiles into PLUGIN_DATA, caches across JS changes, and rebuilds only on Swift/plist hash change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pdj-ro-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'pdj-data-'));
  let compileCount = 0;

  try {
    mkdirSync(join(root, 'native'), { recursive: true });
    writeFileSync(join(root, 'plugin.json'), JSON.stringify({ version: '2.0.0' }));
    writeFileSync(join(root, 'native', 'promptdj-audio.swift'), '// swift v1\n');
    writeFileSync(join(root, 'native', 'Info.plist.template'), '<plist>v1</plist>\n');
    writeFileSync(join(root, 'visualizer.js'), '// js v1\n');

    const deps = {
      platform: 'darwin',
      hasSwiftc: async () => true,
      compile: async ({ stagingAppDir }) => {
        compileCount += 1;
        const binDir = join(stagingAppDir, 'Contents', 'MacOS');
        mkdirSync(binDir, { recursive: true });
        const bin = join(binDir, 'PromptDjAudio');
        writeFileSync(bin, `#!/bin/sh\necho compile-${compileCount}\n`);
        chmodSync(bin, 0o755);
      },
    };

    const first = await ensureMacAudioHelper({ pluginRoot: root, stateDir: dataDir, deps });
    assert.equal(first.ok, true);
    assert.equal(first.method, 'compiled');
    assert.equal(compileCount, 1);
    assert.equal(existsSync(join(root, 'bin')), false, 'must never write inside PLUGIN_ROOT');
    const mtime1 = statSync(first.helper.executable).mtimeMs;

    // Modify JS file only -> hash stays identical -> cache hit preserves binary/TCC grant!
    writeFileSync(join(root, 'visualizer.js'), '// js v2\n');
    const second = await ensureMacAudioHelper({ pluginRoot: root, stateDir: dataDir, deps });
    assert.equal(second.ok, true);
    assert.equal(second.method, 'cached');
    assert.equal(compileCount, 1);
    assert.equal(statSync(second.helper.executable).mtimeMs, mtime1);

    // Modify native Swift source -> hash changes -> rebuilds cleanly
    const hashBefore = computeNativeSourceHash(root);
    writeFileSync(join(root, 'native', 'promptdj-audio.swift'), '// swift v2\n');
    assert.notEqual(computeNativeSourceHash(root), hashBefore);
    const third = await ensureMacAudioHelper({ pluginRoot: root, stateDir: dataDir, deps });
    assert.equal(third.ok, true);
    assert.equal(third.method, 'compiled');
    assert.equal(compileCount, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('ensureMacAudioHelper falls back to download when swiftc is unavailable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pdj-dl-root-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'pdj-dl-data-'));
  let downloaded = false;
  try {
    mkdirSync(join(root, 'native'), { recursive: true });
    writeFileSync(join(root, 'plugin.json'), JSON.stringify({ version: '2.0.0' }));
    writeFileSync(join(root, 'native', 'promptdj-audio.swift'), '// swift\n');
    writeFileSync(join(root, 'native', 'Info.plist.template'), '<plist/>\n');

    const res = await ensureMacAudioHelper({
      pluginRoot: root,
      stateDir: dataDir,
      deps: {
        platform: 'darwin',
        hasSwiftc: async () => false,
        download: async ({ stagingAppDir }) => {
          downloaded = true;
          const binDir = join(stagingAppDir, 'Contents', 'MacOS');
          mkdirSync(binDir, { recursive: true });
          const bin = join(binDir, 'PromptDjAudio');
          writeFileSync(bin, '#!/bin/sh\n');
          chmodSync(bin, 0o755);
        },
      },
    });
    assert.equal(downloaded, true);
    assert.equal(res.ok, true);
    assert.equal(res.method, 'downloaded');
    assert.equal(getReleaseAssetUrls('2.0.0')[0].archiveUrl.includes('/v2.0.0/'), true);
    assert.equal(getReleaseAssetUrls('2.0.0')[0].shaUrl.endsWith('.sha256'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('runtime getStateDir prefers explicit dataDir and PLUGIN_DATA and migrates legacy sidecar config', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'pdj-home-'));
  try {
    assert.equal(getStateDir({ dataDir: '/tmp/custom-data', env: { PLUGIN_DATA: '/tmp/env-data' } }), '/tmp/custom-data');
    assert.equal(getStateDir({ env: { PLUGIN_DATA: '/tmp/env-data' } }), '/tmp/env-data');

    const legacyDir = getLegacySidecarStateDir(fakeHome);
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'config.json'), JSON.stringify({ preset: 'pulse', palette: 'ember' }));

    const newStateDir = join(fakeHome, '.gemini', 'antigravity', 'plugin_data', 'prompt-dj');
    const migrated = loadConfig(newStateDir, { home: fakeHome });
    assert.equal(migrated.preset, 'pulse');
    assert.equal(migrated.palette, 'ember');
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
