import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { packageMarketplaceBundle } from '../scripts/package-marketplace.mjs';
import { validatePluginDir } from '../src/core/manifest_check.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('plugin.json, mcp_config.json, scripts, skill, README, and logo pass strict Marketplace validation', () => {
  const result = validatePluginDir(ROOT, { strict: true });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.ok, true);
  assert.equal(result.manifest.name, 'prompt-dj');
  assert.equal(result.manifest.displayName, 'PromptDj');
  assert.equal(result.manifest.version, '2.0.0');
  assert.equal(result.manifest.license, 'MIT');
  assert.ok(result.manifest.description.length >= 120 && result.manifest.description.length <= 160);
  assert.equal(existsSync(join(ROOT, 'sidecars')), false, 'legacy sidecars/ must be removed for Marketplace');

  const mcpCfg = JSON.parse(readFileSync(join(ROOT, 'mcp_config.json'), 'utf8'));
  const srv = mcpCfg.mcpServers['prompt-dj'];
  assert.equal(srv.command, 'node');
  assert.ok(srv.args.includes('${PLUGIN_ROOT}/scripts/mcp-server.mjs'));
  assert.ok(srv.args.includes('${PLUGIN_DATA}'));
  assert.equal(srv.env, undefined, 'must not duplicate PLUGIN_ROOT/PLUGIN_DATA in env');
  assert.equal(mcpCfg.variables, undefined, 'must not define root-level variables');
});

test('validator rejects duplicated PLUGIN_ROOT env, root variables, and non-Marketplace files', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'pdj-val-'));
  try {
    writeFileSync(
      join(tmp, 'plugin.json'),
      JSON.stringify({
        name: 'sample-plugin',
        displayName: 'Sample',
        version: '1.0.0',
        description: 'A sample plugin description that is carefully written to sit cleanly inside the recommended Marketplace character range.',
        suggestedPrompts: ['Try sample'],
        author: { name: 'Tester' },
        logo: 'assets/logo.svg',
      }),
    );
    mkdirSync(join(tmp, 'assets'), { recursive: true });
    writeFileSync(join(tmp, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128"></svg>');
    writeFileSync(join(tmp, 'README.md'), '# Sample\n');
    writeFileSync(join(tmp, 'mcp.json'), '{}');
    mkdirSync(join(tmp, 'skills', 'sample-plugin'), { recursive: true });
    writeFileSync(join(tmp, 'skills', 'sample-plugin', 'SKILL.md'), '---\nname: sample-plugin\ndescription: Test skill\n---\n');
    writeFileSync(
      join(tmp, 'mcp_config.json'),
      JSON.stringify({
        variables: {},
        mcpServers: {
          demo: {
            command: 'node',
            args: ['${PLUGIN_ROOT}/scripts/missing.mjs'],
            env: { PLUGIN_ROOT: '${PLUGIN_ROOT}', PLUGIN_DATA: '${PLUGIN_DATA}' },
          },
        },
      }),
    );

    const res = validatePluginDir(tmp, { strict: true });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('variables must be scoped')));
    assert.ok(res.errors.some((e) => e.includes('must not duplicate PLUGIN_ROOT')));
    assert.ok(res.errors.some((e) => e.includes('must not duplicate PLUGIN_DATA')));
    assert.ok(res.errors.some((e) => e.includes('missing file: scripts/missing.mjs')));
    assert.ok(res.warnings.some((w) => w.includes('mcp.json')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('logo.svg is a valid 1:1 square SVG >= 128x128', () => {
  const svg = readFileSync(join(ROOT, 'assets', 'logo.svg'), 'utf8');
  assert.match(svg, /<svg[^>]*viewBox="0 0 128 128"/);
  assert.match(svg, /width="128"/);
  assert.match(svg, /height="128"/);
});

test('security invariants: no shell:true, no disk audio writes, no network upload, no console.log in MCP path', () => {
  const securityFiles = [
    'native/promptdj-audio.swift',
    'src/bridge/audio_client.mjs',
    'src/bridge/audio_provisioner.mjs',
    'src/bridge/bridge_daemon.mjs',
    'src/bridge/ipc_controller.mjs',
    'src/bridge/ws_client.mjs',
    'src/renderer/visualizer.js',
    'src/mcp/server.mjs',
    'scripts/mcp-server.mjs',
  ];
  for (const rel of securityFiles) {
    const content = readFileSync(join(ROOT, rel), 'utf8');
    assert.equal(/shell\s*:\s*true/.test(content), false, `${rel} must not use shell: true`);
    assert.equal(/\.wav\b|\.mp3\b|\.m4a\b|AVAudioFile|ExtAudioFile/i.test(content), false, `${rel} must never write audio files`);
    assert.equal(/\bfetch\s*\(\s*['"]https?:/i.test(content), false, `${rel} must not upload data over HTTP`);
  }

  const mcpFiles = [
    'src/bridge/runtime.mjs',
    'src/bridge/audio_client.mjs',
    'src/bridge/audio_provisioner.mjs',
    'src/bridge/bridge_daemon.mjs',
    'src/bridge/ipc_controller.mjs',
    'src/mcp/server.mjs',
    'scripts/mcp-server.mjs',
  ];
  for (const rel of mcpFiles) {
    const content = readFileSync(join(ROOT, rel), 'utf8');
    assert.equal(/\bconsole\.log\s*\(/.test(content), false, `${rel} must never write to stdout via console.log`);
  }

  const plist = readFileSync(join(ROOT, 'native', 'Info.plist.template'), 'utf8');
  assert.match(plist, /NSAudioCaptureUsageDescription/);
  assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/);
  assert.match(plist, /<key>CFBundleShortVersionString<\/key>\s*<string>2\.0\.0<\/string>/);
});

test('package.json declares zero runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.0.0');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

test('packageMarketplaceBundle produces a clean zip with 0755 scripts', () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'pdj-pkg-'));
  try {
    const result = packageMarketplaceBundle({ pluginRoot: ROOT, outDir: tmpOut });
    assert.equal(result.ok, true);
    assert.equal(result.zipName, 'PromptDj-plugin-v2.0.0.zip');
    assert.ok(result.size > 5000 && result.size < 10 * 1024 * 1024);

    const checkPy = `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as zf:
    names = zf.namelist()
    assert 'plugin.json' in names
    assert 'mcp_config.json' in names
    assert 'scripts/mcp-server.mjs' in names
    assert not any(n.startswith(('tests/', 'demo/', '.github/', 'sidecars/')) for n in names)
    for info in zf.infolist():
        if info.filename.startswith('scripts/'):
            mode = (info.external_attr >> 16) & 0o777
            assert mode == 0o755, f'{info.filename} mode={oct(mode)}'
print('OK')
`;
    const out = execFileSync('python3', ['-c', checkPy, result.zipPath], { encoding: 'utf8' });
    assert.equal(out.trim(), 'OK');
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});
