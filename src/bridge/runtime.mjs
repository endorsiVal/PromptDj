/**
 * Runtime paths, persistent config management (with legacy sidecar migration),
 * IPC socket helpers, and macOS helper discovery for PromptDj.
 *
 * Strictly zero stdout writes so MCP stdio framing is never corrupted.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PLUGIN_ROOT = resolve(HERE, '..', '..');

export const WATCHER_LAUNCH_AGENT_LABEL = 'io.github.endorsival.promptdj.cdp-watcher';
export const WATCHER_PLIST_PATH = join(homedir(), 'Library/LaunchAgents', `${WATCHER_LAUNCH_AGENT_LABEL}.plist`);
export const MAC_PRIVACY_AUDIO_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

export function getLegacySidecarStateDir(home = homedir()) {
  return join(home, '.gemini', 'antigravity', 'sidecar_data', 'prompt-dj', 'bridge', 'data');
}

export function getStateDir({ dataDir, env = process.env, home = homedir() } = {}) {
  if (dataDir && String(dataDir).trim()) return resolve(String(dataDir).trim());
  if (env.PLUGIN_DATA && String(env.PLUGIN_DATA).trim()) return resolve(String(env.PLUGIN_DATA).trim());
  if (env.PROMPTDJ_DATA_DIR && String(env.PROMPTDJ_DATA_DIR).trim()) return resolve(String(env.PROMPTDJ_DATA_DIR).trim());
  if (env.ANTIGRAVITY_EXECUTABLE_DATA_DIR && String(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR).trim()) {
    return resolve(String(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR).trim());
  }
  return join(home, '.gemini', 'antigravity', 'plugin_data', 'prompt-dj');
}

export function getLeaderPidPath(stateDir = getStateDir()) {
  return join(stateDir, '.bridge.pid');
}

export function getBridgeLogPath(stateDir = getStateDir()) {
  return join(stateDir, 'bridge.log');
}

export function getWatcherLogPath(stateDir = getStateDir()) {
  return join(stateDir, 'cdp-watcher.log');
}

export const WATCHER_LOG_PATH = getWatcherLogPath();

/**
 * Returns a short (<50 bytes) Unix domain socket path that always fits inside
 * macOS's 104-byte `sockaddr_un.sun_path` limit, scoped deterministically to `stateDir`.
 */
export function getIpcSocketPath(stateDir = getStateDir()) {
  const hash = createHash('sha256').update(resolve(stateDir)).digest('hex').slice(0, 12);
  const base = tmpdir();
  const shortDir = base.length > 52 ? '/tmp' : base;
  return join(shortDir, `pdj-ipc-${hash}.sock`);
}

export function isNonDesktopHost(env = process.env) {
  if (String(env?.PROMPTDJ_FORCE_BRIDGE || '').trim() === '1') return false;
  const candidates = [
    env?.PLUGIN_DATA,
    env?.ANTIGRAVITY_EXECUTABLE_DATA_DIR,
    env?.ANTIGRAVITY_APP_DATA_DIR,
    env?.JETSKI_APP_DATA_DIR,
  ];
  for (const raw of candidates) {
    const val = String(raw || '').trim();
    if (!val) continue;
    if (/(?:^|[\\/])antigravity-(?:cli|ide)(?:[\\/]|$)/i.test(val)) return true;
  }
  return false;
}

