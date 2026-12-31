/**
 * Zero-dependency, zero-open-port CDP bridge daemon for PromptDj.
 *
 * Connects out to Antigravity's loopback DevToolsActivePort, injects the
 * renderer snow-bar visualizer (`visualizer.css` + `visualizer.js`), bridges
 * settings/status RPC via Runtime.addBinding('__promptDjRpc'), and streams
 * compact 60 FPS FFT frames without opening any TCP listening port.
 *
 * Strictly zero stdout writes so MCP stdio framing stays pure.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { enableSnowBarCdp, macLauncherPath, removeSnowBarCdp } from '../../scripts/enable_cdp.mjs';
import { isFrameSilent, packFrameArray } from '../core/audio_math.mjs';
import { normalizeConfig } from '../core/config.mjs';
import { AudioStreamClient } from './audio_client.mjs';
import { discoverCdpEndpoint, fetchJsonList, selectAntigravityTargets } from './cdp_discovery.mjs';
import {
  DEFAULT_PLUGIN_ROOT,
  appendBridgeLog,
  getStateDir,
  isMacWatcherInstalled,
  isOtherCdpPatchInstalled,
  loadConfig,
  openMacAudioPrivacySettings,
  readPluginVersion,
  resolveAudioHelper,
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

export function startBridge({
  managedBySidecar = false,
  pluginRoot = DEFAULT_PLUGIN_ROOT,
  stateDir = getStateDir(),
  enableCdp = true,
  notifyNoCdp = false,
  exitOnShutdown = false,
  autoProvision = true,
} = {}) {
  const version = readPluginVersion(pluginRoot);
  let config = loadConfig(stateDir);
  const { css, js } = readRendererAssets(pluginRoot);
  const sessions = new Map(); // targetId -> CdpSession
  let shuttingDown = false;
  let notifiedNoCdp = false;
  let lastActivePush = 0;
  let lastSilentPush = 0;
  let pollTimer = null;
  let stopWatchdog = () => {};
  let latestEndpoint = null;

  const audio = new AudioStreamClient({
    pluginRoot,
    stateDir,
    source: config.enabled ? config.source : 'off',
    fps: config.fpsCap,
    autoProvision,
  });

  function buildCdpStatus() {
    const endpoint = latestEndpoint || (enableCdp ? discoverCdpEndpoint() : null);
    return {
      enabled: enableCdp,
      available: Boolean(endpoint),
      connected: sessions.size > 0,
      targetCount: sessions.size,
      port: endpoint ? endpoint.port : null,
      launcherInstalled: process.platform === 'darwin' ? existsSync(macLauncherPath()) : false,
      watcherInstalled: isMacWatcherInstalled(),
      otherCdpPatch: isOtherCdpPatchInstalled(),
    };
  }

  function getState() {
    const helper = resolveAudioHelper(pluginRoot, stateDir);
    return {
      ok: true,
      version,
      config: { ...config },
      status: { ...audio.status },
      platform: process.platform,
      cdp: buildCdpStatus(),
      helper: helper ? { kind: helper.kind, location: helper.location, path: helper.appBundle || helper.executable } : null,
      pluginRoot,
      stateDir,
    };
  }

  function getLatestFrame() {
    const frame = audio.latestFrame;
    const active = Boolean(frame && !isFrameSilent(frame));
    return {
      ok: true,
      frame: frame || null,
      packed: frame ? packFrameArray(frame) : null,
      active,
      updatedAt: audio.latestFrameAt || 0,
      status: { ...audio.status },
      config: { ...config },
      cdp: buildCdpStatus(),
      platform: process.platform,
    };
  }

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

  function applyConfig(partial = {}) {
    const prevEnabled = config.enabled;
    const prevSource = config.source;
    config = saveConfig(normalizeConfig({ ...config, ...(partial || {}) }), stateDir);
    if (!config.enabled) {
      audio.setSource('off');
    } else if (!prevEnabled || prevSource !== config.source) {
      audio.setSource(config.source);
    }
    pushStateToAll();
    return getState();
  }

  function restartAudio() {
    audio.setSource(config.enabled ? config.source : 'off');
    audio.start();
    return getState();
  }

  async function provisionAudio({ force = false } = {}) {
    const res = await audio.provisionNow({ force: Boolean(force) });
    return { ...res, state: getState() };
  }

  async function setupMacos({ action, watcher = false, force = false } = {}) {
    if (action === 'provision_audio') {
      return provisionAudio({ force });
    }
    if (action === 'open_audio_settings') {
      const opened = await openMacAudioPrivacySettings();
      return { ok: opened, action, message: opened ? 'Opened System Settings → Screen & System Audio Recording.' : 'Audio settings shortcut is only available on macOS.', state: getState() };
    }
    if (action === 'restart_audio') {
      return { ...restartAudio(), action, message: 'Restarted PromptDj audio engine.' };
    }
    if (action === 'enable_snow_bar') {
      const res = enableSnowBarCdp({ watcher: Boolean(watcher), force: Boolean(force), stateDir, pluginRoot });
      if (enableCdp) void pollOnce();
      return { ...res, action, state: getState() };
    }
    if (action === 'remove_snow_bar_launcher') {
      const res = removeSnowBarCdp();
      return { ...res, action, message: res.removed.length ? `Removed ${res.removed.length} launcher item(s).` : 'No launcher items found.', state: getState() };
    }
    return { ok: false, error: `Unknown setup action: ${String(action)}`, state: getState() };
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
        result = getState();
      } else if (action === 'setConfig') {
        result = applyConfig(params || {});
      } else if (action === 'restartAudio') {
        result = restartAudio();
      } else if (action === 'openAudioSettings') {
        const opened = await openMacAudioPrivacySettings();
        result = { ok: opened };
      } else if (action === 'provisionAudio') {
        result = await provisionAudio({ force: Boolean(params?.force) });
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
      appendBridgeLog(stateDir, `Attached CDP target ${target.id}`);
    } catch (err) {
      appendBridgeLog(stateDir, `Failed to attach CDP target ${target.id}: ${err.message}`);
      session.close();
      sessions.delete(target.id);
    }
  }

  function maybeNotifyNoCdp() {
    if (!notifyNoCdp || notifiedNoCdp || process.env.PROMPTDJ_NO_NOTIFY === '1') return;
    notifiedNoCdp = true;
    if (process.platform === 'darwin') {
      execFile(
        '/usr/bin/osascript',
        [
          '-e',
          'display notification "Open PromptDj Studio to activate the prompt snow bar visualizer." with title "PromptDj"',
        ],
        () => {},
      );
    }
  }

  async function pollOnce() {
    if (shuttingDown || !enableCdp) return;
    const endpoint = discoverCdpEndpoint();
    latestEndpoint = endpoint;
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
    if (shuttingDown || !enableCdp) return;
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
    if (exitOnShutdown) {
      setTimeout(() => process.exit(0), 180).unref?.();
    }
  }

  if (exitOnShutdown) {
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }
  if (managedBySidecar) {
    stopWatchdog = startLanguageServerWatchdog(shutdown);
  }

  audio.start();
  if (enableCdp) void pollOnce();

  return {
    shutdown,
    audio,
    sessions,
    getState,
    getLatestFrame,
    setConfig: applyConfig,
    restartAudio,
    provisionAudio,
    setupMacos,
  };
}
