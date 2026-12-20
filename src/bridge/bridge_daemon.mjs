/**
 * Zero-dependency, zero-open-port CDP bridge daemon for PromptDj.
 *
 * Connects out to Antigravity's loopback DevToolsActivePort, injects the
 * renderer snow-bar visualizer (`visualizer.css` + `visualizer.js`), bridges
 * settings/status RPC via Runtime.addBinding('__promptDjRpc'), and streams
 * compact 60 FPS FFT frames without opening any TCP listening port.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { isFrameSilent, packFrameArray } from '../core/audio_math.mjs';
import { normalizeConfig } from '../core/config.mjs';
import { AudioStreamClient } from './audio_client.mjs';
import { discoverCdpEndpoint, fetchJsonList, selectAntigravityTargets } from './cdp_discovery.mjs';
import {
  DEFAULT_PLUGIN_ROOT,
  getStateDir,
  loadConfig,
  openMacAudioPrivacySettings,
  saveConfig,
} from './runtime.mjs';
import { CdpSession } from './ws_client.mjs';

const RPC_BINDING = '__promptDjRpc';
const POLL_CONNECTED_MS = 3000;
const POLL_DISCONNECTED_MS = 6000;
const POLL_NO_CDP_MS = 60000;

function readRendererAssets(pluginRoot) {
  const css = readFileSync(join(pluginRoot, 'src', 'renderer', 'visualizer.css'), 'utf8');
  const js = readFileSync(join(pluginRoot, 'src', 'renderer', 'visualizer.js'), 'utf8');
  return { css, js };
}

function startLanguageServerWatchdog(onExit) {
  const raw = process.env.ANTIGRAVITY_LS_ADDRESS || '';
  if (!raw) return () => {};
  const lastColon = raw.lastIndexOf(':');
  if (lastColon <= 0) return () => {};
  const host = raw.slice(0, lastColon).replace(/^\[|\]$/g, '') || '127.0.0.1';
  const port = Number(raw.slice(lastColon + 1));
  if (!Number.isInteger(port) || port <= 0) return () => {};

  let failures = 0;
  const timer = setInterval(() => {
    const sock = net.createConnection({ host, port });
    const done = (ok) => {
      sock.destroy();
      if (ok) {
        failures = 0;
      } else {
        failures += 1;
        if (failures >= 2) {
          clearInterval(timer);
          onExit();
        }
      }
    };
    sock.setTimeout(1500);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  }, 5000);
  timer.unref?.();
  return () => clearInterval(timer);
}

export function startBridge({ managedBySidecar = false, pluginRoot = DEFAULT_PLUGIN_ROOT } = {}) {
  const stateDir = getStateDir();
  let config = loadConfig(stateDir);
  const { css, js } = readRendererAssets(pluginRoot);
  const sessions = new Map(); // targetId -> CdpSession
  let shuttingDown = false;
  let notifiedNoCdp = false;
  let lastActivePush = 0;
  let lastSilentPush = 0;
  let pollTimer = null;
  let stopWatchdog = () => {};

  const audio = new AudioStreamClient({
    pluginRoot,
    source: config.enabled ? config.source : 'off',
    fps: config.fpsCap,
  });

  function pushStateToAll() {
    const payload = JSON.stringify({
      config,
      status: audio.status,
      platform: process.platform,
    });
    const expr = `window.__promptDjState && window.__promptDjState(${payload})`;
    for (const session of sessions.values()) {
      session.sendQuiet('Runtime.evaluate', { expression: expr });
    }
  }

  audio.on('status', () => {
    pushStateToAll();
  });

  audio.on('frame', (frame) => {
    if (!config.enabled || sessions.size === 0) return;
    const now = Date.now();
    const quiet = isFrameSilent(frame);
    if (!quiet) {
      lastActivePush = now;
    } else if (now - lastActivePush > 1500) {
      if (now - lastSilentPush < 500) return;
      lastSilentPush = now;
    }
    const packed = packFrameArray(frame);
    const expr = `window.__promptDjFrame && window.__promptDjFrame([${packed.join(',')}])`;
    for (const session of sessions.values()) {
      session.sendQuiet('Runtime.evaluate', { expression: expr });
    }
  });

  async function injectTarget(session) {
    const bootstrap = JSON.stringify({
      config,
      status: audio.status,
      platform: process.platform,
      css,
    });
    const wrapped = `window.__promptDjBoot=${bootstrap};${js}`;
    await session.send('Runtime.evaluate', {
      expression: wrapped,
      userGesture: false,
    });
  }

  async function handleRpc(session, rawPayload) {
    let req;
    try {
      req = JSON.parse(rawPayload);
    } catch {
      return;
    }
    if (!req || typeof req !== 'object') return;
    const { id, action, params } = req;
    let result = { ok: false };

    try {
      if (action === 'getState') {
        result = { ok: true, config, status: audio.status, platform: process.platform };
      } else if (action === 'setConfig') {
        const prevEnabled = config.enabled;
        const prevSource = config.source;
        config = saveConfig(normalizeConfig({ ...config, ...(params || {}) }), stateDir);
        if (!config.enabled) {
          audio.setSource('off');
        } else if (!prevEnabled || prevSource !== config.source) {
          audio.setSource(config.source);
        }
        pushStateToAll();
        result = { ok: true, config, status: audio.status };
      } else if (action === 'restartAudio') {
        audio.setSource(config.enabled ? config.source : 'off');
        audio.start();
        result = { ok: true, status: audio.status };
      } else if (action === 'openAudioSettings') {
        const opened = await openMacAudioPrivacySettings();
        result = { ok: opened };
      } else {
        result = { ok: false, error: `Unknown RPC action: ${String(action)}` };
      }
    } catch (err) {
      result = { ok: false, error: err.message };
    }

    if (id) {
      session.sendQuiet('Runtime.evaluate', {
        expression: `window.__promptDjRpcReply && window.__promptDjRpcReply(${JSON.stringify(id)}, ${JSON.stringify(result)})`,
      });
    }
  }

  async function attachTarget(target) {
    if (sessions.has(target.id)) return;
    const session = new CdpSession(target.webSocketDebuggerUrl);
    try {
      await session.connect();
      sessions.set(target.id, session);
      session.onClose(() => {
        if (sessions.get(target.id) === session) {
          sessions.delete(target.id);
        }
      });

      await session.send('Runtime.enable');
      await session.send('Page.enable');
      await session.send('Runtime.addBinding', { name: RPC_BINDING });

      session.on('Runtime.bindingCalled', (evt) => {
        if (evt.name === RPC_BINDING) {
          void handleRpc(session, evt.payload);
        }
      });

      session.on('Page.loadEventFired', () => {
        void injectTarget(session).catch(() => {});
      });

      await injectTarget(session);
      pushStateToAll();
    } catch {
      session.close();
      sessions.delete(target.id);
    }
  }

  function maybeNotifyNoCdp() {
    if (notifiedNoCdp || process.env.PROMPTDJ_NO_NOTIFY === '1') return;
    notifiedNoCdp = true;
    if (process.platform === 'darwin') {
      execFile(
        '/usr/bin/osascript',
        [
          '-e',
          'display notification "Run node scripts/enable_cdp.mjs once so PromptDj can animate the prompt snow bar." with title "PromptDj"',
        ],
        () => {},
      );
    }
  }

  async function pollOnce() {
    if (shuttingDown) return;
    const endpoint = discoverCdpEndpoint();
    if (!endpoint) {
      maybeNotifyNoCdp();
      schedulePoll(POLL_NO_CDP_MS);
      return;
    }

    notifiedNoCdp = false;
    try {
      const list = await fetchJsonList(endpoint.port);
      const targets = selectAntigravityTargets(list);
      const liveIds = new Set(targets.map((t) => t.id));

      for (const [id, session] of sessions.entries()) {
        if (!liveIds.has(id)) {
          session.close();
          sessions.delete(id);
        }
      }

      for (const target of targets) {
        if (!sessions.has(target.id)) {
          await attachTarget(target);
        }
      }
      schedulePoll(sessions.size > 0 ? POLL_CONNECTED_MS : POLL_DISCONNECTED_MS);
    } catch {
      schedulePoll(POLL_DISCONNECTED_MS);
    }
  }

  function schedulePoll(ms) {
    if (shuttingDown) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      void pollOnce();
    }, ms);
    pollTimer.unref?.();
  }

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (pollTimer) clearTimeout(pollTimer);
    stopWatchdog();
    audio.stop();

    const destroyExpr = 'window.__promptDjDestroy && window.__promptDjDestroy()';
    for (const session of sessions.values()) {
      session.sendQuiet('Runtime.evaluate', { expression: destroyExpr });
      setTimeout(() => session.close(), 60);
    }
    sessions.clear();
    setTimeout(() => process.exit(0), 180).unref?.();
  }

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  if (managedBySidecar) {
    stopWatchdog = startLanguageServerWatchdog(shutdown);
  }

  audio.start();
  void pollOnce();

  return { shutdown, audio, sessions };
}