export function ensureStateDir(dir = getStateDir()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function getConfigPath(stateDir = getStateDir()) {
  return join(stateDir, 'config.json');
}

export function readPluginVersion(pluginRoot = DEFAULT_PLUGIN_ROOT) {
  for (const file of ['plugin.json', 'package.json']) {
    try {
      const p = join(pluginRoot, file);
      if (!existsSync(p)) continue;
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Ignore parse failures and check next file
    }
  }
  return '2.0.0';
}

export function loadConfig(stateDir = getStateDir(), { home = homedir() } = {}) {
  const file = getConfigPath(stateDir);
  if (existsSync(file)) {
    try {
      return normalizeConfig(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  // Seamlessly migrate settings from v1.0.0 sidecar_data directory if present.
  const legacyFile = join(getLegacySidecarStateDir(home), 'config.json');
  if (resolve(legacyFile) !== resolve(file) && existsSync(legacyFile)) {
    try {
      return normalizeConfig(JSON.parse(readFileSync(legacyFile, 'utf8')));
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  return { ...DEFAULT_CONFIG };
}

export function saveConfig(partial, stateDir = getStateDir(), { home = homedir() } = {}) {
  ensureStateDir(stateDir);
  const current = loadConfig(stateDir, { home });
  const next = normalizeConfig({ ...current, ...partial });
  const target = getConfigPath(stateDir);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, target);
  return next;
}

export function resolveAudioHelper(pluginRoot = DEFAULT_PLUGIN_ROOT, stateDir = getStateDir()) {
  const candidates = [
    { kind: 'app', appBundle: join(stateDir, 'PromptDjAudio.app'), executable: join(stateDir, 'PromptDjAudio.app', 'Contents', 'MacOS', 'PromptDjAudio'), location: 'plugin_data' },
    { kind: 'app', appBundle: join(pluginRoot, 'bin', 'PromptDjAudio.app'), executable: join(pluginRoot, 'bin', 'PromptDjAudio.app', 'Contents', 'MacOS', 'PromptDjAudio'), location: 'plugin_root' },
    { kind: 'bin', appBundle: null, executable: join(stateDir, 'PromptDjAudio'), location: 'plugin_data' },
    { kind: 'bin', appBundle: null, executable: join(pluginRoot, 'bin', 'PromptDjAudio'), location: 'plugin_root' },
  ];
  for (const c of candidates) {
    if (existsSync(c.executable)) {
      return { kind: c.kind, appBundle: c.appBundle, executable: c.executable, location: c.location };
    }
  }
  return null;
}

export function isMacWatcherInstalled() {
  return process.platform === 'darwin' && existsSync(WATCHER_PLIST_PATH);
}

export function removeWatcherLaunchAgent() {
  if (process.platform !== 'darwin') return false;
  if (!existsSync(WATCHER_PLIST_PATH)) return false;
  try {
    execFile('/bin/launchctl', ['unload', '-w', WATCHER_PLIST_PATH], () => {});
  } catch {
    // Ignore unload errors
  }
  try {
    rmSync(WATCHER_PLIST_PATH, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function isOtherCdpPatchInstalled(home = homedir()) {
  const markers = [
    join(home, 'Library/LaunchAgents/com.chuanban.cdp-watcher.plist'),
    join(home, 'Library/LaunchAgents/com.agy-open-with.cdp-watcher.plist'),
    join(home, 'Applications/Antigravity (Chuanban).app'),
  ];
  return markers.some((m) => existsSync(m));
}

export function truncateLogIfOversized(filePath, maxBytes = 256 * 1024) {
  try {
    if (!existsSync(filePath)) return;
    const raw = readFileSync(filePath);
    if (raw.length > maxBytes) {
      writeFileSync(filePath, raw.subarray(raw.length - Math.floor(maxBytes / 2)));
    }
  } catch {
    // Best-effort rotation
  }
}

export function appendBridgeLog(stateDir, message) {
  try {
    const dir = ensureStateDir(stateDir);
    const logPath = getBridgeLogPath(dir);
    truncateLogIfOversized(logPath);
    appendFileSync(logPath, `[${new Date().toISOString()}] [pid:${process.pid}] ${String(message)}\n`, { mode: 0o600 });
  } catch {
    // Never throw from logging; never touch stdout
  }
}

export function openMacAudioPrivacySettings() {
  if (process.platform !== 'darwin') return Promise.resolve(false);
  return new Promise((resolvePromise) => {
    execFile('/usr/bin/open', [MAC_PRIVACY_AUDIO_URL], (err) => resolvePromise(!err));
  });
}

export function getInstalledPluginDir(home = homedir()) {
  return join(home, '.gemini', 'config', 'plugins', 'prompt-dj');
}
