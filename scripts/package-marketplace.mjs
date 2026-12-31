#!/usr/bin/env node
/**
 * Builds a clean, Marketplace-ready zip bundle (`dist/PromptDj-plugin-v<version>.zip`)
 * containing ONLY runtime plugin files with preserved Unix `0755` permissions on `scripts/*`,
 * validated with strict zero-warning checks.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPluginVersion } from '../src/bridge/runtime.mjs';
import { validatePluginDir } from '../src/core/manifest_check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;

const RUNTIME_FILES = ['plugin.json', 'mcp_config.json', 'README.md', 'LICENSE'];
const RUNTIME_DIRS = ['assets', 'native', 'skills', 'src'];
const RUNTIME_SCRIPTS = [
  'mcp-server.mjs',
  'build-audio.mjs',
  'enable_cdp.mjs',
  'install.mjs',
  'mac_cdp_watcher.jxa',
];

export function packageMarketplaceBundle({ pluginRoot = PLUGIN_ROOT, outDir = join(PLUGIN_ROOT, 'dist') } = {}) {
  const version = readPluginVersion(pluginRoot);
  const stageDir = join(tmpdir(), `promptdj-stage-${process.pid}-${Date.now()}`);
  mkdirSync(stageDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const zipName = `PromptDj-plugin-v${version}.zip`;
  const zipPath = join(outDir, zipName);
  rmSync(zipPath, { force: true });

  try {
    for (const f of RUNTIME_FILES) {
      const src = join(pluginRoot, f);
      if (existsSync(src)) cpSync(src, join(stageDir, f));
    }
    for (const d of RUNTIME_DIRS) {
      const src = join(pluginRoot, d);
      if (existsSync(src)) cpSync(src, join(stageDir, d), { recursive: true });
    }
    const stagedScripts = join(stageDir, 'scripts');
    mkdirSync(stagedScripts, { recursive: true });
    for (const s of RUNTIME_SCRIPTS) {
      const src = join(pluginRoot, 'scripts', s);
      if (!existsSync(src)) throw new Error(`Missing runtime script: scripts/${s}`);
      const dest = join(stagedScripts, s);
      cpSync(src, dest);
      chmodSync(dest, 0o755);
    }

    const validation = validatePluginDir(stageDir, { strict: true });
    if (!validation.ok) {
      const details = [...validation.errors.map((e) => `ERROR: ${e}`), ...validation.warnings.map((w) => `WARN: ${w}`)].join('\n');
      throw new Error(`Staged Marketplace bundle failed strict validation:\n${details}`);
    }

    // Create zip using Python zipfile so Unix 0755 executable bits are preserved identically on Linux & macOS.
    const pyScript = `
import os, stat, sys, zipfile
stage_dir, zip_path = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root, dirs, files in os.walk(stage_dir):
        dirs.sort()
        files.sort()
        for name in files:
            full = os.path.join(root, name)
            rel = os.path.relpath(full, stage_dir).replace(os.sep, '/')
            st = os.stat(full)
            zi = zipfile.ZipInfo(rel)
            zi.date_time = (2026, 12, 31, 0, 0, 0)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.create_system = 3
            mode = 0o100755 if rel.startswith('scripts/') else (0o100000 | stat.S_IMODE(st.st_mode))
            zi.external_attr = mode << 16
            with open(full, 'rb') as fp:
                zf.writestr(zi, fp.read())
`;
    execFileSync('python3', ['-c', pyScript, stageDir, zipPath], { stdio: 'inherit' });

    const size = statSync(zipPath).size;
    if (size > MAX_BUNDLE_BYTES) {
      throw new Error(`Marketplace bundle exceeds 10 MiB limit (${size} bytes)`);
    }

    return { ok: true, version, zipName, zipPath, size, files: readdirSync(stagedScripts) };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = packageMarketplaceBundle();
  console.log(`Packaged ${result.zipPath} (${(result.size / 1024).toFixed(1)} KiB)`);
}
