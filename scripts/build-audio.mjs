#!/usr/bin/env node
/**
 * Builds the native macOS PromptDjAudio.app helper bundle from native/promptdj-audio.swift
 * using Apple's Xcode Command Line Tools (`xcrun swiftc`), OR downloads a prebuilt
 * universal binary archive from the official PromptDj GitHub Releases.
 *
 * Usage:
 *   node scripts/build-audio.mjs                  # compile for host arch (or download fallback)
 *   node scripts/build-audio.mjs --universal      # compile arm64 + x86_64 universal binary
 *   node scripts/build-audio.mjs --sign "<id>"    # codesign with a stable cert (avoids TCC re-prompts)
 *   node scripts/build-audio.mjs --download       # download prebuilt release archive
 *   node scripts/build-audio.mjs --out <dir>      # custom output dir (default: <pluginRoot>/bin)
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

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const SWIFT_SRC = join(PLUGIN_ROOT, 'native', 'promptdj-audio.swift');
const PLIST_TPL = join(PLUGIN_ROOT, 'native', 'Info.plist.template');
const RELEASE_URL =
  'https://github.com/endorsiVal/PromptDj/releases/latest/download/PromptDjAudio-macos-universal.tar.gz';

function parseArgs(argv) {
  const opts = {
    universal: argv.includes('--universal'),
    download: argv.includes('--download'),
    bare: argv.includes('--bare'),
    signIdentity: '-',
    outDir: join(PLUGIN_ROOT, 'bin'),
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sign' && argv[i + 1]) opts.signIdentity = argv[++i];
    if (argv[i] === '--out' && argv[i + 1]) opts.outDir = resolve(argv[++i]);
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
  const args = [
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
  ];
  execFileSync('/usr/bin/xcrun', args, { stdio: 'inherit' });
}

function assembleAppBundle(binaryPath, outDir, signIdentity) {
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

  // Sign app bundle so TCC recognizes a clean bundle identity.
  try {
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', signIdentity, appDir], {
      stdio: 'inherit',
    });
  } catch (err) {
    console.warn(`Warning: codesign failed (${err.message}).`);
  }

  console.log(`Built ${appDir}`);
  return appDir;
}

function downloadPrebuilt(outDir) {
  mkdirSync(outDir, { recursive: true });
  const archive = join(outDir, 'PromptDjAudio-macos-universal.tar.gz');
  console.log(`Downloading prebuilt PromptDjAudio.app from ${RELEASE_URL}...`);
  execFileSync('/usr/bin/curl', ['-fsSL', '-L', RELEASE_URL, '-o', archive], { stdio: 'inherit' });
  execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', outDir], { stdio: 'inherit' });
  rmSync(archive, { force: true });
  const appPath = join(outDir, 'PromptDjAudio.app');
  if (existsSync(appPath)) {
    try {
      execFileSync('/usr/bin/xattr', ['-cr', appPath], { stdio: 'ignore' });
    } catch {
      // Ignore xattr failures
    }
    console.log(`Installed prebuilt ${appPath}`);
    return appPath;
  }
  throw new Error('Downloaded archive did not contain PromptDjAudio.app');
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
    downloadPrebuilt(opts.outDir);
    return;
  }

  if (!hasSwiftCompiler()) {
    console.log('Xcode Command Line Tools (swiftc) not detected; trying prebuilt release download...');
    try {
      downloadPrebuilt(opts.outDir);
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
      assembleAppBundle(finalBin, opts.outDir, opts.signIdentity);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
