#!/usr/bin/env node
/**
 * One-time, opt-in helper that launches Antigravity with Chromium remote debugging
 * (`--remote-debugging-port=0`) so PromptDj can animate the prompt snow bar without
 * patching Antigravity's `.app` bundle or `.asar` archive.
 *
 * Usage:
 *   node scripts/enable_cdp.mjs            # macOS launcher app (zero background process) / Linux .desktop override
 *   node scripts/enable_cdp.mjs --watcher  # macOS opt-in 0%-CPU LaunchAgent watcher
 *   node scripts/enable_cdp.mjs --status   # inspect current setup
 *   node scripts/enable_cdp.mjs --remove   # cleanly remove launcher, watcher, and overrides
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WATCHER_LAUNCH_AGENT_LABEL,
  WATCHER_LOG_PATH,
  WATCHER_PLIST_PATH,
  ensureStateDir,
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
  logPath = WATCHER_LOG_PATH,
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

function createMacLauncher(appTarget = '/Applications/Antigravity.app') {
  const launcher = macLauncherPath();
  mkdirSync(dirname(launcher), { recursive: true });
  rmSync(launcher, { recursive: true, force: true });
  const script = `do shell script "open -a " & quoted form of "${appTarget}" & " --args ${CDP_FLAG}"`;
  execFileSync('/usr/bin/osacompile', ['-o', launcher, '-e', script], { stdio: 'inherit' });
  console.log(`Created launcher: ${launcher}`);
  console.log('Launch Antigravity via Spotlight or double-click that launcher to enable PromptDj.');
}

function installMacWatcher() {
  ensureStateDir();
  mkdirSync(dirname(WATCHER_PLIST_PATH), { recursive: true });
  writeFileSync(WATCHER_PLIST_PATH, buildWatcherPlist(), 'utf8');
  execFileSync('/bin/launchctl', ['unload', '-w', WATCHER_PLIST_PATH], { stdio: 'ignore' });
  execFileSync('/bin/launchctl', ['load', '-w', WATCHER_PLIST_PATH], { stdio: 'inherit' });
  console.log(`Installed LaunchAgent watcher: ${WATCHER_PLIST_PATH}`);
}

function installLinuxDesktop() {
  const target = linuxDesktopPath();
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
  console.log(`Created desktop entry: ${target}`);
}

function status() {
  const launcherExists = existsSync(macLauncherPath());
  const watcherExists = isMacWatcherInstalled();
  const linuxExists = existsSync(linuxDesktopPath());
  const otherPatch = isOtherCdpPatchInstalled();
  return {
    platform: process.platform,
    macLauncher: launcherExists ? macLauncherPath() : null,
    macWatcher: watcherExists ? WATCHER_PLIST_PATH : null,
    linuxDesktop: linuxExists ? linuxDesktopPath() : null,
    otherCdpPatchDetected: otherPatch,
  };
}

function removeAll() {
  let removed = [];
  if (existsSync(macLauncherPath())) {
    rmSync(macLauncherPath(), { recursive: true, force: true });
    removed.push(macLauncherPath());
  }
  if (removeWatcherLaunchAgent()) {
    removed.push(WATCHER_PLIST_PATH);
  }
  if (existsSync(linuxDesktopPath())) {
    const content = readFileSync(linuxDesktopPath(), 'utf8');
    if (content.includes(LINUX_MARKER)) {
      rmSync(linuxDesktopPath(), { force: true });
      removed.push(linuxDesktopPath());
    }
  }
  console.log(removed.length ? `Removed:\n- ${removed.join('\n- ')}` : 'Nothing to remove.');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--status')) {
    console.log(JSON.stringify(status(), null, 2));
    return;
  }
  if (args.includes('--remove')) {
    removeAll();
    return;
  }

  const force = args.includes('--force');
  if (isOtherCdpPatchInstalled() && !force) {
    console.log('Another Antigravity CDP launcher/watcher is already installed; skipping duplicate setup.');
    console.log('Pass --force if you still want to create PromptDj\'s launcher.');
    return;
  }

  if (process.platform === 'darwin') {
    if (args.includes('--watcher')) {
      installMacWatcher();
    } else {
      const appIdx = args.indexOf('--app');
      const targetApp = appIdx !== -1 && args[appIdx + 1] ? args[appIdx + 1] : '/Applications/Antigravity.app';
      createMacLauncher(targetApp);
    }
  } else if (process.platform === 'linux') {
    installLinuxDesktop();
  } else {
    console.log(`Add "${CDP_FLAG}" to your Antigravity shortcut manually on ${process.platform}.`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
