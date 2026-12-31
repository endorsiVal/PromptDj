import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VISUALIZER_JS = readFileSync(join(ROOT, 'src', 'renderer', 'visualizer.js'), 'utf8');

function createMockDom({ withNativeSnow = true, composerCount = 1 } = {}) {
  const drawCalls = [];
  const makeCtx = () => ({
    setTransform() {},
    translate() {},
    scale() {},
    clearRect() { drawCalls.push('clearRect'); },
    fillRect() { drawCalls.push('fillRect'); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    rect() {},
    roundRect() {},
    fill() { drawCalls.push('fill'); },
    stroke() { drawCalls.push('stroke'); },
    save() {},
    restore() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
  });

  const makeEl = (tag, attrs = {}) => {
    const classSet = new Set();
    const attrMap = new Map(Object.entries(attrs));
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      parentNode: null,
      parentElement: null,
      style: { position: 'relative' },
      isConnected: true,
      textContent: '',
      width: 0,
      height: 0,
      className: '',
      classList: {
        add(c) { classSet.add(c); },
        remove(c) { classSet.delete(c); },
        contains(c) { return classSet.has(c); },
      },
      setAttribute(k, v) { attrMap.set(k, String(v)); },
      getAttribute(k) { return attrMap.get(k) ?? null; },
      removeAttribute(k) { attrMap.delete(k); },
      addEventListener() {},
      appendChild(child) {
        child.parentNode = el;
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = el;
        child.parentElement = el;
        const idx = el.children.indexOf(ref);
        if (idx === -1) el.children.push(child);
        else el.children.splice(idx, 0, child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      },
      getBoundingClientRect() { return { width: 520, height: 84, top: 400, left: 40 }; },
      getContext() { return makeCtx(); },
      closest() { return null; },
      querySelector(sel) {
        for (const c of el.children) {
          if (sel === '[data-testid="holiday-snow-overlay"]' && c.getAttribute('data-testid') === 'holiday-snow-overlay') return c;
          if (sel === 'canvas:not(.pdj-canvas)' && c.tagName === 'CANVAS' && !String(c.className).includes('pdj-canvas')) return c;
          const nested = c.querySelector?.(sel);
          if (nested) return nested;
        }
        return null;
      },
    };
    return el;
  };

  const head = makeEl('head');
  const body = makeEl('body');
  const composers = [];
  const nativeCanvases = [];

  for (let i = 0; i < composerCount; i++) {
    const composer = makeEl('div', { id: i === 0 ? 'antigravity.agentSidePanelInputBox' : `comp-${i}` });
    composer.className = 'surface-composer';
    if (withNativeSnow) {
      const ov = makeEl('div', { 'data-testid': 'holiday-snow-overlay' });
      const hostCanvas = makeEl('canvas');
      ov.appendChild(hostCanvas);
      composer.appendChild(ov);
      nativeCanvases.push(hostCanvas);
    }
    body.appendChild(composer);
    composers.push(composer);
  }

  let rafCb = null;
  let rafId = 1;
  const rpcCalls = [];
  const storage = new Map();
  const doc = {
    hidden: false,
    head,
    body,
    documentElement: makeEl('html'),
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => head.children.find((c) => c.id === id) || null,
    querySelectorAll: (sel) => (sel.includes('surface-composer') ? composers : []),
    addEventListener() {},
    removeEventListener() {},
  };

  const ctx = {
    document: doc,
    navigator: { platform: 'MacIntel' },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    },
    performance: { now: () => 1000 },
    devicePixelRatio: 2,
    getComputedStyle: () => ({ backgroundColor: 'rgb(15, 23, 42)', position: 'relative', getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb) => { rafCb = cb; return rafId++; },
    cancelAnimationFrame: () => { rafCb = null; },
    setTimeout,
    clearTimeout,
    __promptDjRpc: (raw) => rpcCalls.push(JSON.parse(raw)),
    __promptDjBoot: {
      platform: 'darwin',
      css: '.pdj-canvas { display: block; }',
      config: { enabled: true, preset: 'drift', palette: 'frost', source: 'demo' },
      status: { state: 'listening', backend: 'coreaudio' },
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  return {
    ctx,
    doc,
    composers,
    nativeCanvases,
    drawCalls,
    rpcCalls,
    stepFrame: (ts) => rafCb && rafCb(ts),
  };
}

test('visualizer replaces native snow canvas cleanly across split panes and restores on destroy', () => {
  const dom = createMockDom({ withNativeSnow: true, composerCount: 2 });
  vm.runInNewContext(VISUALIZER_JS, dom.ctx);

  assert.equal(dom.ctx.__promptDjApi.getMountedCount(), 2);
  assert.equal(dom.nativeCanvases[0].classList.contains('pdj-host-snow-replaced'), true);
  assert.equal(dom.nativeCanvases[1].classList.contains('pdj-host-snow-replaced'), true);
  assert.equal(dom.composers[0].getAttribute('data-pdj-mounted'), '1');

  // Feed a frame and render all 4 presets x 5 palettes
  const frame = [620, 910, 740, 820, 440, 290, 410, ...new Array(48).fill(500)];
  dom.ctx.__promptDjFrame(frame);

  for (const preset of ['drift', 'flurry', 'aurora', 'pulse']) {
    dom.ctx.__promptDjApi.setConfig({ preset });
    dom.stepFrame(1016);
  }
  for (const palette of ['match', 'frost', 'aurora', 'prism', 'ember']) {
    dom.ctx.__promptDjApi.setConfig({ palette });
    dom.stepFrame(1032);
  }

  assert.ok(dom.drawCalls.length > 20, 'expected canvas draw calls across presets');
  assert.ok(dom.rpcCalls.some((c) => c.action === 'setConfig'), 'expected RPC sync on config update');

  // Hidden tab pauses rendering
  dom.drawCalls.length = 0;
  dom.doc.hidden = true;
  dom.stepFrame(1050);
  assert.equal(dom.drawCalls.length, 0);

  // Destroy restores native snow canvas cleanly
  dom.ctx.__promptDjDestroy();
  assert.equal(dom.nativeCanvases[0].classList.contains('pdj-host-snow-replaced'), false);
  assert.equal(dom.composers[0].getAttribute('data-pdj-mounted'), null);
  assert.equal(dom.ctx.__promptDjApi, undefined);
});

test('visualizer mounts fallback snow bar when Seasonal Snow overlay is absent', () => {
  const dom = createMockDom({ withNativeSnow: false, composerCount: 1 });
  vm.runInNewContext(VISUALIZER_JS, dom.ctx);

  assert.equal(dom.ctx.__promptDjApi.getMountedCount(), 1);
  const fallback = dom.composers[0].children.find((c) => c.getAttribute('data-promptdj-snow-bar') === '1');
  assert.ok(fallback, 'expected fallback snow bar to be mounted');

  dom.ctx.__promptDjDestroy();
  const after = dom.composers[0].children.find((c) => c.getAttribute('data-promptdj-snow-bar') === '1');
  assert.equal(after, undefined, 'expected fallback snow bar removed on destroy');
});

test('visualizer shows Preparing Mac Audio state and Retry Live Audio button on permission_needed', () => {
  const dom = createMockDom({ withNativeSnow: true, composerCount: 1 });
  vm.runInNewContext(VISUALIZER_JS, dom.ctx);

  const collectText = (el) => {
    let out = el.textContent || '';
    for (const c of el.children || []) out += ' ' + collectText(c);
    return out;
  };

  dom.ctx.__promptDjState({
    config: { enabled: true, source: 'auto' },
    status: { state: 'provisioning_audio', backend: 'none', hint: 'Compiling native macOS audio helper...' },
    platform: 'darwin',
  });
  assert.match(collectText(dom.composers[0]), /Preparing Mac Audio/);

  dom.ctx.__promptDjState({
    config: { enabled: true, source: 'auto' },
    status: { state: 'permission_needed', backend: 'coreaudio', hint: 'Grant permission in System Settings.' },
    platform: 'darwin',
  });
  const text = collectText(dom.composers[0]);
  assert.match(text, /Grant Audio/);
  assert.match(text, /Open System Settings/);
  assert.match(text, /Retry Live Audio/);

  dom.ctx.__promptDjDestroy();
});

