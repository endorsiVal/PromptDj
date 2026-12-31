/* PromptDj Renderer Engine — turns Antigravity's prompt box snow bar into a
 * fluid 60-120fps macOS system audio visualizer.
 *
 * Self-contained IIFE: works inside Antigravity via CDP sidecar injection AND
 * inside standalone browsers (`demo/index.html`) with Web Audio API input.
 */
(function (global) {
  'use strict';

  // Cleanly replace any prior instance on hot reload / re-injection.
  if (typeof global.__promptDjDestroy === 'function') {
    try {
      global.__promptDjDestroy();
    } catch {
      // Ignore cleanup errors from stale instance
    }
  }

  const STYLE_ID = 'promptdj-style';
  const COMPOSER_SELECTOR = '#antigravity\\.agentSidePanelInputBox, .surface-composer';
  const SNOW_OVERLAY_SELECTOR = '[data-testid="holiday-snow-overlay"]';
  const BAND_COUNT = 48;
  const DEFAULT_CONFIG = {
    enabled: true,
    preset: 'drift',
    palette: 'frost',
    source: 'auto',
    sensitivity: 1.15,
    snowParticles: true,
    keepBarWhenSnowOff: true,
    idleOpacity: 0.72,
    fpsCap: 60,
  };
  const PRESETS = ['drift', 'flurry', 'aurora', 'pulse'];
  const PRESET_LABELS = { drift: 'Drift', flurry: 'Flurry', aurora: 'Aurora', pulse: 'Pulse' };
  const PALETTES = ['match', 'frost', 'aurora', 'prism', 'ember'];
  const PALETTE_LABELS = { match: 'Theme', frost: 'Frost', aurora: 'Aurora', prism: 'Prism', ember: 'Ember' };
  const SOURCES = ['auto', 'system', 'demo', 'off'];
  const SOURCE_LABELS = { auto: 'Auto', system: 'Mac', demo: 'Demo', off: 'Off' };

  const boot = global.__promptDjBoot && typeof global.__promptDjBoot === 'object' ? global.__promptDjBoot : {};
  let config = mergeConfig(DEFAULT_CONFIG, loadLocalConfig(), boot.config);
  let audioStatus = boot.status || { state: 'idle', backend: 'none', sampleRate: 0, hint: '', error: '' };
  const platform = boot.platform || (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '') ? 'darwin' : 'web');

  // Pending RPC callbacks bridged via CDP Runtime.addBinding('__promptDjRpc')
  const pendingRpc = new Map();
  let rpcSeq = 1;

  function loadLocalConfig() {
    try {
      const raw = global.localStorage && global.localStorage.getItem('promptdj.config.v1');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveLocalConfig(cfg) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem('promptdj.config.v1', JSON.stringify(cfg));
      }
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  function mergeConfig(base, ...overrides) {
    const out = { ...base };
    for (const o of overrides) {
      if (!o || typeof o !== 'object') continue;
      if (typeof o.enabled === 'boolean') out.enabled = o.enabled;
      if (PRESETS.includes(o.preset)) out.preset = o.preset;
      if (PALETTES.includes(o.palette)) out.palette = o.palette;
      if (SOURCES.includes(o.source)) out.source = o.source;
      if (Number.isFinite(Number(o.sensitivity))) out.sensitivity = Math.max(0.4, Math.min(2.6, Number(o.sensitivity)));
      if (typeof o.snowParticles === 'boolean') out.snowParticles = o.snowParticles;
      if (typeof o.keepBarWhenSnowOff === 'boolean') out.keepBarWhenSnowOff = o.keepBarWhenSnowOff;
      if (Number.isFinite(Number(o.idleOpacity))) out.idleOpacity = Math.max(0, Math.min(1, Number(o.idleOpacity)));
    }
    return out;
  }

  function callRpc(action, params) {
    return new Promise((resolve) => {
      if (typeof global.__promptDjRpc !== 'function') {
        resolve({ ok: false, offline: true });
        return;
      }
      const id = 'rpc_' + rpcSeq++;
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        resolve({ ok: false, timeout: true });
      }, 2500);
      pendingRpc.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      try {
        global.__promptDjRpc(JSON.stringify({ id, action, params }));
      } catch {
        clearTimeout(timer);
        pendingRpc.delete(id);
        resolve({ ok: false });
      }
    });
  }

  global.__promptDjRpcReply = function (id, result) {
    const fn = pendingRpc.get(id);
    if (fn) {
      pendingRpc.delete(id);
      fn(result);
    }
  };

  function updateConfig(partial) {
    config = mergeConfig(config, partial);
    saveLocalConfig(config);
    refreshAllControls();
    if (typeof boot.onConfigChange === 'function') {
      boot.onConfigChange(config);
    }
    callRpc('setConfig', config);
  }

  // Inject CSS if provided via boot payload (demo loads <link> directly).
  if (boot.css && typeof document !== 'undefined') {
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(styleEl);
    }
    styleEl.textContent = boot.css;
  }

  // Shared live audio state (updated by CDP __promptDjFrame or browser Web Audio)
  const targetBands = new Float32Array(BAND_COUNT);
  const smoothBands = new Float32Array(BAND_COUNT);
  const peakCaps = new Float32Array(BAND_COUNT);
  const peakVel = new Float32Array(BAND_COUNT);

  const audio = {
    rms: 0,
    peak: 0,
    beat: 0,
    bass: 0,
    mid: 0,
    treble: 0,
    centroid: 0.3,
    tRms: 0,
    tPeak: 0,
    tBeat: 0,
    tBass: 0,
    tMid: 0,
    tTreble: 0,
    tCentroid: 0.3,
    lastFrameMs: 0,
    autoPeak: 0.52,
    phase: 0,
  };

  function clamp01(v) {
    return Number.isFinite(v) ? (v <= 0 ? 0 : v >= 1 ? 1 : v) : 0;
  }

  /**
   * Compact frame receiver called by sidecar CDP bridge:
   * arr = [rms, peak, beat, bass, mid, treble, centroid, ...48 bands] scaled 0..1000
   */
  global.__promptDjFrame = function (arr) {
    if (!Array.isArray(arr) || arr.length < 8) return;
    const scale = arr[0] > 1.001 || arr[1] > 1.001 || arr[7] > 1.001 ? 0.001 : 1.0;
    audio.tRms = clamp01(arr[0] * scale);
    audio.tPeak = clamp01(arr[1] * scale);
    audio.tBeat = clamp01(arr[2] * scale);
    audio.tBass = clamp01(arr[3] * scale);
    audio.tMid = clamp01(arr[4] * scale);
    audio.tTreble = clamp01(arr[5] * scale);
    audio.tCentroid = clamp01(arr[6] * scale);
    const bandSrcLen = arr.length - 7;
    if (bandSrcLen === BAND_COUNT) {
      for (let i = 0; i < BAND_COUNT; i++) targetBands[i] = clamp01(arr[7 + i] * scale);
    } else if (bandSrcLen > 0) {
      for (let i = 0; i < BAND_COUNT; i++) {
        const pos = (i / (BAND_COUNT - 1)) * Math.max(0, bandSrcLen - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(bandSrcLen - 1, lo + 1);
        const frac = pos - lo;
        targetBands[i] = clamp01((arr[7 + lo] * (1 - frac) + arr[7 + hi] * frac) * scale);
      }
    }
    audio.lastFrameMs = performance.now();
  };

  global.__promptDjState = function (payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.config) {
      config = mergeConfig(config, payload.config);
      saveLocalConfig(config);
    }
    if (payload.status) {
      audioStatus = payload.status;
    }
    rescanComposers();
    refreshAllControls();
  };

  function stepAudio(dt) {
    const stale = performance.now() - audio.lastFrameMs > 1800;
    const gain = config.sensitivity;
    const activeTargetRms = stale || !config.enabled ? 0 : audio.tRms;
    const activeTargetPeak = stale || !config.enabled ? 0 : audio.tPeak;
    const activeTargetBeat = stale || !config.enabled ? 0 : audio.tBeat;

    audio.autoPeak = Math.max(
      0.3,
      activeTargetPeak > audio.autoPeak
        ? audio.autoPeak + (activeTargetPeak - audio.autoPeak) * 0.22
        : audio.autoPeak * Math.exp(-dt * 0.22),
    );
    const agc = Math.min(1.75, 0.88 / Math.max(0.3, audio.autoPeak)) * gain;

    const attack = 1 - Math.exp(-dt * 28);
    const release = 1 - Math.exp(-dt * 7.2);
    const beatRelease = 1 - Math.exp(-dt * 11);

    for (let i = 0; i < BAND_COUNT; i++) {
      const next = stale || !config.enabled ? 0 : clamp01(targetBands[i] * agc);
      const cur = smoothBands[i];
      smoothBands[i] = cur + (next - cur) * (next > cur ? attack : release);

      if (smoothBands[i] >= peakCaps[i]) {
        peakCaps[i] = smoothBands[i];
        peakVel[i] = 0;
      } else {
        peakVel[i] += dt * 1.45;
        peakCaps[i] = Math.max(0, peakCaps[i] - peakVel[i] * dt);
      }
    }

    const nRms = clamp01(activeTargetRms * agc);
    const nPeak = clamp01(activeTargetPeak * agc);
    const nBass = stale || !config.enabled ? 0 : clamp01(audio.tBass * agc);
    const nMid = stale || !config.enabled ? 0 : clamp01(audio.tMid * agc);
    const nTreble = stale || !config.enabled ? 0 : clamp01(audio.tTreble * agc);

    audio.rms += (nRms - audio.rms) * (nRms > audio.rms ? attack : release);
    audio.peak += (nPeak - audio.peak) * (nPeak > audio.peak ? attack : release);
    audio.bass += (nBass - audio.bass) * (nBass > audio.bass ? attack : release);
    audio.mid += (nMid - audio.mid) * (nMid > audio.mid ? attack : release);
    audio.treble += (nTreble - audio.treble) * (nTreble > audio.treble ? attack : release);
    audio.beat = activeTargetBeat > audio.beat ? audio.beat + (activeTargetBeat - audio.beat) * 0.78 : audio.beat * (1 - beatRelease);
    audio.centroid += (audio.tCentroid - audio.centroid) * (1 - Math.exp(-dt * 6));
    audio.phase += dt * (0.7 + audio.rms * 2.4 + audio.beat * 1.8);
  }

  // Theme luminance detection (adapts snow/glow contrast cleanly on Light & Dark)
  function parseRgb(str) {
    if (!str) return null;
    const m = String(str).match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?/i);
    if (!m) return null;
    const a = m[4] === undefined ? 1 : Number(m[4]);
    if (a < 0.08) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function isLightTheme(el) {
    let node = el;
    while (node && node !== document) {
      try {
        const bg = getComputedStyle(node).backgroundColor;
        const rgb = parseRgb(bg);
        if (rgb) {
          const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
          return lum > 0.56;
        }
      } catch {
        break;
      }
      node = node.parentElement;
    }
    return Boolean(global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches);
  }

  function resolvePalette(name, light, hostEl) {
    if (name === 'aurora') {
      return light
        ? { c0: '#059669', c1: '#0284c7', c2: '#7c3aed', crest: '#0f172a', snow: 'rgba(255,255,255,0.95)', glow: 'rgba(14,165,233,0.42)', flake: '125,211,252' }
        : { c0: '#6ee7b7', c1: '#38bdf8', c2: '#a78bfa', crest: '#f0fdfa', snow: 'rgba(240,253,250,0.96)', glow: 'rgba(110,231,183,0.55)', flake: '204,251,241' };
    }
    if (name === 'prism') {
      return light
        ? { c0: '#0891b2', c1: '#6366f1', c2: '#db2777', crest: '#1e1b4b', snow: 'rgba(255,255,255,0.95)', glow: 'rgba(99,102,241,0.38)', flake: '165,180,252' }
        : { c0: '#67e8f9', c1: '#c4b5fd', c2: '#f9a8d4', crest: '#fdf4ff', snow: 'rgba(250,245,255,0.96)', glow: 'rgba(196,181,253,0.55)', flake: '245,208,254' };
    }
    if (name === 'ember') {
      return light
        ? { c0: '#d97706', c1: '#ea580c', c2: '#e11d48', crest: '#431407', snow: 'rgba(255,251,235,0.95)', glow: 'rgba(249,115,22,0.38)', flake: '253,186,116' }
        : { c0: '#fde68a', c1: '#fb923c', c2: '#fb7185', crest: '#fffbeb', snow: 'rgba(255,247,237,0.96)', glow: 'rgba(251,146,60,0.55)', flake: '254,215,170' };
    }
    if (name === 'match') {
      let accent = light ? '#0284c7' : '#7dd3fc';
      try {
        const cs = getComputedStyle(hostEl || document.documentElement);
        const cand = (cs.getPropertyValue('--primary') || cs.getPropertyValue('--accent') || cs.getPropertyValue('--vscode-focusBorder') || '').trim();
        if (cand && (cand.startsWith('#') || cand.startsWith('rgb') || cand.startsWith('hsl'))) accent = cand;
      } catch {
        // Fallback accent
      }
      return light
        ? { c0: accent, c1: '#0ea5e9', c2: '#6366f1', crest: '#0f172a', snow: 'rgba(255,255,255,0.94)', glow: 'rgba(14,165,233,0.35)', flake: '56,189,248' }
        : { c0: accent, c1: '#bae6fd', c2: '#a5b4fc', crest: '#f8fafc', snow: 'rgba(248,250,252,0.95)', glow: 'rgba(186,230,253,0.48)', flake: '224,242,254' };
    }
    // Default: frost
    return light
      ? { c0: '#0284c7', c1: '#38bdf8', c2: '#6366f1', crest: '#0c4a6e', snow: 'rgba(240,249,255,0.96)', glow: 'rgba(14,165,233,0.35)', flake: '14,165,233' }
      : { c0: '#38bdf8', c1: '#bae6fd', c2: '#a5b4fc', crest: '#ffffff', snow: 'rgba(248,252,255,0.96)', glow: 'rgba(125,211,252,0.52)', flake: '224,242,254' };
  }

  // Per-composer mounted instances
  const instances = new Map(); // composerEl -> Instance
  const reducedMotion = Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function createParticles(count) {
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push({
        x: Math.random(),
        y: Math.random() * 100,
        vx: (Math.random() - 0.5) * 14,
        vy: 10 + Math.random() * 20,
        r: 0.9 + Math.random() * 2.1,
        alpha: 0.18 + Math.random() * 0.52,
        twinkle: Math.random() * Math.PI * 2,
        burst: false,
      });
    }
    return arr;
  }

  function statusSummary() {
    const st = audioStatus.state || 'idle';
    if (!config.enabled || config.source === 'off') return { label: 'Paused', dot: 'paused', attention: false, detail: 'Visualization paused' };
    const sr = audioStatus.sampleRate ? ` · ${Math.round(audioStatus.sampleRate / 1000)} kHz` : '';
    if (st === 'listening') {
      const be = audioStatus.backend === 'coreaudio' ? 'Core Audio Process Tap' : audioStatus.backend === 'screencapturekit' ? 'ScreenCaptureKit' : 'Live Audio';
      return { label: 'Live', dot: 'listening', attention: false, detail: `${be}${sr}` };
    }
    if (st === 'demo') {
      return {
        label: 'Demo',
        dot: 'demo',
        attention: false,
        detail: audioStatus.backend === 'demo_fallback' ? 'Demo Groove (fallback)' : 'Demo Groove',
      };
    }
    if (st === 'provisioning_audio') {
      return { label: 'Preparing Mac Audio…', dot: 'provisioning_audio', attention: false, detail: 'Setting up macOS audio helper…' };
    }
    if (st === 'permission_needed') {
      return { label: 'Grant Audio', dot: 'permission_needed', attention: true, detail: 'Waiting for System Audio Recording permission' };
    }
    if (st === 'missing_helper') {
      return { label: 'Helper', dot: 'missing_helper', attention: true, detail: 'Native macOS helper not installed yet' };
    }
    if (st === 'error') {
      return { label: 'Audio Err', dot: 'error', attention: true, detail: audioStatus.error || 'Audio capture error' };
    }
    if (st === 'reconnecting' || st === 'requesting_permission' || st === 'starting') {
      return { label: 'Connecting', dot: 'listening', attention: false, detail: 'Connecting to macOS audio…' };
    }
    return { label: 'Ready', dot: 'paused', attention: false, detail: 'Ready' };
  }

  function buildControls(composerEl) {
    const wrap = document.createElement('div');
    wrap.className = 'pdj-controls';
    wrap.setAttribute('data-open', '0');

    const presetBtn = document.createElement('button');
    presetBtn.type = 'button';
    presetBtn.className = 'pdj-pill-btn';
    presetBtn.title = 'Cycle PromptDj visualizer preset';
    presetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = PRESETS.indexOf(config.preset);
      updateConfig({ preset: PRESETS[(idx + 1) % PRESETS.length] });
    });

    const paletteBtn = document.createElement('button');
    paletteBtn.type = 'button';
    paletteBtn.className = 'pdj-pill-btn';
    paletteBtn.title = 'Cycle PromptDj color palette';
    paletteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = PALETTES.indexOf(config.palette);
      updateConfig({ palette: PALETTES[(idx + 1) % PALETTES.length] });
    });

    const statusBtn = document.createElement('button');
    statusBtn.type = 'button';
    statusBtn.className = 'pdj-pill-btn';
    statusBtn.title = 'Open PromptDj settings';
    const dot = document.createElement('span');
    dot.className = 'pdj-dot';
    const statusText = document.createElement('span');
    statusBtn.appendChild(dot);
    statusBtn.appendChild(statusText);

    const popover = document.createElement('div');
    popover.className = 'pdj-popover';
    popover.addEventListener('click', (e) => e.stopPropagation());

    statusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = wrap.getAttribute('data-open') === '1';
      wrap.setAttribute('data-open', open ? '0' : '1');
      if (!open) refreshControls(wrap, composerEl);
    });

    wrap.appendChild(presetBtn);
    wrap.appendChild(paletteBtn);
    wrap.appendChild(statusBtn);
    wrap.appendChild(popover);

    wrap._refs = { presetBtn, paletteBtn, dot, statusText, popover };
    refreshControls(wrap, composerEl);
    return wrap;
  }

  function makeChipRow(items, labels, current, onPick, extraClass) {
    const row = document.createElement('div');
    row.className = 'pdj-seg' + (extraClass ? ' ' + extraClass : '');
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pdj-chip';
      btn.textContent = labels[item];
      btn.setAttribute('aria-pressed', current === item ? 'true' : 'false');
      btn.addEventListener('click', () => onPick(item));
      row.appendChild(btn);
    }
    return row;
  }

  function refreshControls(wrap, composerEl) {
    const { presetBtn, paletteBtn, dot, statusText, popover } = wrap._refs;
    const info = statusSummary();
    const light = isLightTheme(composerEl);
    wrap.setAttribute('data-light', light ? '1' : '0');
    wrap.setAttribute('data-attention', info.attention ? '1' : '0');
    presetBtn.textContent = PRESET_LABELS[config.preset] || 'Drift';
    paletteBtn.textContent = PALETTE_LABELS[config.palette] || 'Frost';
    dot.setAttribute('data-state', info.dot);
    statusText.textContent = info.label;

    popover.textContent = '';

    const hdr = document.createElement('div');
    hdr.className = 'pdj-pop-header';
    const title = document.createElement('span');
    title.className = 'pdj-pop-title';
    title.textContent = 'PromptDj';
    const badge = document.createElement('span');
    badge.className = 'pdj-pop-badge';
    badge.textContent = info.label;
    hdr.appendChild(title);
    hdr.appendChild(badge);
    popover.appendChild(hdr);

    const engineLine = document.createElement('div');
    engineLine.className = 'pdj-engine-detail';
    engineLine.textContent = info.detail;
    popover.appendChild(engineLine);

    // Preset row
    const presetRow = document.createElement('div');
    presetRow.className = 'pdj-row';
    const pLbl = document.createElement('span');
    pLbl.className = 'pdj-label';
    pLbl.textContent = 'Visualizer';
    presetRow.appendChild(pLbl);
    presetRow.appendChild(makeChipRow(PRESETS, PRESET_LABELS, config.preset, (p) => updateConfig({ preset: p })));
    popover.appendChild(presetRow);

    // Palette row
    const palRow = document.createElement('div');
    palRow.className = 'pdj-row';
    const cLbl = document.createElement('span');
    cLbl.className = 'pdj-label';
    cLbl.textContent = 'Palette';
    palRow.appendChild(cLbl);
    palRow.appendChild(makeChipRow(PALETTES, PALETTE_LABELS, config.palette, (p) => updateConfig({ palette: p }), 'pdj-seg-5'));
    popover.appendChild(palRow);

    // Source row
    const srcRow = document.createElement('div');
    srcRow.className = 'pdj-row';
    const sLbl = document.createElement('span');
    sLbl.className = 'pdj-label';
    sLbl.textContent = 'Audio Source';
    srcRow.appendChild(sLbl);
    srcRow.appendChild(makeChipRow(SOURCES, SOURCE_LABELS, config.source, (s) => updateConfig({ source: s, enabled: s !== 'off' })));
    popover.appendChild(srcRow);

    // Sensitivity slider
    const sensRow = document.createElement('div');
    sensRow.className = 'pdj-row';
    const sensHdr = document.createElement('div');
    sensHdr.className = 'pdj-row-inline';
    const sensLbl = document.createElement('span');
    sensLbl.className = 'pdj-label';
    sensLbl.textContent = 'Sensitivity';
    const sensVal = document.createElement('span');
    sensVal.style.fontSize = '10.5px';
    sensVal.textContent = config.sensitivity.toFixed(2) + 'x';
    sensHdr.appendChild(sensLbl);
    sensHdr.appendChild(sensVal);
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'pdj-slider';
    slider.min = '0.4';
    slider.max = '2.4';
    slider.step = '0.05';
    slider.value = String(config.sensitivity);
    slider.addEventListener('input', () => {
      const val = Number(slider.value);
      sensVal.textContent = val.toFixed(2) + 'x';
      config.sensitivity = val;
    });
    slider.addEventListener('change', () => updateConfig({ sensitivity: Number(slider.value) }));
    sensRow.appendChild(sensHdr);
    sensRow.appendChild(slider);
    popover.appendChild(sensRow);

    // Hint box for permission / missing helper
    if (audioStatus.hint || audioStatus.state === 'permission_needed' || audioStatus.state === 'missing_helper') {
      const hintBox = document.createElement('div');
      hintBox.className = 'pdj-hint';
      const msg = document.createElement('div');
      msg.textContent = audioStatus.hint || 'Allow PromptDj Audio under System Settings → Privacy & Security → Screen & System Audio Recording.';
      hintBox.appendChild(msg);
      if (audioStatus.state === 'permission_needed') {
        const actions = document.createElement('div');
        actions.className = 'pdj-hint-actions';
        if (platform === 'darwin') {
          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'pdj-action-btn';
          openBtn.textContent = 'Open System Settings';
          openBtn.addEventListener('click', () => callRpc('openAudioSettings'));
          actions.appendChild(openBtn);
        }
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'pdj-action-btn pdj-action-btn-secondary';
        retryBtn.textContent = 'Retry Live Audio';
        retryBtn.addEventListener('click', () => callRpc('restartAudio'));
        actions.appendChild(retryBtn);
        hintBox.appendChild(actions);
      } else if (platform === 'darwin' && audioStatus.state === 'missing_helper') {
        const setupBtn = document.createElement('button');
        setupBtn.type = 'button';
        setupBtn.className = 'pdj-action-btn';
        setupBtn.textContent = 'Setup Mac Audio';
        setupBtn.addEventListener('click', () => callRpc('provisionAudio'));
        hintBox.appendChild(setupBtn);
      }
      popover.appendChild(hintBox);
    }

    // Bottom toggle row
    const bottom = document.createElement('div');
    bottom.className = 'pdj-row-inline';
    const snowBtn = document.createElement('button');
    snowBtn.type = 'button';
    snowBtn.className = 'pdj-chip';
    snowBtn.style.padding = '4px 9px';
    snowBtn.textContent = config.snowParticles ? 'Snow: On' : 'Snow: Off';
    snowBtn.setAttribute('aria-pressed', config.snowParticles ? 'true' : 'false');
    snowBtn.addEventListener('click', () => updateConfig({ snowParticles: !config.snowParticles }));

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'pdj-chip';
    toggleBtn.style.padding = '4px 9px';
    toggleBtn.textContent = config.enabled ? 'Pause' : 'Resume';
    toggleBtn.addEventListener('click', () => updateConfig({ enabled: !config.enabled }));

    bottom.appendChild(snowBtn);
    bottom.appendChild(toggleBtn);
    popover.appendChild(bottom);
  }

  function refreshAllControls() {
    for (const [composerEl, inst] of instances.entries()) {
      if (inst.controls) refreshControls(inst.controls, composerEl);
      syncHostSnowVisibility(inst);
    }
  }

  function syncHostSnowVisibility(inst) {
    if (!inst.hostCanvas) return;
    if (config.enabled) {
      inst.hostCanvas.classList.add('pdj-host-snow-replaced');
    } else {
      inst.hostCanvas.classList.remove('pdj-host-snow-replaced');
    }
  }

  function mountComposer(composerEl) {
    const existing = instances.get(composerEl);
    const nativeOverlay = composerEl.querySelector(SNOW_OVERLAY_SELECTOR);

    if (existing) {
      const overlayChanged = existing.nativeOverlay !== nativeOverlay;
      if (!overlayChanged) return;
      unmountComposer(composerEl);
    }

    if (!nativeOverlay && !config.keepBarWhenSnowOff) return;

    let host = nativeOverlay;
    let isFallback = false;
    let hostCanvas = null;

    if (nativeOverlay) {
      hostCanvas = nativeOverlay.querySelector('canvas:not(.pdj-canvas)');
      if (hostCanvas && config.enabled) hostCanvas.classList.add('pdj-host-snow-replaced');
    } else {
      host = document.createElement('div');
      host.className = 'pdj-fallback-overlay';
      host.setAttribute('data-promptdj-snow-bar', '1');
      if (getComputedStyle(composerEl).position === 'static') {
        composerEl.style.position = 'relative';
      }
      composerEl.insertBefore(host, composerEl.firstChild);
      isFallback = true;
    }

    const canvas = document.createElement('canvas');
    canvas.className = 'pdj-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);

    const controls = buildControls(composerEl);
    host.appendChild(controls);
    composerEl.setAttribute('data-pdj-mounted', '1');

    const inst = {
      composerEl,
      host,
      nativeOverlay,
      hostCanvas,
      isFallback,
      canvas,
      ctx: canvas.getContext('2d'),
      controls,
      particles: createParticles(reducedMotion ? 16 : 38),
      burstParticles: [],
      width: 480,
      height: 142,
      dpr: 1,
      light: isLightTheme(composerEl),
      themeCheckAt: 0,
      resizeObs: null,
    };

    const resize = () => {
      const rect = composerEl.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width + 28));
      const h = 142;
      const dpr = Math.min(2, global.devicePixelRatio || 1);
      if (inst.width === w && inst.height === h && inst.dpr === dpr && canvas.width === w * dpr) return;
      inst.width = w;
      inst.height = h;
      inst.dpr = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    };

    resize();
    if (typeof ResizeObserver === 'function') {
      inst.resizeObs = new ResizeObserver(resize);
      inst.resizeObs.observe(composerEl);
    }

    instances.set(composerEl, inst);
  }

  function unmountComposer(composerEl) {
    const inst = instances.get(composerEl);
    if (!inst) return;
    instances.delete(composerEl);
    if (inst.resizeObs) inst.resizeObs.disconnect();
    if (inst.hostCanvas) inst.hostCanvas.classList.remove('pdj-host-snow-replaced');
    if (inst.canvas && inst.canvas.parentNode) inst.canvas.parentNode.removeChild(inst.canvas);
    if (inst.controls && inst.controls.parentNode) inst.controls.parentNode.removeChild(inst.controls);
    if (inst.isFallback && inst.host && inst.host.parentNode) inst.host.parentNode.removeChild(inst.host);
    composerEl.removeAttribute('data-pdj-mounted');
  }

  function rescanComposers() {
    const found = new Set();
    const nodes = document.querySelectorAll(COMPOSER_SELECTOR);
    for (const el of nodes) {
      // Avoid double-mounting nested matches
      if (el.parentElement && el.parentElement.closest(COMPOSER_SELECTOR)) continue;
      found.add(el);
      mountComposer(el);
    }
    for (const existingEl of Array.from(instances.keys())) {
      if (!found.has(existingEl) || !existingEl.isConnected) {
        unmountComposer(existingEl);
      }
    }
  }

  // Smooth Catmull-Rom / quadratic midpoint spline path builder
  function traceSmoothLine(ctx, pts) {
    if (pts.length < 2) return;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  // Taper edges down cleanly to match the rounded top edge of the prompt box
  function edgeEnvelope(u) {
    const edge = Math.min(u, 1 - u);
    const fade = Math.min(1, edge / 0.14);
    return fade * fade * (3 - 2 * fade);
  }

  // Smooth soft-knee limiter so loud peaks curve gracefully and never flatten at the canvas edge
  function softCap(h, maxH) {
    if (maxH <= 0 || h <= 0) return 0;
    return maxH * Math.tanh(h / maxH);
  }

  function renderDrift(ctx, w, ridgeY, pal, light, time) {
    const pad = 18;
    const usable = w - pad * 2;
    const count = 44;
    const maxPeak = Math.max(36, ridgeY - 14);
    const layers = [
      { scale: 1.12, alpha: light ? 0.30 : 0.36, phaseOff: 1.4, color: pal.c2 },
      { scale: 0.88, alpha: light ? 0.48 : 0.54, phaseOff: 0.65, color: pal.c0 },
      { scale: 0.68, alpha: light ? 0.94 : 0.96, phaseOff: 0.0, color: pal.snow },
    ];

    // True elliptical glow halo contained strictly inside the canvas (zero rectangular edge)
    const glowStrength = light ? 0.08 + audio.rms * 0.22 : 0.08 + audio.rms * 0.42 + audio.beat * 0.24;
    if (glowStrength > 0.08) {
      const rx = usable * 0.44;
      const ry = Math.max(24, ridgeY - 16);
      ctx.save();
      ctx.translate(w * 0.5, ridgeY - 4);
      ctx.scale(1, ry / Math.max(1, rx));
      const halo = ctx.createRadialGradient(0, 0, 4, 0, 0, rx);
      halo.addColorStop(0, pal.glow);
      halo.addColorStop(0.6, pal.glow.replace(/[\d.]+\)$/, '0.08)'));
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = Math.min(0.75, glowStrength);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, rx, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l];
      const pts = [];
      for (let i = 0; i <= count; i++) {
        const u = i / count;
        const x = pad + u * usable;
        const env = edgeEnvelope(u);
        const symU = Math.abs(u - 0.5) * 2;
        const bIdx = Math.min(BAND_COUNT - 1, Math.floor(symU * (BAND_COUNT - 1)));
        const bandVal = smoothBands[bIdx];
        const idleDrift =
          (3.2 + 1.8 * Math.sin(u * Math.PI * 3.0 + time * 0.45 + layer.phaseOff) + 1.1 * Math.cos(u * Math.PI * 6.0 - time * 0.3)) *
          config.idleOpacity;
        const rawDynamic = (bandVal * 54 + audio.bass * 16 * (1 - symU * 0.7) + audio.beat * 10) * layer.scale;
        const y = ridgeY - env * softCap(idleDrift + rawDynamic, maxPeak);
        pts.push({ x, y });
      }

      ctx.save();
      ctx.beginPath();
      traceSmoothLine(ctx, pts);
      ctx.lineTo(w - pad, ridgeY + 8);
      ctx.lineTo(pad, ridgeY + 8);
      ctx.closePath();

      const grad = ctx.createLinearGradient(pad, ridgeY - maxPeak, w - pad, ridgeY + 4);
      if (l === 2) {
        if (light) {
          grad.addColorStop(0, '#e0f2fe');
          grad.addColorStop(0.5, '#ffffff');
          grad.addColorStop(1, '#e0f2fe');
        } else {
          grad.addColorStop(0, pal.snow);
          grad.addColorStop(0.5, pal.crest);
          grad.addColorStop(1, pal.snow);
        }
      } else {
        grad.addColorStop(0, layer.color);
        grad.addColorStop(0.5, pal.c1);
        grad.addColorStop(1, pal.c0);
      }
      ctx.globalAlpha = layer.alpha;
      ctx.fillStyle = grad;
      ctx.fill();

      // Crisp specular rim highlight along front snow crest
      if (l === 2) {
        ctx.beginPath();
        traceSmoothLine(ctx, pts);
        ctx.strokeStyle = light ? pal.c0 : 'rgba(255,255,255,0.94)';
        ctx.lineWidth = light ? 1.5 + audio.beat * 0.7 : 1.6 + audio.beat * 1.1;
        ctx.shadowColor = pal.glow;
        ctx.shadowBlur = light ? 4 + audio.rms * 6 : 6 + audio.rms * 14;
        ctx.globalAlpha = light ? 0.65 + audio.rms * 0.25 : 0.8 + audio.rms * 0.2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function renderFlurry(ctx, w, ridgeY, pal, light, time) {
    const pad = 22;
    const usable = w - pad * 2;
    const maxPeak = Math.max(36, ridgeY - 18);
    const barCount = Math.min(48, Math.max(24, Math.floor(usable / 11)));
    const step = usable / barCount;
    const barW = Math.max(3, step * 0.56);

    // Subtle snow baseline crust
    ctx.save();
    const baseGrad = ctx.createLinearGradient(pad, 0, w - pad, 0);
    baseGrad.addColorStop(0, 'rgba(255,255,255,0)');
    baseGrad.addColorStop(0.15, light ? pal.c0 : pal.snow);
    baseGrad.addColorStop(0.85, light ? pal.c0 : pal.snow);
    baseGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = baseGrad;
    ctx.globalAlpha = light ? 0.35 : 0.42;
    ctx.fillRect(pad, ridgeY - 2, usable, 4);
    ctx.restore();

    const grad = ctx.createLinearGradient(0, ridgeY - maxPeak, 0, ridgeY + 2);
    grad.addColorStop(0, pal.crest);
    grad.addColorStop(0.35, pal.c1);
    grad.addColorStop(0.75, pal.c0);
    grad.addColorStop(1, pal.c2);

    for (let i = 0; i < barCount; i++) {
      const u = i / Math.max(1, barCount - 1);
      const bIdx = Math.min(BAND_COUNT - 1, Math.floor(u * (BAND_COUNT - 1)));
      const env = 0.45 + 0.55 * edgeEnvelope(u);
      const idleH = (2.8 + 2.2 * Math.abs(Math.sin(time * 1.1 + i * 0.35))) * config.idleOpacity;
      const val = smoothBands[bIdx];
      const h = Math.max(3, softCap(idleH + val * 74 * env + audio.beat * 6 * (1 - Math.abs(u - 0.5)), maxPeak));
      const x = pad + i * step + (step - barW) * 0.5;
      const y = ridgeY - h;
      const r = Math.min(barW * 0.5, 4);

      ctx.save();
      ctx.fillStyle = grad;
      ctx.globalAlpha = 0.74 + val * 0.26;
      ctx.shadowColor = pal.glow;
      ctx.shadowBlur = val > 0.35 ? 10 : 2;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, barW, h + 1.5, [r, r, 1.5, 1.5]);
      } else {
        ctx.rect(x, y, barW, h + 1.5);
      }
      ctx.fill();

      // Floating snow-cap peak crystal
      const capH = Math.max(h + 3, softCap(idleH + peakCaps[bIdx] * 74 * env + 4, maxPeak + 4));
      const capY = ridgeY - capH;
      ctx.shadowBlur = 0;
      ctx.fillStyle = light ? pal.c0 : '#ffffff';
      ctx.globalAlpha = 0.88;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, capY - 2, barW, 2.8, 1.5);
      } else {
        ctx.rect(x, capY - 2, barW, 2.8);
      }
      ctx.fill();
      ctx.restore();
    }
  }

  function renderAurora(ctx, w, ridgeY, pal, light, time) {
    const pad = 18;
    const usable = w - pad * 2;
    const count = 48;
    const maxPeak = Math.max(40, ridgeY - 14);
    const ribbons = [
      { color: pal.c2, offset: 0.0, amp: 1.05, alpha: light ? 0.36 : 0.44, speed: 0.7 },
      { color: pal.c0, offset: 2.1, amp: 0.88, alpha: light ? 0.42 : 0.56, speed: 1.05 },
      { color: pal.c1, offset: 4.2, amp: 0.72, alpha: light ? 0.52 : 0.68, speed: 1.35 },
    ];

    ctx.save();
    if (!light) ctx.globalCompositeOperation = 'screen';
    for (let r = 0; r < ribbons.length; r++) {
      const rb = ribbons[r];
      const pts = [];
      for (let i = 0; i <= count; i++) {
        const u = i / count;
        const x = pad + u * usable;
        const env = edgeEnvelope(u);
        const idx = Math.min(BAND_COUNT - 1, Math.floor(u * (BAND_COUNT - 1)));
        const energy = smoothBands[idx];
        const curtain =
          Math.sin(u * Math.PI * (2.5 + r * 0.7) + time * rb.speed + rb.offset) * (6 + audio.mid * 15) +
          Math.cos(u * Math.PI * 5.0 - time * 0.8 + rb.offset) * (3 + audio.treble * 9);
        const rawH = (12 + energy * 48 + audio.bass * 14 + Math.abs(curtain)) * rb.amp * env;
        const h = Math.max(3, softCap(rawH, maxPeak) * env + 1);
        pts.push({ x, y: ridgeY - h });
      }
      ctx.beginPath();
      traceSmoothLine(ctx, pts);
      ctx.lineTo(w - pad, ridgeY + 4);
      ctx.lineTo(pad, ridgeY + 4);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, ridgeY - maxPeak, 0, ridgeY + 2);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(0.28, rb.color);
      grad.addColorStop(1, light ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.1)');
      ctx.globalAlpha = rb.alpha * (0.65 + audio.rms * 0.45);
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.restore();

    // Soft tapered snow rim anchor
    ctx.save();
    const rim = ctx.createLinearGradient(pad, 0, w - pad, 0);
    rim.addColorStop(0, 'rgba(255,255,255,0)');
    rim.addColorStop(0.14, light ? pal.c0 : pal.snow);
    rim.addColorStop(0.86, light ? pal.c0 : pal.snow);
    rim.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = rim;
    ctx.globalAlpha = light ? 0.55 : 0.82;
    ctx.lineWidth = 1.8 + audio.beat * 1.1;
    ctx.shadowColor = pal.glow;
    ctx.shadowBlur = 8 + audio.rms * 10;
    ctx.beginPath();
    ctx.moveTo(pad, ridgeY);
    ctx.lineTo(w - pad, ridgeY);
    ctx.stroke();
    ctx.restore();
  }

  function renderPulse(ctx, w, ridgeY, pal, light, time) {
    const pad = 18;
    const usable = w - pad * 2;
    const half = 28;
    const maxPeak = Math.max(32, ridgeY - 22);
    const topPts = [];
    const botPts = [];
    const cy = ridgeY - 8;

    for (let i = -half; i <= half; i++) {
      const dist = Math.abs(i) / half;
      const u = (i + half) / (half * 2);
      const x = pad + u * usable;
      const bIdx = Math.min(BAND_COUNT - 1, Math.floor(dist * (BAND_COUNT - 1)));
      const env = Math.pow(Math.max(0, 1 - dist), 0.72);
      const wave = Math.sin(dist * 12 - time * (3.5 + audio.beat * 4)) * (1.2 + audio.treble * 3.8);
      const amp = Math.max(1.2, softCap((2.2 * config.idleOpacity + smoothBands[bIdx] * 46 + audio.bass * 16 * (1 - dist) + wave) * env, maxPeak));
      topPts.push({ x, y: cy - amp });
      botPts.push({ x, y: cy + Math.min(14, amp * 0.3) });
    }

    ctx.save();
    const grad = ctx.createLinearGradient(pad, cy, w - pad, cy);
    grad.addColorStop(0, pal.c2);
    grad.addColorStop(0.5, light ? pal.c0 : pal.crest);
    grad.addColorStop(1, pal.c2);

    ctx.beginPath();
    traceSmoothLine(ctx, topPts);
    for (let i = botPts.length - 1; i >= 0; i--) ctx.lineTo(botPts[i].x, botPts[i].y);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.globalAlpha = light ? 0.38 : 0.36;
    ctx.fill();

    ctx.beginPath();
    traceSmoothLine(ctx, topPts);
    ctx.strokeStyle = light ? pal.c0 : '#ffffff';
    ctx.lineWidth = 2.0 + audio.beat * 1.3;
    ctx.shadowColor = pal.glow;
    ctx.shadowBlur = 12 + audio.rms * 14;
    ctx.globalAlpha = 0.96;
    ctx.stroke();

    // Horizon frost line
    ctx.shadowBlur = 0;
    ctx.strokeStyle = light ? pal.c0 : pal.snow;
    ctx.globalAlpha = 0.44 + audio.beat * 0.38;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(pad, cy);
    ctx.lineTo(w - pad, cy);
    ctx.stroke();
    ctx.restore();
  }

  function stepAndDrawParticles(ctx, inst, w, ridgeY, pal, dt, time) {
    if (!config.snowParticles) return;
    const wind = (audio.centroid - 0.35) * 42 * (0.3 + audio.rms * 1.4);

    // Spawn upward frost mist sparks on strong beats / highs
    if (!reducedMotion && (audio.beat > 0.34 || audio.treble > 0.52) && inst.burstParticles.length < 44) {
      const spawns = audio.beat > 0.55 ? 3 : 1;
      for (let s = 0; s < spawns; s++) {
        inst.burstParticles.push({
          x: (0.1 + Math.random() * 0.8) * w,
          y: ridgeY - 4 - Math.random() * 14,
          vx: (Math.random() - 0.5) * 34 + wind * 0.5,
          vy: -(38 + Math.random() * 58 + audio.beat * 54),
          r: 1.0 + Math.random() * 2.2,
          life: 1.0,
          decay: 1.05 + Math.random() * 0.95,
        });
      }
    }

    ctx.save();
    for (let i = 0; i < inst.particles.length; i++) {
      const p = inst.particles[i];
      p.y += (p.vy * (0.65 + audio.rms * 1.25) - audio.beat * 36) * dt;
      p.x += ((p.vx + wind + Math.sin(time * 1.6 + p.twinkle) * 10) * dt) / Math.max(120, w);
      if (p.y > ridgeY + 6) {
        p.y = -4 - Math.random() * 18;
        p.x = 0.04 + Math.random() * 0.92;
      } else if (p.y < -28) {
        p.y = ridgeY - 8;
      }
      if (p.x < 0.02) p.x = 0.98;
      if (p.x > 0.98) p.x = 0.02;

      const twinkle = 0.65 + 0.35 * Math.sin(time * 3.0 + p.twinkle);
      const alpha = p.alpha * twinkle * (0.55 + audio.rms * 0.55);
      const px = p.x * w;
      ctx.fillStyle = `rgba(${pal.flake},${Math.min(0.95, alpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(px, p.y, p.r * (0.9 + audio.beat * 0.35), 0, Math.PI * 2);
      ctx.fill();
    }

    // Beat-launched shimmering frost sparks
    for (let i = inst.burstParticles.length - 1; i >= 0; i--) {
      const bp = inst.burstParticles[i];
      bp.x += bp.vx * dt;
      bp.y += bp.vy * dt;
      bp.vy += 95 * dt; // soft gravity
      bp.vx *= Math.pow(0.28, dt);
      bp.life -= bp.decay * dt;
      if (bp.life <= 0) {
        inst.burstParticles.splice(i, 1);
        continue;
      }
      ctx.fillStyle = `rgba(${pal.flake},${(bp.life * 0.85).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(bp.x, bp.y, bp.r * (0.6 + bp.life * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  let rafId = 0;
  let lastTs = performance.now();
  let destroyed = false;

  function tick(ts) {
    if (destroyed) return;
    rafId = global.requestAnimationFrame(tick);
    if (document.hidden) {
      lastTs = ts;
      return;
    }

    const dt = Math.max(0.004, Math.min(0.06, (ts - lastTs) / 1000));
    lastTs = ts;
    stepAudio(dt);

    const time = ts / 1000;
    for (const inst of instances.values()) {
      const { ctx, canvas, width, height, dpr } = inst;
      if (!ctx) continue;

      if (ts - inst.themeCheckAt > 1200) {
        inst.themeCheckAt = ts;
        inst.light = isLightTheme(inst.composerEl);
        if (inst.controls) inst.controls.setAttribute('data-light', inst.light ? '1' : '0');
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (!config.enabled) continue;

      const pal = resolvePalette(config.palette, inst.light, inst.composerEl);
      const ridgeY = height - 14;

      if (config.preset === 'flurry') renderFlurry(ctx, width, ridgeY, pal, inst.light, time);
      else if (config.preset === 'aurora') renderAurora(ctx, width, ridgeY, pal, inst.light, time);
      else if (config.preset === 'pulse') renderPulse(ctx, width, ridgeY, pal, inst.light, time);
      else renderDrift(ctx, width, ridgeY, pal, inst.light, time);

      stepAndDrawParticles(ctx, inst, width, ridgeY, pal, dt, time);

      // Subtle touch to avoid unused warning in strict checks
      void canvas;
    }
  }

  // Click outside closes popover
  function onDocClick() {
    for (const inst of instances.values()) {
      if (inst.controls && inst.controls.getAttribute('data-open') === '1') {
        inst.controls.setAttribute('data-open', '0');
      }
    }
  }
  document.addEventListener('click', onDocClick);

  // Debounced DOM observer for navigation / split panes / Seasonal Touches toggle
  let scanTimer = null;
  const observer =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          if (scanTimer) return;
          scanTimer = setTimeout(() => {
            scanTimer = null;
            if (!destroyed) rescanComposers();
          }, 160);
        })
      : null;

  if (observer && document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  rescanComposers();
  rafId = global.requestAnimationFrame(tick);

  // Expose lightweight control API for demo harness & tests
  global.__promptDjApi = {
    getConfig: () => ({ ...config }),
    setConfig: updateConfig,
    getStatus: () => ({ ...audioStatus }),
    getMountedCount: () => instances.size,
    rescan: rescanComposers,
  };

  global.__promptDjDestroy = function () {
    destroyed = true;
    if (rafId) global.cancelAnimationFrame(rafId);
    if (scanTimer) clearTimeout(scanTimer);
    if (observer) observer.disconnect();
    document.removeEventListener('click', onDocClick);
    for (const el of Array.from(instances.keys())) {
      unmountComposer(el);
    }
    const styleEl = document.getElementById(STYLE_ID);
    if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    delete global.__promptDjFrame;
    delete global.__promptDjState;
    delete global.__promptDjRpcReply;
    delete global.__promptDjApi;
    delete global.__promptDjDestroy;
  };
})(typeof window !== 'undefined' ? window : globalThis);
