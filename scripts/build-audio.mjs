#!/usr/bin/env node
/**
 * Builds the native macOS PromptDjAudio.app helper bundle from native/promptdj-audio.swift
 * using Apple's Xcode Command Line Tools (`xcrun swiftc`), OR downloads a SHA-256-verified
 * prebuilt universal binary archive from the official PromptDj GitHub Releases.
 *
 * Defaults to `${PLUGIN_DATA}` when set so read-only Marketplace plugin directories
 * are never written to.
 *
 * Usage:
 *   node scripts/build-audio.mjs                  # compile for host arch (or download fallback)
 *   node scripts/build-audio.mjs --universal      # compile arm64 + x86_64 universal binary
 *   node scripts/build-audio.mjs --sign "<id>"    # codesign with a stable cert (avoids TCC re-prompts)
 *   node scripts/build-audio.mjs --download       # download SHA-256-verified prebuilt release archive
 *   node scripts/build-audio.mjs --out <dir>      # custom output dir
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeNativeSourceHash,
  getReleaseAssetUrls,
  validateTarEntryList,
  verifySha256File,
  writeHelperMeta,
} from '../src/bridge/audio_provisioner.mjs';
import { readPluginVersion } from '../src/bridge/runtime.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const SWIFT_SRC = join(PLUGIN_ROOT, 'native', 'promptdj-audio.swift');
const PLIST_TPL = join(PLUGIN_ROOT, 'native', 'Info.plist.template');

function parseArgs(argv) {
  const defaultOut = process.env.PLUGIN_DATA ? resolve(process.env.PLUGIN_DATA) : join(PLUGIN_ROOT, 'bin');
  const opts = {
    universal: argv.includes('--universal'),
    download: argv.includes('--download'),
    bare: argv.includes('--bare'),
    signIdentity: '-',
    outDir: defaultOut,
    writeMeta: Boolean(process.env.PLUGIN_DATA),
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sign' && argv[i + 1]) opts.signIdentity = argv[++i];
    if (argv[i] === '--out' && argv[i + 1]) {
      opts.outDir = resolve(argv[++i]);
      opts.writeMeta = resolve(opts.outDir) !== join(PLUGIN_ROOT, 'bin');
    }
  }
  return opts;
}

function hasSwiftCompiler() {
  try {
    execFileSync('/usr/bin/xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function compileArch(targetArch, outPath) {
  const target = `${targetArch}-apple-macos13.0`;
  console.log(`Compiling PromptDjAudio for ${target}...`);
  execFileSync(
    '/usr/bin/xcrun',
    [
      'swiftc',
      '-O',
      '-target',
      target,
      '-framework',
      'Foundation',
      '-framework',
      'CoreAudio',
      '-framework',
      'AudioToolbox',
      '-framework',
      'Accelerate',
      '-framework',
      'ScreenCaptureKit',
      '-framework',
      'CoreMedia',
      SWIFT_SRC,
      '-o',
      outPath,
    ],
    { stdio: 'inherit' },
  );
}

function recordMetaIfNeeded(outDir, writeMeta, method) {
  if (!writeMeta) return;
  const sourceHash = computeNativeSourceHash(PLUGIN_ROOT);
  writeHelperMeta(outDir, {
    sourceHash: sourceHash || method,
    version: readPluginVersion(PLUGIN_ROOT),
    method,
    builtAt: new Date().toISOString(),
  });
}

function assembleAppBundle(binaryPath, outDir, signIdentity, writeMeta) {
  const appDir = join(outDir, 'PromptDjAudio.app');
  const contentsDir = join(appDir, 'Contents');
  const macOsDir = join(contentsDir, 'MacOS');
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(macOsDir, { recursive: true });

  const destExec = join(macOsDir, 'PromptDjAudio');
  copyFileSync(binaryPath, destExec);
  chmodSync(destExec, 0o755);

  const plist = readFileSync(PLIST_TPL, 'utf8');
  writeFileSync(join(contentsDir, 'Info.plist'), plist, 'utf8');

  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', signIdentity, appDir], {
    stdio: 'inherit',
  });
  recordMetaIfNeeded(outDir, writeMeta, 'compiled');

  console.log(`Built ${appDir}`);
  return appDir;
}

function downloadPrebuilt(outDir, signIdentity, writeMeta) {
  mkdirSync(outDir, { recursive: true });
  const version = readPluginVersion(PLUGIN_ROOT);
  const candidates = getReleaseAssetUrls(version);
  const archive = join(outDir, 'PromptDjAudio-macos-universal.tar.gz');
  const shaFile = join(outDir, 'PromptDjAudio-macos-universal.tar.gz.sha256');
  let lastErr = null;

  for (const { archiveUrl, shaUrl } of candidates) {
    try {
      console.log(`Downloading prebuilt PromptDjAudio.app from ${archiveUrl}...`);
      execFileSync('/usr/bin/curl', ['-fsSL', '-L', archiveUrl, '-o', archive], { stdio: 'inherit' });
      execFileSync('/usr/bin/curl', ['-fsSL', '-L', shaUrl, '-o', shaFile], { stdio: 'inherit' });

      const check = verifySha256File(archive, readFileSync(shaFile, 'utf8'));
      if (!check.ok) throw new Error(check.error);

      const listOut = execFileSync('/usr/bin/tar', ['-tzf', archive], { encoding: 'utf8' });
      const valid = validateTarEntryList(listOut.split(/\r?\n/).filter(Boolean));
      if (!valid.ok) throw new Error(valid.error);

      execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', outDir], { stdio: 'inherit' });
      const appPath = join(outDir, 'PromptDjAudio.app');
      if (!existsSync(join(appPath, 'Contents', 'MacOS', 'PromptDjAudio'))) {
        throw new Error('Downloaded archive did not contain PromptDjAudio.app');
      }
      chmodSync(join(appPath, 'Contents', 'MacOS', 'PromptDjAudio'), 0o755);
      try {
        execFileSync('/usr/bin/xattr', ['-cr', appPath], { stdio: 'ignore' });
      } catch {
        // Ignore xattr failures
      }
      execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', signIdentity, appPath], {
        stdio: 'inherit',
      });
      recordMetaIfNeeded(outDir, writeMeta, 'downloaded');
      console.log(`Installed verified prebuilt ${appPath}`);
      return appPath;
    } catch (err) {
      lastErr = err;
      console.warn(`Download attempt failed: ${err.message}`);
    } finally {
      rmSync(archive, { force: true });
      rmSync(shaFile, { force: true });
    }
  }
  throw lastErr || new Error('Failed to download prebuilt PromptDjAudio.app');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (process.platform !== 'darwin') {
    console.log('Note: PromptDjAudio native capture targets macOS.');
    console.log('On Linux/Windows, PromptDj runs seamlessly in Demo visualizer mode.');
    process.exit(0);
  }

  mkdirSync(opts.outDir, { recursive: true });

  if (opts.download) {
    downloadPrebuilt(opts.outDir, opts.signIdentity, opts.writeMeta);
    return;
  }

  if (!hasSwiftCompiler()) {
    console.log('Xcode Command Line Tools (swiftc) not detected; trying prebuilt release download...');
    try {
      downloadPrebuilt(opts.outDir, opts.signIdentity, opts.writeMeta);
      return;
    } catch (err) {
      console.error(`Failed to download prebuilt binary: ${err.message}`);
      console.error('Install Command Line Tools with: xcode-select --install');
      process.exit(1);
    }
  }

  const tmpDir = join(opts.outDir, '.tmp-build');
  mkdirSync(tmpDir, { recursive: true });
  try {
    let finalBin;
    if (opts.universal) {
      const armBin = join(tmpDir, 'PromptDjAudio-arm64');
      const x64Bin = join(tmpDir, 'PromptDjAudio-x86_64');
      finalBin = join(tmpDir, 'PromptDjAudio-universal');
      compileArch('arm64', armBin);
      compileArch('x86_64', x64Bin);
      execFileSync('/usr/bin/lipo', ['-create', armBin, x64Bin, '-output', finalBin], { stdio: 'inherit' });
    } else {
      const hostArch = arch() === 'x64' ? 'x86_64' : 'arm64';
      finalBin = join(tmpDir, `PromptDjAudio-${hostArch}`);
      compileArch(hostArch, finalBin);
    }

    if (opts.bare) {
      const dest = join(opts.outDir, 'PromptDjAudio');
      copyFileSync(finalBin, dest);
      chmodSync(dest, 0o755);
      console.log(`Built bare binary ${dest}`);
    } else {
      assembleAppBundle(finalBin, opts.outDir, opts.signIdentity, opts.writeMeta);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
