#!/usr/bin/env node
/**
 * Zero-dependency loopback preview server for both:
 *   - `/`       -> demo/index.html (snow bar mounted directly on mock Antigravity composer)
 *   - `/studio` -> Simulated Antigravity MCP Apps host wrapping `ui://prompt-dj/studio.html`
 *   - `/studio-raw` -> Raw single-file PromptDj Studio HTML
 */
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDemoFrame, packFrameArray } from '../src/core/audio_math.mjs';
import { readPluginVersion } from '../src/bridge/runtime.mjs';
import { buildStudioHtml } from '../src/mcp/studio_html.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const PORT = Number(process.env.PORT || 4173);
const VERSION = readPluginVersion(ROOT);
const START_MS = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function buildStudioHostHarnessHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>PromptDj Studio — MCP App Host Preview</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif; background: #070c17; color: #e2e8f0; }
  body[data-theme="light"] { background: #e2e8f0; color: #0f172a; }
  .bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 16px; border-bottom: 1px solid rgba(148,163,184,0.22); font-size: 12px; flex-wrap: wrap; }
  .group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  button { appearance: none; border: 1px solid rgba(148,163,184,0.3); background: rgba(148,163,184,0.12); color: inherit; padding: 4px 10px; border-radius: 8px; font-size: 11.5px; cursor: pointer; font-weight: 500; }
  button.active { background: #38bdf8; border-color: #38bdf8; color: #0b1120; font-weight: 600; }
  .wrap { padding: 14px 16px 24px; display: flex; justify-content: center; }
  iframe { width: 100%; max-width: 820px; height: 700px; border: 1px solid rgba(148,163,184,0.24); border-radius: 16px; background: transparent; }
</style>
</head>
<body data-theme="dark">
  <div class="bar">
    <strong>Simulated Antigravity MCP App Host</strong>
    <div class="group">
      <button id="tDark" class="active">Dark</button>
      <button id="tLight">Light</button>
      <button id="sLive">Simulate Live Mac</button>
      <button id="sPerm">Simulate Permission</button>
      <button id="sDemo" class="active">Simulate Demo</button>
    </div>
  </div>
  <div class="wrap">
    <iframe id="frame" src="/studio-raw" title="PromptDj Studio MCP App"></iframe>
  </div>
<script>
(function () {
  const frame = document.getElementById('frame');
  let theme = 'dark';
  let simState = 'demo';
  let cfg = { enabled: true, preset: 'drift', palette: 'frost', source: 'auto', sensitivity: 1.15, snowParticles: true, keepBarWhenSnowOff: true };
  let cdp = { available: false, connected: false, launcherInstalled: false, watcherInstalled: false };
  const t0 = performance.now();

  function hostCtx() {
    return {
      theme,
      styles: {
        variables: theme === 'light'
          ? { '--color-background-primary': '#f1f5f9', '--color-background-secondary': 'rgba(255,255,255,0.94)', '--color-text-primary': '#0f172a', '--color-text-secondary': '#475569' }
          : { '--color-background-primary': '#0a101f', '--color-background-secondary': 'rgba(15,23,42,0.88)', '--color-text-primary': '#f1f5f9', '--color-text-secondary': '#94a3b8' },
      },
    };
  }

  function statusObj() {
    if (simState === 'listening') return { state: 'listening', backend: 'coreaudio', sampleRate: 48000, hint: '', error: '' };
    if (simState === 'permission_needed') return { state: 'permission_needed', backend: 'coreaudio', sampleRate: 0, hint: 'Enable PromptDj Audio in System Settings → Privacy & Security → Screen & System Audio Recording.', error: '' };
    return { state: 'demo', backend: 'demo', sampleRate: 48000, hint: '', error: '' };
  }

  function localPackedDemoFrame() {
    const t = Math.max(0, (performance.now() - t0) / 1000);
    const bpm = 118;
    const beats = (t * bpm) / 60;
    const beatPhase = beats % 1;
    const barBeat = Math.floor(beats) % 4;
    const kick = Math.pow(Math.max(0, 1 - beatPhase * 3.8), 2.4);
    const snare = (barBeat === 1 || barBeat === 3) ? Math.pow(Math.max(0, 1 - ((beatPhase + 0.5) % 1) * 5.8), 2.8) * 0.72 : 0;
    const hat = Math.pow(Math.max(0, 1 - ((t * bpm / 15) % 1) * 5.0), 2.4) * 0.44;
    const dropMod = 0.78 + 0.22 * Math.sin(t * 0.35);
    const bands = new Array(48);
    let sum = 0;
    const chordShift = 0.08 * Math.sin(t * 0.68);
    for (let i = 0; i < 48; i++) {
      const u = i / 47;
      const sub = Math.exp(-u * 6.5) * (0.24 + kick * 0.76);
      const bass = Math.exp(-(((u - 0.16) / 0.12) ** 2)) * (0.22 + 0.44 * Math.abs(Math.sin(t * 2.1 + barBeat * 0.7)));
      const chord = Math.exp(-(((u - (0.45 + chordShift)) / 0.17) ** 2)) * (0.18 + 0.32 * (0.5 + 0.5 * Math.sin(t * 3.4 + i * 0.35)) + snare * 0.34);
      const shim = Math.exp(-(((u - 0.78) / 0.16) ** 2)) * (0.12 + hat * 0.62 + 0.18 * (0.5 + 0.5 * Math.sin(t * 6.2 + i * 0.9)));
      const val = Math.min(1, Math.max(0, (sub + bass + chord + shim) * dropMod));
      bands[i] = val;
      sum += val;
    }
    const q = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000);
    const avg = (a, b) => bands.slice(a, b).reduce((s, x) => s + x, 0) / Math.max(1, b - a);
    const rms = Math.min(1, (sum / 48) * 1.65);
    const peak = Math.min(1, Math.max(rms, kick * 0.94 * dropMod));
    const beat = Math.min(1, Math.max(kick * 0.92, snare * 0.62));
    return [q(rms), q(peak), q(beat), q(avg(0, 9)), q(avg(9, 33)), q(avg(33, 48)), q(0.42), ...bands.map(q)];
  }

  async function handleTool(name, args) {
    if (name === 'configure') {
      cfg = { ...cfg, ...(args || {}) };
      return { content: [{ type: 'text', text: 'Updated.' }], structuredContent: { ok: true, config: cfg, status: statusObj(), cdp, platform: 'darwin' } };
    }
    if (name === 'setup_macos') {
      const action = args && args.action;
      let msg = 'Completed ' + action;
      if (action === 'enable_snow_bar') { cdp.launcherInstalled = true; msg = 'Created launcher at ~/Applications/Antigravity (PromptDj).app'; }
      if (action === 'open_audio_settings') msg = 'Opened System Settings → Screen & System Audio Recording.';
      if (action === 'restart_audio') { simState = 'listening'; msg = 'Restarted PromptDj audio engine.'; }
      if (action === 'provision_audio') msg = 'PromptDjAudio.app verified and ready.';
      return { content: [{ type: 'text', text: msg }], structuredContent: { ok: true, message: msg, state: { ok: true, config: cfg, status: statusObj(), cdp, platform: 'darwin' } } };
    }
    if (name === 'poll_frame') {
      return { content: [{ type: 'text', text: 'ok' }], structuredContent: { ok: true, packed: localPackedDemoFrame(), active: cfg.enabled && cfg.source !== 'off', status: statusObj(), config: cfg, cdp, platform: 'darwin' } };
    }
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: { ok: true, config: cfg, status: statusObj(), cdp, platform: 'darwin' } };
  }

  window.addEventListener('message', async (evt) => {
    const msg = evt.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
    if (msg.method === 'ui/initialize') {
      evt.source.postMessage({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2026-01-26', hostContext: hostCtx() } }, '*');
    } else if (msg.method === 'tools/call') {
      const res = await handleTool(msg.params.name, msg.params.arguments);
      evt.source.postMessage({ jsonrpc: '2.0', id: msg.id, result: res }, '*');
    } else if (msg.method === 'ui/notifications/size-changed' && msg.params && msg.params.height) {
      frame.style.height = Math.min(780, Math.max(540, msg.params.height + 12)) + 'px';
    }
  });

  function setTheme(next) {
    theme = next;
    document.body.dataset.theme = next;
    document.getElementById('tDark').classList.toggle('active', next === 'dark');
    document.getElementById('tLight').classList.toggle('active', next === 'light');
    frame.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: hostCtx() }, '*');
  }

  function setSim(next) {
    simState = next;
    document.getElementById('sLive').classList.toggle('active', next === 'listening');
    document.getElementById('sPerm').classList.toggle('active', next === 'permission_needed');
    document.getElementById('sDemo').classList.toggle('active', next === 'demo');
  }

  document.getElementById('tDark').addEventListener('click', () => setTheme('dark'));
  document.getElementById('tLight').addEventListener('click', () => setTheme('light'));
  document.getElementById('sLive').addEventListener('click', () => setSim('listening'));
  document.getElementById('sPerm').addEventListener('click', () => setSim('permission_needed'));
  document.getElementById('sDemo').addEventListener('click', () => setSim('demo'));
})();
</script>
</body>
</html>`;
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/favicon.ico') {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    res.end(readFileSync(resolve(ROOT, 'assets', 'logo.svg')));
    return;
  }
  if (urlPath === '/studio') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(buildStudioHostHarnessHtml());
    return;
  }
  if (urlPath === '/studio-raw') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(buildStudioHtml({ version: VERSION }));
    return;
  }
  if (urlPath === '/api/demo-frame') {
    const elapsed = (Date.now() - START_MS) / 1000;
    const frame = generateDemoFrame(elapsed);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ packed: packFrameArray(frame), active: true }));
    return;
  }

  const rel = urlPath === '/' ? 'demo/index.html' : urlPath.replace(/^\/+/, '');
  const full = resolve(ROOT, rel);
  if (!full.startsWith(ROOT) || !existsSync(full)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = extname(full);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  res.end(readFileSync(full));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`PromptDj demo: http://127.0.0.1:${PORT}  |  Studio MCP App: http://127.0.0.1:${PORT}/studio`);
});
