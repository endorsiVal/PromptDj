import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validatePluginDir } from '../src/core/manifest_check.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('plugin.json, sidecar.json, skill, and logo pass strict validation', () => {
  const result = validatePluginDir(ROOT);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.ok, true);
  assert.equal(result.manifest.name, 'prompt-dj');
  assert.equal(result.manifest.displayName, 'PromptDj');
  assert.equal(result.manifest.license, 'MIT');
});

test('logo.svg is a valid 1:1 square SVG', () => {
  const svg = readFileSync(join(ROOT, 'assets', 'logo.svg'), 'utf8');
  assert.match(svg, /<svg[^>]*viewBox="0 0 128 128"/);
  assert.match(svg, /width="128"/);
  assert.match(svg, /height="128"/);
});

test('security invariants: no shell:true, no disk audio writes, no network upload in native/bridge', () => {
  const files = [
    'native/promptdj-audio.swift',
    'src/bridge/audio_client.mjs',
    'src/bridge/bridge_daemon.mjs',
    'src/bridge/ws_client.mjs',
    'src/renderer/visualizer.js',
  ];
  for (const rel of files) {
    const content = readFileSync(join(ROOT, rel), 'utf8');
    assert.equal(/shell\s*:\s*true/.test(content), false, `${rel} must not use shell: true`);
    assert.equal(/\.wav\b|\.mp3\b|\.m4a\b|AVAudioFile|ExtAudioFile/i.test(content), false, `${rel} must never write audio files`);
    assert.equal(/\bfetch\s*\(\s*['"]https?:/i.test(content), false, `${rel} must not upload data over HTTP`);
  }
  assert.equal(existsSync(join(ROOT, 'native', 'Info.plist.template')), true);
  const plist = readFileSync(join(ROOT, 'native', 'Info.plist.template'), 'utf8');
  assert.match(plist, /NSAudioCaptureUsageDescription/);
  assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/);
});

test('package.json declares zero runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});
