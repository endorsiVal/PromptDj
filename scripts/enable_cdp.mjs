#!/usr/bin/env node
/**
 * One-time, opt-in helper that launches Antigravity with Chromium remote debugging
 * (`--remote-debugging-port=0`) so PromptDj can animate the prompt snow bar without
 * patching Antigravity's `.app` bundle or `.asar` archive.
 *
 * Exports programmatic functions (`enableSnowBarCdp`, `removeSnowBarCdp`,
 * `getCdpSetupStatus`, `buildWatcherPlist`) for use by the PromptDj MCP server.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WATCHER_LAUNCH_AGENT_LABEL,
  WATCHER_PLIST_PATH,
  ensureStateDir,
  getWatcherLogPath,
  isMacWatcherInstalled,
  isOtherCdpPatchInstalled,
  removeWatcherLaunchAgent,
} from '../src/bridge/runtime.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
export const CDP_FLAG = '--remote-debugging-port=0';
export const MAC_LAUNCHER_NAME = 'Antigravity (PromptDj).app';
export const LINUX_MARKER = 'X-PromptDj-CDP=true';

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildWatcherPlist({
  label = WATCHER_LAUNCH_AGENT_LABEL,
  scriptPath = join(PLUGIN_ROOT, 'scripts', 'mac_cdp_watcher.jxa'),
  logPath = getWatcherLogPath(),
} = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/osascript</string>
    <string>-l</string>
    <string>JavaScript</string>
    <string>${escapeXml(scriptPath)}</string>
  </array>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
}

export function macLauncherPath(home = homedir()) {
  return join(home, 'Applications', MAC_LAUNCHER_NAME);
}

export function linuxDesktopPath(home = homedir()) {
  return join(home, '.local', 'share', 'applications', 'antigravity-promptdj.desktop');
}

export function createMacLauncher(appTarget = '/Applications/Antigravity.app', { home = homedir() } = {}) {
  const launcher = macLauncherPath(home);
  mkdirSync(dirname(launcher), { recursive: true });
  rmSync(launcher, { recursive: true, force: true });
  const script = `do shell script "open -a " & quoted form of "${appTarget}" & " --args ${CDP_FLAG}"`;
  execFileSync('/usr/bin/osacompile', ['-o', launcher, '-e', script], { stdio: 'ignore' });
  return { ok: true, mode: 'mac_launcher', path: launcher, message: `Created launcher at ${launcher}` };
}

export function installMacWatcher({ stateDir, pluginRoot = PLUGIN_ROOT } = {}) {
  ensureStateDir(stateDir);
  mkdirSync(dirname(WATCHER_PLIST_PATH), { recursive: true });
  const plist = buildWatcherPlist({
    scriptPath: join(pluginRoot, 'scripts', 'mac_cdp_watcher.jxa'),
    logPath: getWatcherLogPath(stateDir),
  });
  writeFileSync(WATCHER_PLIST_PATH, plist, 'utf8');
  try {
    execFileSync('/bin/launchctl', ['unload', '-w', WATCHER_PLIST_PATH], { stdio: 'ignore' });
  } catch {
    // Ignore unload errors when installing for the first time
  }
  execFileSync('/bin/launchctl', ['load', '-w', WATCHER_PLIST_PATH], { stdio: 'ignore' });
  return { ok: true, mode: 'mac_watcher', path: WATCHER_PLIST_PATH, message: `Installed LaunchAgent watcher at ${WATCHER_PLIST_PATH}` };
}

export function installLinuxDesktop({ home = homedir() } = {}) {
  const target = linuxDesktopPath(home);
  mkdirSync(dirname(target), { recursive: true });
  const body = `[Desktop Entry]
Type=Application
Name=Antigravity (PromptDj)
Comment=Launch Antigravity with loopback remote debugging for PromptDj
Exec=antigravity ${CDP_FLAG} %U
Terminal=false
Categories=Development;
${LINUX_MARKER}
`;
  writeFileSync(target, body, 'utf8');
  return { ok: true, mode: 'linux_desktop', path: target, message: `Created desktop entry at ${target}` };
}

export function getCdpSetupStatus({ home = homedir() } = {}) {
  const launcherExists = existsSync(macLauncherPath(home));
  const watcherExists = isMacWatcherInstalled();
  const linuxExists = existsSync(linuxDesktopPath(home));
  const otherPatch = isOtherCdpPatchInstalled(home);
  return {
    platform: process.platform,
    macLauncher: launcherExists ? macLauncherPath(home) : null,
    macWatcher: watcherExists ? WATCHER_PLIST_PATH : null,
    linuxDesktop: linuxExists ? linuxDesktopPath(home) : null,
    otherCdpPatchDetected: otherPatch,
  };
}

export function enableSnowBarCdp({
  watcher = false,
  force = false,
  appTarget = '/Applications/Antigravity.app',
  stateDir,
  pluginRoot = PLUGIN_ROOT,
  home = homedir(),
} = {}) {
  if (isOtherCdpPatchInstalled(home) && !force) {
    return {
      ok: true,
      skipped: true,
      mode: 'existing_cdp_patch',
      message: 'Another Antigravity CDP launcher/watcher is already installed; skipped duplicate setup.',
    };
  }
  if (process.platform === 'darwin') {
    if (watcher) return installMacWatcher({ stateDir, pluginRoot });
    return createMacLauncher(appTarget, { home });
  }
  if (process.platform === 'linux') {
    return installLinuxDesktop({ home });
  }
  return {
    ok: false,
    mode: 'manual',
    message: `Add "${CDP_FLAG}" to your Antigravity shortcut manually on ${process.platform}.`,
  };
}

export function removeSnowBarCdp({ home = homedir() } = {}) {
  const removed = [];
  if (existsSync(macLauncherPath(home))) {
    rmSync(macLauncherPath(home), { recursive: true, force: true });
    removed.push(macLauncherPath(home));
  }
  if (removeWatcherLaunchAgent()) {
    removed.push(WATCHER_PLIST_PATH);
  }
  if (existsSync(linuxDesktopPath(home))) {
    const content = readFileSync(linuxDesktopPath(home), 'utf8');
    if (content.includes(LINUX_MARKER)) {
      rmSync(linuxDesktopPath(home), { force: true });
      removed.push(linuxDesktopPath(home));
    }
  }
  return { ok: true, removed };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--status')) {
    console.log(JSON.stringify(getCdpSetupStatus(), null, 2));
    return;
  }
  if (args.includes('--remove')) {
    const res = removeSnowBarCdp();
    console.log(res.removed.length ? `Removed:\n- ${res.removed.join('\n- ')}` : 'Nothing to remove.');
    return;
  }

  const appIdx = args.indexOf('--app');
  const appTarget = appIdx !== -1 && args[appIdx + 1] ? args[appIdx + 1] : '/Applications/Antigravity.app';
  const res = enableSnowBarCdp({
    watcher: args.includes('--watcher'),
    force: args.includes('--force'),
    appTarget,
  });
  console.log(res.message);
  if (res.mode === 'mac_launcher') {
    console.log('Launch Antigravity via Spotlight or double-click that launcher to enable PromptDj.');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
