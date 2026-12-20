#!/usr/bin/env node
/**
 * PromptDj installer, validator, and diagnostics CLI.
 *
 * Usage:
 *   node scripts/install.mjs              # install plugin into ~/.gemini/config/plugins/prompt-dj + build audio helper
 *   node scripts/install.mjs --validate   # validate plugin manifest, sidecar, skill, and assets
 *   node scripts/install.mjs --status     # print installation, CDP, config, and audio helper status
 *   node scripts/install.mjs --uninstall  # cleanly remove plugin and optional CDP helpers
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverCdpEndpoint } from '../src/bridge/cdp_discovery.mjs';
import {
  getInstalledPluginDir,
  getStateDir,
  isMacWatcherInstalled,
  loadConfig,
  resolveAudioHelper,
} from '../src/bridge/runtime.mjs';
import { validatePluginDir } from '../src/core/manifest_check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');

function printStatus() {
  const installedDir = getInstalledPluginDir();
  const activeRoot = existsSync(installedDir) ? installedDir : PLUGIN_ROOT;
  const helper = resolveAudioHelper(activeRoot);
  const cdp = discoverCdpEndpoint();
  const report = {
    pluginRoot: PLUGIN_ROOT,
    installedDir,
    installed: existsSync(installedDir),
    platform: process.platform,
    audioHelper: helper,
    cdpEndpoint: cdp,
    macWatcherInstalled: isMacWatcherInstalled(),
    stateDir: getStateDir(),
    config: loadConfig(),
  };
  console.log(JSON.stringify(report, null, 2));
}

function runValidate() {
  const result = validatePluginDir(PLUGIN_ROOT);
  if (result.warnings.length > 0) {
    for (const w of result.warnings) console.warn(`WARN: ${w}`);
  }
  if (!result.ok) {
    for (const e of result.errors) console.error(`ERROR: ${e}`);
    process.exit(1);
  }
  console.log('PromptDj plugin validation passed (0 errors).');
}

function install() {
  runValidate();
  const dest = getInstalledPluginDir();
  if (resolve(dest) !== resolve(PLUGIN_ROOT)) {
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(dest, { recursive: true, force: true });
    cpSync(PLUGIN_ROOT, dest, {
      recursive: true,
      filter: (src) => !src.includes(`${join(PLUGIN_ROOT, '.git')}`),
    });
    console.log(`Installed PromptDj to ${dest}`);
  }

  if (process.platform === 'darwin') {
    console.log('Building/installing PromptDjAudio.app helper...');
    execFileSync(process.execPath, [join(dest, 'scripts', 'build-audio.mjs')], { stdio: 'inherit' });
    console.log('\nNext step (one-time): run `node ~/.gemini/config/plugins/prompt-dj/scripts/enable_cdp.mjs`');
    console.log('to create the zero-patch Antigravity (PromptDj) launcher.');
  } else {
    console.log('Installed on non-macOS host. Demo visualizer mode is ready out of the box.');
  }
}

function uninstall() {
  const dest = getInstalledPluginDir();
  try {
    execFileSync(process.execPath, [join(PLUGIN_ROOT, 'scripts', 'enable_cdp.mjs'), '--remove'], { stdio: 'inherit' });
  } catch {
    // Continue uninstall even if helper already removed
  }
  if (existsSync(dest)) {
    rmSync(dest, { recursive: true, force: true });
    console.log(`Removed ${dest}`);
  } else {
    console.log(`Plugin directory not present: ${dest}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--validate')) return runValidate();
  if (args.includes('--status')) return printStatus();
  if (args.includes('--uninstall')) return uninstall();
  return install();
}

main();
