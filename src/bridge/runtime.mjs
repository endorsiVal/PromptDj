/**
 * Runtime paths, persistent config management, and macOS helper discovery.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PLUGIN_ROOT = resolve(HERE, '..', '..');

export const WATCHER_LAUNCH_AGENT_LABEL = 'io.github.endorsival.promptdj.cdp-watcher';
export const WATCHER_PLIST_PATH = join(homedir(), 'Library/LaunchAgents', `${WATCHER_LAUNCH_AGENT_LABEL}.plist`);
export const MAC_PRIVACY_AUDIO_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

export function getStateDir({ env = process.env, home = homedir() } = {}) {
  if (env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) return env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  return join(home, '.gemini', 'antigravity', 'sidecar_data', 'prompt-dj', 'bridge', 'data');
}

export const WATCHER_LOG_PATH = join(getStateDir(), 'cdp-watcher.log');

export function ensureStateDir(dir = getStateDir()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function getConfigPath(stateDir = getStateDir()) {
  return join(stateDir, 'config.json');
}

export function loadConfig(stateDir = getStateDir()) {
  const file = getConfigPath(stateDir);
  if (!existsSync(file)) return { ...DEFAULT_CONFIG };
  try {
    return normalizeConfig(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(partial, stateDir = getStateDir()) {
  ensureStateDir(stateDir);
  const current = loadConfig(stateDir);
  const next = normalizeConfig({ ...current, ...partial });
  const target = getConfigPath(stateDir);
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, target);
  return next;
}

export function resolveAudioHelper(pluginRoot = DEFAULT_PLUGIN_ROOT) {
  const appBundle = join(pluginRoot, 'bin', 'PromptDjAudio.app');
  const appExec = join(appBundle, 'Contents', 'MacOS', 'PromptDjAudio');
  if (existsSync(appExec)) {
    return { kind: 'app', appBundle, executable: appExec };
  }
  const bareBin = join(pluginRoot, 'bin', 'PromptDjAudio');
  if (existsSync(bareBin)) {
    return { kind: 'bin', appBundle: null, executable: bareBin };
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

export function openMacAudioPrivacySettings() {
  if (process.platform !== 'darwin') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('/usr/bin/open', [MAC_PRIVACY_AUDIO_URL], (err) => resolve(!err));
  });
}

export function getInstalledPluginDir(home = homedir()) {
  return join(home, '.gemini', 'config', 'plugins', 'prompt-dj');
}
