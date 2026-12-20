import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildWatcherPlist } from '../scripts/enable_cdp.mjs';
import { AudioStreamClient, buildHelperSocketPath } from '../src/bridge/audio_client.mjs';
import {
  candidateDevToolsPortFiles,
  parseDevToolsPortContent,
  selectAntigravityTargets,
} from '../src/bridge/cdp_discovery.mjs';
import { loadConfig, saveConfig } from '../src/bridge/runtime.mjs';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/core/config.mjs';

test('CDP discovery parses ports and picks only Antigravity renderer pages', () => {
  assert.deepEqual(parseDevToolsPortContent('9333\n/devtools/browser/abc\n'), {
    port: 9333,
    browserPath: '/devtools/browser/abc',
  });
  assert.equal(parseDevToolsPortContent('invalid'), null);
  assert.equal(parseDevToolsPortContent('99999'), null);

  const macFiles = candidateDevToolsPortFiles({ platform: 'darwin', home: '/Users/alice', env: {} });
  assert.ok(macFiles[0].includes('Library/Application Support/Antigravity/DevToolsActivePort'));

  const envOverride = candidateDevToolsPortFiles({ platform: 'darwin', home: '/Users/alice', env: { AG_CDP_PORT: '9444' } });
  assert.deepEqual(envOverride[0], { directPort: 9444 });

  const targets = selectAntigravityTargets([
    { id: '1', type: 'page', url: 'devtools://devtools/bundled/inspector.html', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/a' },
    { id: '2', type: 'worker', url: 'file:///app', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/b' },
    { id: '3', type: 'page', url: 'https://antigravity.local/app', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/c' },
  ]);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].id, '3');
});

test('config normalize/save/load persists safely in state directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdj-cfg-'));
  try {
    assert.deepEqual(loadConfig(dir), DEFAULT_CONFIG);
    const saved = saveConfig({ preset: 'aurora', palette: 'prism', sensitivity: 9.9, badKey: true }, dir);
    assert.equal(saved.preset, 'aurora');
    assert.equal(saved.palette, 'prism');
    assert.equal(saved.sensitivity, 2.6);
    assert.equal(saved.badKey, undefined);
    assert.deepEqual(loadConfig(dir), saved);
    assert.equal(normalizeConfig({ preset: 'nope' }).preset, 'drift');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildWatcherPlist emits valid escaped LaunchAgent XML', () => {
  const xml = buildWatcherPlist({
    label: 'io.github.endorsival.promptdj.cdp-watcher',
    scriptPath: '/Users/a&b/scripts/mac_cdp_watcher.jxa',
    logPath: '/tmp/pdj.log',
  });
  assert.match(xml, /<key>Label<\/key>/);
  assert.match(xml, /a&amp;b\/scripts\/mac_cdp_watcher\.jxa/);
  assert.match(xml, /<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
});

test('AudioStreamClient emits demo frames and parses Unix domain socket NDJSON', async () => {
  const client = new AudioStreamClient({ pluginRoot: '/nonexistent', source: 'demo', fps: 60 });
  const frames = [];
  client.on('frame', (f) => frames.push(f));
  client.start();
  await new Promise((r) => setTimeout(r, 90));
  client.stop();
  assert.ok(frames.length >= 2, `expected >= 2 demo frames, got ${frames.length}`);
  assert.equal(frames[0].bands.length, 48);

  // Verify Unix domain socket NDJSON framing directly
  const sockPath = buildHelperSocketPath();
  assert.ok(sockPath.length < 100, 'socket path must fit macOS 104-byte sun_path limit');
  const sockClient = new AudioStreamClient({ pluginRoot: '/nonexistent', source: 'auto' });
  const received = [];
  sockClient.on('status', (s) => received.push(s));
  sockClient.on('frame', (f) => received.push(f));
  const server = net.createServer((sock) => {
    sockClient.clientSocket = sock;
    sock.setEncoding('utf8');
    sock.on('data', (d) => sockClient._onSocketData(d));
  });
  await new Promise((r) => server.listen(sockPath, r));
  const writer = net.createConnection(sockPath);
  await new Promise((r) => writer.once('connect', r));
  writer.write('{"type":"status","state":"listening","backend":"coreaudio","sampleRate":48000}\n');
  writer.write('{"type":"frame","t":10,"r":400,"p":800,"b":500,"l":600,"m":300,"h":200,"c":350,"s":[100,200,300,400]}\n');
  await new Promise((r) => setTimeout(r, 40));
  writer.destroy();
  await new Promise((r) => server.close(r));
  rmSync(sockPath, { force: true });
  assert.equal(received.some((m) => m.state === 'listening'), true);
  assert.equal(received.some((m) => m.type === 'frame' && m.rms === 0.4), true);
});
