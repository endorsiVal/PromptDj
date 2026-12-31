#!/usr/bin/env node
/**
 * PromptDj installer, strict validator, and diagnostics CLI.
 *
 * Usage:
 *   node scripts/install.mjs              # install plugin into ~/.gemini/config/plugins/prompt-dj + provision helper in PLUGIN_DATA
 *   node scripts/install.mjs --validate   # strict Marketplace validation (0 errors, 0 warnings)
 *   node scripts/install.mjs --status     # print installation, CDP, MCP, config, and audio helper status
 *   node scripts/install.mjs --uninstall  # cleanly remove plugin and optional CDP helpers
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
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
  const stateDir = getStateDir();
  const helper = resolveAudioHelper(activeRoot, stateDir);
  const cdp = discoverCdpEndpoint();
  const report = {
    pluginRoot: PLUGIN_ROOT,
    installedDir,
    installed: existsSync(installedDir),
    mcpConfigPresent: existsSync(join(activeRoot, 'mcp_config.json')),
    platform: process.platform,
    audioHelper: helper,
    cdpEndpoint: cdp,
    macWatcherInstalled: isMacWatcherInstalled(),
    stateDir,
    config: loadConfig(stateDir),
  };
  console.log(JSON.stringify(report, null, 2));
}

function runValidate() {
  const result = validatePluginDir(PLUGIN_ROOT, { strict: true });
  for (const w of result.warnings) console.warn(`WARN: ${w}`);
  for (const e of result.errors) console.error(`ERROR: ${e}`);
  if (!result.ok) {
    process.exit(1);
  }
  console.log('PromptDj Marketplace validation passed (0 errors, 0 warnings).');
}

function install() {
  runValidate();
  const dest = getInstalledPluginDir();
  const stateDir = getStateDir();
  if (resolve(dest) !== resolve(PLUGIN_ROOT)) {
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(dest, { recursive: true, force: true });
    cpSync(PLUGIN_ROOT, dest, {
      recursive: true,
      filter: (src) => !src.includes(`${join(PLUGIN_ROOT, '.git')}`) && !src.includes(`${join(PLUGIN_ROOT, 'dist')}`),
    });
    const destScripts = join(dest, 'scripts');
    if (existsSync(destScripts)) {
      for (const name of readdirSync(destScripts)) {
        const full = join(destScripts, name);
        if (statSync(full).isFile()) chmodSync(full, 0o755);
      }
    }
    console.log(`Installed PromptDj to ${dest}`);
  }

  if (process.platform === 'darwin') {
    console.log(`Provisioning PromptDjAudio.app helper into ${stateDir}...`);
    execFileSync(process.execPath, [join(dest, 'scripts', 'build-audio.mjs'), '--out', stateDir], { stdio: 'inherit' });
    console.log('\nOptional (for Prompt Box Snow Bar): open PromptDj Studio inside Antigravity and click');
    console.log('"Activate on Prompt Snow Bar", or run `node ~/.gemini/config/plugins/prompt-dj/scripts/enable_cdp.mjs`.');
  } else {
    console.log('Installed on non-macOS host. PromptDj Studio & Demo visualizer mode are ready immediately.');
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
