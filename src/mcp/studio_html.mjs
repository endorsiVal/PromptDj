/**
 * Self-contained single-file HTML generator for the PromptDj Studio MCP App
 * (`ui://prompt-dj/studio.html`, MIME `text/html;profile=mcp-app`).
 *
 * Strictly zero external network fetches, fonts, or CDN URLs so it runs cleanly
 * under Antigravity's default-deny MCP App CSP sandbox.
 */

export function buildStudioHtml({ version = '2.0.0' } = {}) {
  const safeVersion = String(version).replace(/[^0-9a-zA-Z.-]/g, '');
  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>PromptDj Studio</title>
<style>
  :root {
    --pdj-bg: var(--color-background-primary, #0a101f);
    --pdj-surface: var(--color-background-secondary, rgba(15, 23, 42, 0.86));
    --pdj-surface-strong: var(--color-background-tertiary, rgba(18, 28, 49, 0.96));
    --pdj-border: var(--color-border-primary, rgba(148, 197, 255, 0.16));
    --pdj-text: var(--color-text-primary, #f1f5f9);
    --pdj-muted: var(--color-text-secondary, rgba(148, 163, 184, 0.92));
    --pdj-accent: #38bdf8;
    --pdj-accent-2: #a5b4fc;
    --pdj-composer-bg: rgba(15, 23, 42, 0.92);
    --pdj-composer-border: rgba(186, 230, 253, 0.24);
    --pdj-chip-bg: rgba(148, 163, 184, 0.1);
    --pdj-chip-hover: rgba(56, 189, 248, 0.16);
    --pdj-chip-active-bg: rgba(56, 189, 248, 0.24);
    --pdj-chip-active-border: rgba(125, 211, 252, 0.72);
    --pdj-chip-active-text: #f0f9ff;
    --pdj-btn-primary-bg: linear-gradient(135deg, #38bdf8, #818cf8);
    --pdj-btn-primary-text: #0b1120;
    --pdj-warn-bg: rgba(251, 191, 36, 0.12);
    --pdj-warn-border: rgba(251, 191, 36, 0.34);
    --pdj-shadow: 0 18px 42px rgba(2, 6, 23, 0.42);
    --pdj-font: var(--font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif);
  }

  html[data-theme="light"] {
    --pdj-bg: var(--color-background-primary, #f1f5f9);
    --pdj-surface: var(--color-background-secondary, rgba(255, 255, 255, 0.92));
    --pdj-surface-strong: var(--color-background-tertiary, #ffffff);
    --pdj-border: var(--color-border-primary, rgba(15, 23, 42, 0.11));
    --pdj-text: var(--color-text-primary, #0f172a);
    --pdj-muted: var(--color-text-secondary, rgba(71, 85, 105, 0.94));
    --pdj-accent: #0284c7;
    --pdj-accent-2: #4f46e5;
    --pdj-composer-bg: #ffffff;
    --pdj-composer-border: rgba(14, 116, 144, 0.22);
    --pdj-chip-bg: rgba(15, 23, 42, 0.05);
    --pdj-chip-hover: rgba(2, 132, 199, 0.1);
    --pdj-chip-active-bg: rgba(2, 132, 199, 0.14);
    --pdj-chip-active-border: rgba(2, 132, 199, 0.56);
    --pdj-chip-active-text: #0369a1;
    --pdj-btn-primary-bg: linear-gradient(135deg, #0284c7, #4f46e5);
    --pdj-btn-primary-text: #ffffff;
    --pdj-warn-bg: rgba(245, 158, 11, 0.12);
    --pdj-warn-border: rgba(217, 119, 6, 0.34);
    --pdj-shadow: 0 12px 30px rgba(15, 23, 42, 0.1);
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--pdj-bg);
    color: var(--pdj-text);
    font-family: var(--pdj-font);
    font-size: 13px;
    line-height: 1.4;
    -webkit-font-smoothing: antialiased;
  }

  .shell {
    max-width: 780px;
    margin: 0 auto;
    padding: 13px 16px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 11px;
  }

  .logo {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    flex-shrink: 0;
  }

  .brand-title {
    font-size: 15.5px;
    font-weight: 650;
    letter-spacing: -0.02em;
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .ver {
    font-size: 10px;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--pdj-chip-bg);
    color: var(--pdj-muted);
  }

  .brand-sub {
    font-size: 11.5px;
    color: var(--pdj-muted);
  }

  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 11px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    background: var(--pdj-surface);
    border: 1px solid var(--pdj-border);
    white-space: nowrap;
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #64748b;
  }
  .dot[data-state="listening"] { background: #38bdf8; box-shadow: 0 0 9px rgba(56, 189, 248, 0.85); }
  .dot[data-state="demo"] { background: #a78bfa; box-shadow: 0 0 9px rgba(167, 139, 250, 0.8); }
  .dot[data-state="provisioning_audio"], .dot[data-state="starting"], .dot[data-state="requesting_permission"] {
    background: #38bdf8;
    animation: pdj-pulse 1.1s ease-in-out infinite;
  }
  .dot[data-state="permission_needed"], .dot[data-state="missing_helper"], .dot[data-state="error"] {
    background: #fbbf24;
    box-shadow: 0 0 9px rgba(251, 191, 36, 0.85);
  }
  @keyframes pdj-pulse { 0%, 100% { opacity: 0.45; } 50% { opacity: 1; } }

  .card {
    background: var(--pdj-surface);
    border: 1px solid var(--pdj-border);
    border-radius: 15px;
    padding: 12px 13px;
    box-shadow: var(--pdj-shadow);
  }

  /* Live Snow Bar Stage */
  .stage {
    position: relative;
    padding: 96px 14px 13px;
    border-radius: 16px;
    overflow: hidden;
    background:
      radial-gradient(ellipse 80% 65% at 50% 88%, rgba(56, 189, 248, 0.16), transparent 68%),
      linear-gradient(180deg, rgba(15, 23, 42, 0.72), rgba(10, 16, 31, 0.94));
    border: 1px solid var(--pdj-border);
    box-shadow: var(--pdj-shadow);
  }

  html[data-theme="light"] .stage {
    background:
      radial-gradient(ellipse 80% 65% at 50% 88%, rgba(2, 132, 199, 0.12), transparent 68%),
      linear-gradient(180deg, #e2e8f0, #f8fafc);
  }

  .composer-mock {
    position: relative;
    border-radius: 13px;
    background: var(--pdj-composer-bg);
    border: 1px solid var(--pdj-composer-border);
    padding: 11px 13px 10px;
    box-shadow: 0 12px 28px rgba(2, 6, 23, 0.25);
  }

  html[data-theme="light"] .composer-mock {
    box-shadow: 0 8px 22px rgba(15, 23, 42, 0.08);
  }

  .snow-canvas {
    position: absolute;
    left: -12px;
    right: -12px;
    top: -88px;
    width: calc(100% + 24px);
    height: 100px;
    pointer-events: none;
    display: block;
  }

  .composer-text {
    font-size: 12.5px;
    color: var(--pdj-muted);
    margin-bottom: 8px;
    user-select: none;
  }

  .composer-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .meters {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 10.5px;
    color: var(--pdj-muted);
  }

  .meter {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .meter-track {
    display: inline-block;
    width: 44px;
    height: 5px;
    border-radius: 999px;
    background: var(--pdj-chip-bg);
    border: 1px solid var(--pdj-border);
    overflow: hidden;
    vertical-align: middle;
  }

  .meter-fill {
    display: block;
    height: 100%;
    width: 0%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--pdj-accent), var(--pdj-accent-2));
    transition: width 55ms linear;
  }

  .send-chip {
    width: 24px;
    height: 24px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--pdj-btn-primary-bg);
    color: var(--pdj-btn-primary-text);
    font-weight: 700;
    font-size: 12px;
  }

  /* Controls */
  .controls-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  @media (max-width: 560px) {
    .controls-grid { grid-template-columns: 1fr; }
  }

  .ctrl-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .ctrl-label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .ctrl-label {
    font-size: 10.5px;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--pdj-muted);
  }

  .seg {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
  }
  .seg-5 { grid-template-columns: repeat(5, 1fr); }

  .chip {
    appearance: none;
    border: 1px solid var(--pdj-border);
    background: var(--pdj-chip-bg);
    color: var(--pdj-text);
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    padding: 6px 4px;
    border-radius: 9px;
    cursor: pointer;
    transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
    white-space: nowrap;
  }

  .chip:hover { background: var(--pdj-chip-hover); }
  .chip[aria-pressed="true"] {
    background: var(--pdj-chip-active-bg);
    border-color: var(--pdj-chip-active-border);
    color: var(--pdj-chip-active-text);
    font-weight: 650;
  }

  .slider {
    width: 100%;
    accent-color: var(--pdj-accent);
    cursor: pointer;
    height: 6px;
  }

  .toggles-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 2px;
  }

  .toggles-bar .chip {
    padding: 6px 12px;
  }

  /* Readiness card */
  .setup-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .setup-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    padding: 8px 11px;
    border-radius: 11px;
    background: var(--pdj-surface-strong);
    border: 1px solid var(--pdj-border);
  }

  .setup-row[data-warn="1"] {
    background: var(--pdj-warn-bg);
    border-color: var(--pdj-warn-border);
  }

  .setup-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 180px;
    flex: 1;
  }

  .setup-title {
    font-weight: 650;
    font-size: 12.5px;
  }

  .setup-desc {
    font-size: 11px;
    color: var(--pdj-muted);
  }

  .btn-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .btn {
    appearance: none;
    border: 1px solid var(--pdj-border);
    background: var(--pdj-chip-bg);
    color: var(--pdj-text);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    padding: 6px 11px;
    border-radius: 9px;
    cursor: pointer;
    transition: filter 140ms ease, background-color 140ms ease;
    white-space: nowrap;
  }
  .btn:hover { background: var(--pdj-chip-hover); }
  .btn-primary {
    border: 0;
    background: var(--pdj-btn-primary-bg);
    color: var(--pdj-btn-primary-text);
  }
  .btn-primary:hover { filter: brightness(1.07); }

  .toast {
    display: none;
    font-size: 11.5px;
    padding: 8px 11px;
    border-radius: 10px;
    background: var(--pdj-chip-active-bg);
    border: 1px solid var(--pdj-chip-active-border);
    color: var(--pdj-text);
  }
  .toast.visible { display: block; }

  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--pdj-muted);
    padding: 0 2px;
  }
</style>
</head>
<body>
<div class="shell">
  <header class="header">
    <div class="brand">
      <svg class="logo" viewBox="0 0 128 128" width="36" height="36" aria-hidden="true">
        <defs>
          <linearGradient id="lbg" x1="16" y1="12" x2="112" y2="116" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e1b4b"/>
          </linearGradient>
          <linearGradient id="lwave" x1="20" y1="64" x2="108" y2="64" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#7dd3fc"/><stop offset="50%" stop-color="#e0f2fe"/><stop offset="100%" stop-color="#c4b5fd"/>
          </linearGradient>
        </defs>
        <rect x="6" y="6" width="116" height="116" rx="28" fill="url(#lbg)" stroke="#93c5fd" stroke-opacity="0.3" stroke-width="2"/>
        <rect x="26" y="62" width="8" height="24" rx="4" fill="url(#lwave)"/>
        <rect x="40" y="47" width="8" height="39" rx="4" fill="url(#lwave)"/>
        <rect x="54" y="34" width="8" height="52" rx="4" fill="url(#lwave)"/>
        <rect x="68" y="44" width="8" height="42" rx="4" fill="url(#lwave)"/>
        <rect x="82" y="29" width="8" height="57" rx="4" fill="url(#lwave)"/>
        <rect x="96" y="52" width="7" height="34" rx="3.5" fill="url(#lwave)"/>
        <rect x="22" y="86" width="84" height="16" rx="6" fill="#0b1120" fill-opacity="0.65" stroke="#bae6fd" stroke-opacity="0.55" stroke-width="1.6"/>
      </svg>
      <div>
        <div class="brand-title">PromptDj Studio <span class="ver">v${safeVersion}</span></div>
        <div class="brand-sub">Live macOS system audio snow bar visualizer</div>
      </div>
    </div>
    <div class="status-pill" id="statusPill">
      <span class="dot" id="statusDot" data-state="demo"></span>
      <span id="statusText">Connecting…</span>
    </div>
  </header>

  <section class="stage" aria-label="Live snow bar preview">
    <div class="composer-mock">
      <canvas class="snow-canvas" id="snowCanvas"></canvas>
      <div class="composer-text">Ask anything, or type /prompt-dj to customize your audio snow bar…</div>
      <div class="composer-foot">
        <div class="meters">
          <span class="meter">Bass <span class="meter-track"><span class="meter-fill" id="mBass"></span></span></span>
          <span class="meter">Mid <span class="meter-track"><span class="meter-fill" id="mMid"></span></span></span>
          <span class="meter">High <span class="meter-track"><span class="meter-fill" id="mHigh"></span></span></span>
        </div>
        <span class="send-chip" aria-hidden="true">↑</span>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="controls-grid">
      <div class="ctrl-group">
        <span class="ctrl-label">Visualizer Preset</span>
        <div class="seg" id="presetRow"></div>
      </div>
      <div class="ctrl-group">
        <span class="ctrl-label">Color Palette</span>
        <div class="seg seg-5" id="paletteRow"></div>
      </div>
      <div class="ctrl-group">
        <span class="ctrl-label">Audio Source</span>
        <div class="seg" id="sourceRow"></div>
      </div>
      <div class="ctrl-group">
        <div class="ctrl-label-row">
          <span class="ctrl-label">Sensitivity</span>
          <span id="sensVal" style="font-size:11px;font-weight:600;color:var(--pdj-muted);">1.15x</span>
        </div>
        <input class="slider" id="sensSlider" type="range" min="0.4" max="2.4" step="0.05" value="1.15" />
        <div class="toggles-bar">
          <button type="button" class="chip" id="snowBtn" aria-pressed="true">Snow Sparks: On</button>
          <button type="button" class="chip" id="keepBtn" aria-pressed="true">Year-Round Rim</button>
          <button type="button" class="chip" id="pauseBtn">Pause</button>
        </div>
      </div>
    </div>
  </section>

  <section class="card setup-list" aria-label="macOS and Prompt Snow Bar setup">
    <div class="setup-row" id="macAudioRow" data-warn="0">
      <div class="setup-meta">
        <div class="setup-title" id="macAudioTitle">macOS System Audio Engine</div>
        <div class="setup-desc" id="macAudioDesc">Automatic Core Audio Process Tap · no BlackHole or virtual driver required.</div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn" id="openSettingsBtn">Open Audio Settings</button>
        <button type="button" class="btn" id="retryAudioBtn">Retry Live Audio</button>
        <button type="button" class="btn" id="rebuildAudioBtn">Repair Helper</button>
      </div>
    </div>

    <div class="setup-row" id="cdpRow" data-warn="0">
      <div class="setup-meta">
        <div class="setup-title" id="cdpTitle">Prompt Box Snow Bar</div>
        <div class="setup-desc" id="cdpDesc">Activate to animate the snow bar directly above your Antigravity prompt composer without patching .asar files.</div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-primary" id="enableCdpBtn">Activate on Prompt Snow Bar</button>
      </div>
    </div>

    <div class="toast" id="toast" role="status" aria-live="polite"></div>
  </section>

  <footer class="footer">
    <span>100% in-memory FFT · Zero audio recorded or uploaded · Zero open TCP ports</span>
    <span id="hostBadge">MCP App</span>
  </footer>
</div>

<script>
(function () {
  'use strict';
  const BAND_COUNT = 48;
  const PRESETS = [['drift', 'Drift'], ['flurry', 'Flurry'], ['aurora', 'Aurora'], ['pulse', 'Pulse']];
  const PALETTES = [['frost', 'Frost'], ['aurora', 'Aurora'], ['prism', 'Prism'], ['ember', 'Ember'], ['match', 'Theme']];
  const SOURCES = [['auto', 'Auto'], ['system', 'Mac'], ['demo', 'Demo'], ['off', 'Off']];

  const state = {
    config: {
      enabled: true,
      preset: 'drift',
      palette: 'frost',
      source: 'auto',
      sensitivity: 1.15,
      snowParticles: true,
      keepBarWhenSnowOff: true,
    },
    status: { state: 'demo', backend: 'demo', sampleRate: 48000, hint: '', error: '' },
    cdp: { available: false, connected: false, launcherInstalled: false, watcherInstalled: false },
    platform: /Mac/i.test(navigator.platform || '') ? 'darwin' : 'web',
    hosted: Boolean(window.parent && window.parent !== window),
  };

  // --- Official MCP Apps postMessage JSON-RPC bridge ---
  let rpcId = 1;
  const pending = new Map();
  let initialized = false;
  let polling = false;
  let pollTimer = null;

  function postHost(msg) {
    if (!state.hosted) return;
    try { window.parent.postMessage(msg, '*'); } catch {}
  }

  function requestHost(method, params, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      if (!state.hosted) return reject(new Error('standalone'));
      const id = rpcId++;
      const t = setTimeout(() => {
        pending.delete(id);
        reject(new Error('timeout'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, t });
      postHost({ jsonrpc: '2.0', id, method, params });
    });
  }

  function callTool(name, args) {
    return requestHost('tools/call', { name, arguments: args || {} });
  }

  function applyHostContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return;
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      document.documentElement.dataset.theme = ctx.theme;
    }
    const vars = ctx.styles && ctx.styles.variables;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        if (k.startsWith('--') && typeof v === 'string') {
          document.documentElement.style.setProperty(k, v);
        }
      }
    }
  }

  function notifySize() {
    if (!state.hosted) return;
    const h = Math.min(800, Math.max(420, document.documentElement.scrollHeight));
    postHost({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: document.documentElement.scrollWidth, height: h } });
  }

  function applyPayload(sc) {
    if (!sc || typeof sc !== 'object') return;
    if (sc.config) state.config = { ...state.config, ...sc.config };
    if (sc.status) state.status = { ...state.status, ...sc.status };
    if (sc.cdp) state.cdp = { ...state.cdp, ...sc.cdp };
    if (sc.platform) state.platform = sc.platform;
    if (Array.isArray(sc.packed) && sc.packed.length >= 7 + BAND_COUNT) {
      ingestPacked(sc.packed);
    } else if (sc.frame && Array.isArray(sc.frame.bands)) {
      ingestFrameObj(sc.frame);
    }
    renderUI();
  }

  window.addEventListener('message', (evt) => {
    const msg = evt.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
    if (msg.id != null && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.t);
      if (msg.error) entry.reject(new Error(msg.error.message || 'MCP error'));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.method === 'ui/notifications/host-context-changed') {
      applyHostContext(msg.params);
    } else if (msg.method === 'ui/notifications/tool-result') {
      if (msg.params && msg.params.structuredContent) {
        applyPayload(msg.params.structuredContent);
      }
    }
  });

  async function initHost() {
    if (!state.hosted) {
      document.getElementById('hostBadge').textContent = 'Standalone Preview';
      state.status = { state: 'demo', backend: 'demo', sampleRate: 48000, hint: '', error: '' };
      renderUI();
      return;
    }
    try {
      const res = await requestHost('ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'PromptDj Studio', version: '${safeVersion}' },
        appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
      }, 4000);
      if (res && res.hostContext) applyHostContext(res.hostContext);
      initialized = true;
      postHost({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
      notifySize();
      schedulePoll(20);
    } catch {
      document.getElementById('hostBadge').textContent = 'Preview Mode';
      renderUI();
    }
  }

  function schedulePoll(ms) {
    if (pollTimer) clearTimeout(pollTimer);
    if (!initialized || !state.hosted) return;
    pollTimer = setTimeout(runPoll, ms);
  }

  async function runPoll() {
    if (polling || !initialized || !state.hosted) return;
    if (document.hidden) {
      schedulePoll(500);
      return;
    }
    polling = true;
    let nextMs = 60;
    try {
      const res = await callTool('poll_frame', {});
      const sc = res && res.structuredContent;
      if (sc) {
        applyPayload(sc);
        nextMs = sc.active ? 34 : 380;
      } else {
        nextMs = 450;
      }
    } catch {
      nextMs = 900;
    } finally {
      polling = false;
      schedulePoll(nextMs);
    }
  }

  // --- Toast helper ---
  let toastTimer = null;
  function showToast(text) {
    const el = document.getElementById('toast');
    el.textContent = text;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 4200);
    notifySize();
  }

  async function updateConfig(partial) {
    state.config = { ...state.config, ...partial };
    renderUI();
    if (!state.hosted || !initialized) return;
    try {
      const res = await callTool('configure', partial);
      if (res && res.structuredContent) applyPayload(res.structuredContent);
    } catch (err) {
      showToast('Could not save setting: ' + err.message);
    }
  }

  async function runSetupAction(action, extra) {
    if (!state.hosted || !initialized) {
      showToast('Preview mode: "' + action + '" runs inside Antigravity.');
      return;
    }
    try {
      const res = await callTool('setup_macos', { action, ...(extra || {}) });
      const sc = res && res.structuredContent;
      if (sc && sc.state) applyPayload(sc.state);
      const msg = (sc && (sc.message || sc.error)) || (res && res.content && res.content[0] && res.content[0].text) || 'Done.';
      showToast(msg);
    } catch (err) {
      showToast('Action failed: ' + err.message);
    }
  }

  // --- Render Controls ---
  function renderSeg(containerId, items, activeVal, onPick) {
    const row = document.getElementById(containerId);
    row.textContent = '';
    for (const [val, label] of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.textContent = label;
      btn.setAttribute('aria-pressed', activeVal === val ? 'true' : 'false');
      btn.addEventListener('click', () => onPick(val));
      row.appendChild(btn);
    }
  }

  function statusInfo() {
    const st = state.status.state || 'idle';
    const sr = state.status.sampleRate ? ' · ' + Math.round(state.status.sampleRate / 1000) + ' kHz' : '';
    if (!state.config.enabled || state.config.source === 'off') return { text: 'Paused', dot: 'paused', warn: false };
    if (st === 'listening') {
      const be = state.status.backend === 'coreaudio' ? 'Core Audio' : state.status.backend === 'screencapturekit' ? 'ScreenCaptureKit' : 'Live';
      return { text: 'Live · ' + be + sr, dot: 'listening', warn: false };
    }
    if (st === 'demo') return { text: state.status.backend === 'demo_fallback' ? 'Demo Groove (Fallback)' : 'Demo Groove', dot: 'demo', warn: false };
    if (st === 'provisioning_audio') return { text: 'Preparing Mac Audio…', dot: 'provisioning_audio', warn: false };
    if (st === 'permission_needed') return { text: 'Grant Audio Permission', dot: 'permission_needed', warn: true };
    if (st === 'missing_helper') return { text: 'Setup Mac Audio', dot: 'missing_helper', warn: true };
    if (st === 'starting' || st === 'requesting_permission') return { text: 'Connecting Audio…', dot: 'starting', warn: false };
    if (st === 'error') return { text: 'Audio Error', dot: 'error', warn: true };
    return { text: 'Ready', dot: 'paused', warn: false };
  }

  function renderUI() {
    const info = statusInfo();
    document.getElementById('statusDot').setAttribute('data-state', info.dot);
    document.getElementById('statusText').textContent = info.text;

    renderSeg('presetRow', PRESETS, state.config.preset, (preset) => updateConfig({ preset }));
    renderSeg('paletteRow', PALETTES, state.config.palette, (palette) => updateConfig({ palette }));
    renderSeg('sourceRow', SOURCES, state.config.source, (source) => updateConfig({ source, enabled: source !== 'off' }));

    const slider = document.getElementById('sensSlider');
    slider.value = String(state.config.sensitivity);
    document.getElementById('sensVal').textContent = Number(state.config.sensitivity).toFixed(2) + 'x';

    const snowBtn = document.getElementById('snowBtn');
    snowBtn.textContent = state.config.snowParticles ? 'Snow Sparks: On' : 'Snow Sparks: Off';
    snowBtn.setAttribute('aria-pressed', state.config.snowParticles ? 'true' : 'false');

    const keepBtn = document.getElementById('keepBtn');
    keepBtn.setAttribute('aria-pressed', state.config.keepBarWhenSnowOff ? 'true' : 'false');

    const pauseBtn = document.getElementById('pauseBtn');
    pauseBtn.textContent = state.config.enabled ? 'Pause' : 'Resume';

    const macRow = document.getElementById('macAudioRow');
    macRow.setAttribute('data-warn', info.warn ? '1' : '0');
    document.getElementById('macAudioDesc').textContent =
      state.status.hint ||
      (state.platform === 'darwin'
        ? 'Automatic Core Audio Process Tap · zero virtual drivers · reconnects on AirPods switch.'
        : 'Live system audio capture targets macOS; Demo groove runs seamlessly everywhere else.');

    const openBtn = document.getElementById('openSettingsBtn');
    openBtn.style.display = state.platform === 'darwin' ? '' : 'none';

    const cdpRow = document.getElementById('cdpRow');
    const cdpTitle = document.getElementById('cdpTitle');
    const cdpDesc = document.getElementById('cdpDesc');
    const cdpBtn = document.getElementById('enableCdpBtn');
    if (state.cdp.connected) {
      cdpRow.setAttribute('data-warn', '0');
      cdpTitle.textContent = 'Prompt Box Snow Bar · Connected';
      cdpDesc.textContent = 'Animating the snow bar above your Antigravity prompt box in real time.';
      cdpBtn.textContent = 'Re-check Launcher';
    } else if (state.cdp.launcherInstalled || state.cdp.watcherInstalled) {
      cdpRow.setAttribute('data-warn', '0');
      cdpTitle.textContent = 'Prompt Box Snow Bar · Launcher Ready';
      cdpDesc.textContent = 'Open "Antigravity (PromptDj)" from Spotlight/Applications once to animate the prompt snow bar.';
      cdpBtn.textContent = 'Refresh Launcher';
    } else {
      cdpRow.setAttribute('data-warn', '0');
      cdpTitle.textContent = 'Prompt Box Snow Bar';
      cdpDesc.textContent = 'Create a zero-patch launcher so your Antigravity prompt snow bar dances to live audio too.';
      cdpBtn.textContent = 'Activate on Prompt Snow Bar';
    }
  }

  // Wire static controls
  const sensSlider = document.getElementById('sensSlider');
  sensSlider.addEventListener('input', () => {
    const v = Number(sensSlider.value);
    state.config.sensitivity = v;
    document.getElementById('sensVal').textContent = v.toFixed(2) + 'x';
  });
  sensSlider.addEventListener('change', () => updateConfig({ sensitivity: Number(sensSlider.value) }));
  document.getElementById('snowBtn').addEventListener('click', () => updateConfig({ snowParticles: !state.config.snowParticles }));
  document.getElementById('keepBtn').addEventListener('click', () => updateConfig({ keepBarWhenSnowOff: !state.config.keepBarWhenSnowOff }));
  document.getElementById('pauseBtn').addEventListener('click', () => updateConfig({ enabled: !state.config.enabled }));
  document.getElementById('openSettingsBtn').addEventListener('click', () => runSetupAction('open_audio_settings'));
  document.getElementById('retryAudioBtn').addEventListener('click', () => runSetupAction('restart_audio'));
  document.getElementById('rebuildAudioBtn').addEventListener('click', () => runSetupAction('provision_audio', { force: true }));
  document.getElementById('enableCdpBtn').addEventListener('click', () => runSetupAction('enable_snow_bar'));

  // --- Fluid 60 FPS Snow-Bar Visualizer Canvas ---
  const canvas = document.getElementById('snowCanvas');
  const ctx = canvas.getContext('2d');
  const targetBands = new Float32Array(BAND_COUNT);
  const smoothBands = new Float32Array(BAND_COUNT);
  const peakCaps = new Float32Array(BAND_COUNT);
  const peakVel = new Float32Array(BAND_COUNT);
  const audio = { rms: 0, peak: 0, beat: 0, bass: 0, mid: 0, treble: 0, tRms: 0, tPeak: 0, tBeat: 0, tBass: 0, tMid: 0, tTreble: 0 };
  const flakes = Array.from({ length: 34 }, () => ({
    x: Math.random(),
    y: Math.random() * 90,
    vx: (Math.random() - 0.5) * 14,
    vy: 10 + Math.random() * 18,
    r: 0.9 + Math.random() * 2.0,
    a: 0.2 + Math.random() * 0.5,
  }));
  const bursts = [];

  function ingestPacked(arr) {
    audio.tRms = arr[0] / 1000;
    audio.tPeak = arr[1] / 1000;
    audio.tBeat = arr[2] / 1000;
    audio.tBass = arr[3] / 1000;
    audio.tMid = arr[4] / 1000;
    audio.tTreble = arr[5] / 1000;
    for (let i = 0; i < BAND_COUNT; i++) targetBands[i] = (arr[7 + i] || 0) / 1000;
  }

  function ingestFrameObj(f) {
    audio.tRms = f.rms || 0;
    audio.tPeak = f.peak || 0;
    audio.tBeat = f.beat || 0;
    audio.tBass = f.bass || 0;
    audio.tMid = f.mid || 0;
    audio.tTreble = f.treble || 0;
    for (let i = 0; i < BAND_COUNT; i++) targetBands[i] = f.bands[i] || 0;
  }

  function synthDemo(elapsed) {
    const bpm = 118;
    const beats = (elapsed * bpm) / 60;
    const beatPhase = beats % 1;
    const barBeat = Math.floor(beats) % 4;
    const kick = Math.pow(Math.max(0, 1 - beatPhase * 3.8), 2.4);
    const snare = (barBeat === 1 || barBeat === 3) ? Math.pow(Math.max(0, 1 - ((beatPhase + 0.5) % 1) * 5.8), 2.8) * 0.72 : 0;
    const hat = Math.pow(Math.max(0, 1 - ((elapsed * bpm / 15) % 1) * 5.0), 2.4) * 0.42;
    let sum = 0;
    for (let i = 0; i < BAND_COUNT; i++) {
      const u = i / (BAND_COUNT - 1);
      const sub = Math.exp(-u * 6.5) * (0.24 + kick * 0.76);
      const bass = Math.exp(-(((u - 0.16) / 0.12) ** 2)) * (0.2 + 0.42 * Math.abs(Math.sin(elapsed * 2.1 + barBeat * 0.7)));
      const chord = Math.exp(-(((u - (0.45 + 0.08 * Math.sin(elapsed * 0.68))) / 0.17) ** 2)) * (0.18 + 0.3 * (0.5 + 0.5 * Math.sin(elapsed * 3.4 + i * 0.35)) + snare * 0.34);
      const shim = Math.exp(-(((u - 0.78) / 0.16) ** 2)) * (0.12 + hat * 0.6 + 0.16 * (0.5 + 0.5 * Math.sin(elapsed * 6.2 + i * 0.9)));
      const v = Math.min(1, sub + bass + chord + shim);
      targetBands[i] = v;
      sum += v;
    }
    audio.tRms = Math.min(1, (sum / BAND_COUNT) * 1.6);
    audio.tPeak = Math.max(audio.tRms, kick * 0.92);
    audio.tBeat = Math.max(kick * 0.9, snare * 0.6);
    audio.tBass = targetBands[3];
    audio.tMid = targetBands[20];
    audio.tTreble = targetBands[38];
  }

  function getPalette() {
    const light = document.documentElement.dataset.theme === 'light';
    const p = state.config.palette;
    if (p === 'aurora') return { c0: light ? '#059669' : '#34d399', c1: light ? '#0284c7' : '#38bdf8', c2: light ? '#7c3aed' : '#c084fc', crest: light ? '#064e3b' : '#ecfdf5', glow: light ? 'rgba(16,185,129,0.28)' : 'rgba(52,211,153,0.46)', flake: light ? '16,185,129' : '209,250,229' };
    if (p === 'prism') return { c0: light ? '#db2777' : '#f472b6', c1: light ? '#0284c7' : '#38bdf8', c2: light ? '#7c3aed' : '#a78bfa', crest: light ? '#4c1d95' : '#fdf4ff', glow: light ? 'rgba(168,85,247,0.28)' : 'rgba(196,181,253,0.48)', flake: light ? '124,58,237' : '245,208,254' };
    if (p === 'ember') return { c0: light ? '#d97706' : '#fbbf24', c1: light ? '#ea580c' : '#fb923c', c2: light ? '#dc2626' : '#f43f5e', crest: light ? '#7c2d12' : '#fffbeb', glow: light ? 'rgba(234,88,12,0.28)' : 'rgba(251,146,60,0.46)', flake: light ? '234,88,12' : '254,243,199' };
    if (p === 'match') return light
      ? { c0: '#0284c7', c1: '#2563eb', c2: '#6366f1', crest: '#0f172a', glow: 'rgba(37,99,235,0.28)', flake: '37,99,235' }
      : { c0: '#38bdf8', c1: '#818cf8', c2: '#c084fc', crest: '#f8fafc', glow: 'rgba(129,140,248,0.48)', flake: '224,242,254' };
    return light
      ? { c0: '#0284c7', c1: '#38bdf8', c2: '#6366f1', crest: '#0c4a6e', glow: 'rgba(14,165,233,0.32)', flake: '14,165,233' }
      : { c0: '#38bdf8', c1: '#bae6fd', c2: '#a5b4fc', crest: '#ffffff', glow: 'rgba(125,211,252,0.52)', flake: '224,242,254' };
  }

  function softHeadroom(h, maxH) {
    return maxH * Math.tanh(h / maxH);
  }

  let prevTs = performance.now();
  const startMs = prevTs;
  const mBass = document.getElementById('mBass');
  const mMid = document.getElementById('mMid');
  const mHigh = document.getElementById('mHigh');

  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden) return;
    const dt = Math.max(0.004, Math.min(0.05, (now - prevTs) / 1000));
    prevTs = now;

    if (!state.config.enabled || state.config.source === 'off') {
      targetBands.fill(0);
      audio.tRms = audio.tPeak = audio.tBeat = audio.tBass = audio.tMid = audio.tTreble = 0;
    } else if (!state.hosted || !initialized) {
      synthDemo((now - startMs) / 1000);
    }

    const gain = Number(state.config.sensitivity) || 1.15;
    const atk = 1 - Math.exp(-dt * 24);
    const rel = 1 - Math.exp(-dt * 7.2);
    for (let i = 0; i < BAND_COUNT; i++) {
      const next = Math.min(1, targetBands[i] * gain);
      smoothBands[i] += (next - smoothBands[i]) * (next > smoothBands[i] ? atk : rel);
      if (smoothBands[i] >= peakCaps[i]) { peakCaps[i] = smoothBands[i]; peakVel[i] = 0; }
      else { peakVel[i] += dt * 1.45; peakCaps[i] = Math.max(0, peakCaps[i] - peakVel[i] * dt); }
    }
    audio.rms += (Math.min(1, audio.tRms * gain) - audio.rms) * atk;
    audio.bass += (Math.min(1, audio.tBass * gain) - audio.bass) * atk;
    audio.mid += (Math.min(1, audio.tMid * gain) - audio.mid) * atk;
    audio.treble += (Math.min(1, audio.tTreble * gain) - audio.treble) * atk;
    const beatN = Math.min(1, audio.tBeat * Math.min(1.3, gain));
    audio.beat = beatN > audio.beat ? audio.beat + (beatN - audio.beat) * 0.72 : audio.beat * (1 - (1 - Math.exp(-dt * 11)));

    mBass.style.width = Math.round(audio.bass * 100) + '%';
    mMid.style.width = Math.round(audio.mid * 100) + '%';
    mHigh.style.width = Math.round(audio.treble * 100) + '%';

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, rect.width);
    const h = Math.max(80, rect.height);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pal = getPalette();
    const baseY = h - 11;
    const t = now / 1000;
    const padX = 12;
    const spanW = w - padX * 2;
    const preset = state.config.preset;

    // Elliptical halo glow
    ctx.save();
    ctx.translate(w / 2, baseY - 12);
    ctx.scale(1, 0.36);
    const glowR = w * 0.48;
    const gr = ctx.createRadialGradient(0, 0, 12, 0, 0, glowR);
    gr.addColorStop(0, pal.glow);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.globalAlpha = 0.25 + audio.rms * 0.55 + audio.beat * 0.2;
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const grad = ctx.createLinearGradient(padX, 0, padX + spanW, 0);
    grad.addColorStop(0, pal.c0);
    grad.addColorStop(0.5, pal.c1);
    grad.addColorStop(1, pal.c2);

    if (preset === 'flurry') {
      const cols = 32;
      const gap = 3;
      const bw = (spanW - gap * (cols - 1)) / cols;
      for (let i = 0; i < cols; i++) {
        const bi = Math.min(BAND_COUNT - 1, Math.floor((i / cols) * BAND_COUNT));
        const bh = softHeadroom(6 + smoothBands[bi] * 78, 86);
        const x = padX + i * (bw + gap);
        const colGrad = ctx.createLinearGradient(0, baseY - bh, 0, baseY);
        colGrad.addColorStop(0, pal.crest);
        colGrad.addColorStop(0.35, i < cols * 0.4 ? pal.c0 : i < cols * 0.72 ? pal.c1 : pal.c2);
        colGrad.addColorStop(1, 'rgba(255,255,255,0.06)');
        ctx.fillStyle = colGrad;
        ctx.beginPath();
        ctx.roundRect(x, baseY - bh, bw, bh, Math.min(4, bw / 2));
        ctx.fill();
        const capY = baseY - softHeadroom(8 + peakCaps[bi] * 80, 88);
        ctx.fillStyle = pal.crest;
        ctx.beginPath();
        ctx.roundRect(x, capY - 3, bw, 3, 2);
        ctx.fill();
      }
    } else if (preset === 'aurora') {
      for (let layer = 0; layer < 3; layer++) {
        ctx.beginPath();
        ctx.moveTo(padX, baseY);
        const pts = 40;
        for (let i = 0; i <= pts; i++) {
          const u = i / pts;
          const x = padX + u * spanW;
          const bi = Math.min(BAND_COUNT - 1, Math.floor(u * (BAND_COUNT - 1)));
          const wave = Math.sin(u * 6.5 + t * (1.2 + layer * 0.45) + layer * 1.4) * (10 + layer * 4);
          const env = Math.sin(u * Math.PI);
          const y = baseY - softHeadroom(10 + env * (smoothBands[bi] * 62 + wave + layer * 10), 86);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(padX + spanW, baseY);
        ctx.closePath();
        ctx.globalAlpha = layer === 0 ? 0.48 : layer === 1 ? 0.34 : 0.24;
        ctx.fillStyle = grad;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else if (preset === 'pulse') {
      const midX = w / 2;
      const halfPts = 36;
      ctx.beginPath();
      ctx.moveTo(padX, baseY);
      for (let i = 0; i <= halfPts; i++) {
        const u = i / halfPts;
        const x = midX - (1 - u) * (spanW / 2);
        const bi = Math.min(BAND_COUNT - 1, Math.floor((1 - u) * 32));
        const y = baseY - softHeadroom(6 + smoothBands[bi] * 74 * (0.4 + 0.6 * u), 86);
        ctx.lineTo(x, y);
      }
      for (let i = 1; i <= halfPts; i++) {
        const u = i / halfPts;
        const x = midX + u * (spanW / 2);
        const bi = Math.min(BAND_COUNT - 1, Math.floor(u * 32));
        const y = baseY - softHeadroom(6 + smoothBands[bi] * 74 * (0.4 + 0.6 * (1 - u)), 86);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(padX + spanW, baseY);
      ctx.closePath();
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = pal.crest;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      // Drift (default)
      for (let layer = 0; layer < 2; layer++) {
        ctx.beginPath();
        ctx.moveTo(padX, baseY);
        const step = spanW / (BAND_COUNT - 1);
        for (let i = 0; i < BAND_COUNT; i++) {
          const u = i / (BAND_COUNT - 1);
          const env = Math.sin(u * Math.PI);
          const idle = (Math.sin(u * 10 + t * 1.1 + layer * 1.8) * 0.5 + 0.5) * 7 + 5;
          const rawH = idle + smoothBands[i] * (layer === 0 ? 72 : 48) * (0.35 + 0.65 * env);
          const y = baseY - softHeadroom(rawH, 86);
          if (i === 0) ctx.lineTo(padX, y);
          else {
            const px = padX + (i - 1) * step;
            const prevEnv = Math.sin(((i - 1) / (BAND_COUNT - 1)) * Math.PI);
            const prevIdle = (Math.sin(((i - 1) / (BAND_COUNT - 1)) * 10 + t * 1.1 + layer * 1.8) * 0.5 + 0.5) * 7 + 5;
            const py = baseY - softHeadroom(prevIdle + smoothBands[i - 1] * (layer === 0 ? 72 : 48) * (0.35 + 0.65 * prevEnv), 86);
            ctx.quadraticCurveTo(px, py, (px + padX + i * step) / 2, (py + y) / 2);
          }
        }
        ctx.lineTo(padX + spanW, baseY);
        ctx.closePath();
        ctx.globalAlpha = layer === 0 ? 0.45 : 0.78;
        ctx.fillStyle = layer === 0 ? grad : pal.crest;
        ctx.fill();
        if (layer === 1) {
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = pal.crest;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    // Drifting snow sparks & beat bursts
    if (state.config.snowParticles) {
      if (audio.beat > 0.52 && bursts.length < 28) {
        for (let k = 0; k < 4; k++) {
          bursts.push({ x: padX + Math.random() * spanW, y: baseY - 12, vx: (Math.random() - 0.5) * 44, vy: -(45 + Math.random() * 58), r: 1.2 + Math.random() * 2.0, life: 1 });
        }
      }
      ctx.fillStyle = 'rgb(' + pal.flake + ')';
      for (const f of flakes) {
        f.y += (f.vy + audio.rms * 24) * dt;
        f.x += (f.vx * dt) / w;
        if (f.y > baseY) { f.y = 4; f.x = Math.random(); }
        if (f.x < 0) f.x += 1; if (f.x > 1) f.x -= 1;
        ctx.globalAlpha = Math.min(0.95, f.a + audio.treble * 0.3);
        ctx.beginPath();
        ctx.arc(padX + f.x * spanW, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i];
        b.x += b.vx * dt; b.y += b.vy * dt; b.vy += 88 * dt; b.life -= dt * 1.35;
        if (b.life <= 0) { bursts.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, b.life * 0.9);
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r * b.life, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Crisp frost baseline rim
    ctx.strokeStyle = grad;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.moveTo(padX, baseY);
    ctx.lineTo(padX + spanW, baseY);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  renderUI();
  initHost();
  requestAnimationFrame(frame);
})();
</script>
</body>
</html>`;
}
