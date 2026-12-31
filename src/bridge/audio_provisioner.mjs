/**
 * Zero-manual-step macOS audio helper auto-provisioner.
 *
 * Ensures `${PLUGIN_DATA}/PromptDjAudio.app` exists and matches the bundled
 * native Swift source hash without ever writing into read-only `${PLUGIN_ROOT}`.
 *
 * Priority:
 *   1. Reuse `${PLUGIN_DATA}/PromptDjAudio.app` if `.audio-helper-meta.json` matches
 *      the SHA-256 of `native/promptdj-audio.swift` + `native/Info.plist.template`
 *      (preserves macOS TCC System Audio Recording grant across JS/UI plugin updates!).
 *   2. Copy prebuilt `${PLUGIN_ROOT}/bin/PromptDjAudio.app` if present.
 *   3. Compile host arch natively via `/usr/bin/xcrun swiftc` (zero network, zero quarantine).
 *   4. Download pinned GitHub Release universal archive with SHA-256 verification and
 *      safe tar entry validation, clear quarantine, and ad-hoc codesign.
 *
 * Strictly zero stdout writes so MCP stdio framing stays pure.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { arch } from 'node:os';
import { join } from 'node:path';
import {
  appendBridgeLog,
  ensureStateDir,
  readPluginVersion,
  resolveAudioHelper,
} from './runtime.mjs';

export const HELPER_META_FILENAME = '.audio-helper-meta.json';
export const BUILD_LOCK_DIRNAME = '.audio-build.lock';

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || err.message || '').trim();
        const wrapped = new Error(detail || `${cmd} exited with error`);
        wrapped.cause = err;
        rejectPromise(wrapped);
        return;
      }
      resolvePromise({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/**
 * Computes a deterministic SHA-256 over only the native helper source files so
 * JS/CSS/UI plugin updates do not unnecessarily invalidate PromptDjAudio.app or
 * its macOS TCC System Audio Recording grant.
 */
export function computeNativeSourceHash(pluginRoot) {
  const swiftPath = join(pluginRoot, 'native', 'promptdj-audio.swift');
  const plistPath = join(pluginRoot, 'native', 'Info.plist.template');
  if (!existsSync(swiftPath) || !existsSync(plistPath)) return null;
  const h = createHash('sha256');
  h.update('swift:\n');
  h.update(readFileSync(swiftPath));
  h.update('\nplist:\n');
  h.update(readFileSync(plistPath));
  return h.digest('hex');
}

export function getHelperMetaPath(stateDir) {
  return join(stateDir, HELPER_META_FILENAME);
}

export function readHelperMeta(stateDir) {
  const file = getHelperMetaPath(stateDir);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeHelperMeta(stateDir, meta) {
  ensureStateDir(stateDir);
  const file = getHelperMetaPath(stateDir);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
  return meta;
}

/**
 * Rejects any tar archive member that attempts path traversal, uses an absolute
 * path, contains NUL bytes, or escapes `PromptDjAudio.app/`.
 */
export function validateTarEntryList(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: false, error: 'Archive is empty' };
  }
  let sawAppRoot = false;
  for (const raw of entries) {
    const entry = String(raw || '').trim();
    if (!entry) continue;
    if (entry.includes('\0')) {
      return { ok: false, error: `Invalid NUL byte in archive entry: ${entry}` };
    }
    if (entry.startsWith('/') || entry.startsWith('\\')) {
      return { ok: false, error: `Absolute path rejected in archive: ${entry}` };
    }
    const normalized = entry.replace(/^\.\//, '');
    const parts = normalized.split(/[\\/]+/).filter(Boolean);
    if (parts.includes('..')) {
      return { ok: false, error: `Path traversal rejected in archive: ${entry}` };
    }
    if (parts[0] !== 'PromptDjAudio.app') {
      return { ok: false, error: `Unexpected archive entry outside PromptDjAudio.app: ${entry}` };
    }
    sawAppRoot = true;
  }
  if (!sawAppRoot) {
    return { ok: false, error: 'Archive does not contain PromptDjAudio.app' };
  }
  return { ok: true };
}

export function parseExpectedSha256(raw) {
  const match = String(raw || '').trim().match(/^([a-fA-F0-9]{64})(?:\s|$)/);
  return match ? match[1].toLowerCase() : null;
}

export function verifySha256File(filePath, expectedHexOrChecksumFileText) {
  const expected = parseExpectedSha256(expectedHexOrChecksumFileText);
  if (!expected) {
    return { ok: false, actual: null, expected: null, error: 'Invalid SHA-256 digest format' };
  }
  const digest = createHash('sha256').update(readFileSync(filePath)).digest('hex').toLowerCase();
  if (digest !== expected) {
    return { ok: false, actual: digest, expected, error: `SHA-256 mismatch (expected ${expected}, got ${digest})` };
  }
  return { ok: true, actual: digest, expected };
}

async function acquireBuildLock(stateDir, { timeoutMs = 60000, staleMs = 120000 } = {}) {
  ensureStateDir(stateDir);
  const lockDir = join(stateDir, BUILD_LOCK_DIRNAME);
  const pidFile = join(lockDir, 'pid');
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      mkdirSync(lockDir, { mode: 0o700 });
      writeFileSync(pidFile, `${process.pid}\n`, { mode: 0o600 });
      return () => {
        try {
          rmSync(lockDir, { recursive: true, force: true });
        } catch {
          // Ignore unlock errors
        }
      };
    } catch (err) {
      if (err && err.code !== 'EEXIST') throw err;
      try {
        let holderDead = false;
        if (existsSync(pidFile)) {
          const holderPid = Number(readFileSync(pidFile, 'utf8').trim());
          if (holderPid > 0 && !isPidAlive(holderPid)) holderDead = true;
        }
        const st = statSync(lockDir);
        const expired = Date.now() - st.mtimeMs > staleMs;
        if (holderDead || expired) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // Retry lock acquisition
      }
      await sleep(150);
    }
  }
  throw new Error('Timed out waiting for PromptDj audio helper build lock.');
}

async function defaultHasSwiftc() {
  try {
    await execFileAsync('/usr/bin/xcrun', ['--find', 'swiftc']);
    return true;
  } catch {
    return false;
  }
}

async function defaultCompileIntoBundle({ pluginRoot, stagingAppDir, signIdentity = '-' }) {
  const swiftSrc = join(pluginRoot, 'native', 'promptdj-audio.swift');
  const plistTpl = join(pluginRoot, 'native', 'Info.plist.template');
  const hostArch = arch() === 'x64' ? 'x86_64' : 'arm64';
  const target = `${hostArch}-apple-macos13.0`;
  const macOsDir = join(stagingAppDir, 'Contents', 'MacOS');
  mkdirSync(macOsDir, { recursive: true });
  const outBin = join(macOsDir, 'PromptDjAudio');

  await execFileAsync('/usr/bin/xcrun', [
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
    swiftSrc,
    '-o',
    outBin,
  ]);
  chmodSync(outBin, 0o755);
  writeFileSync(join(stagingAppDir, 'Contents', 'Info.plist'), readFileSync(plistTpl, 'utf8'), 'utf8');
  await defaultCodesign(stagingAppDir, signIdentity);
}

async function defaultCodesign(appDir, signIdentity = '-') {
  await execFileAsync('/usr/bin/codesign', ['--force', '--deep', '--sign', signIdentity, appDir]);
}

async function defaultClearQuarantine(appDir) {
  try {
    await execFileAsync('/usr/bin/xattr', ['-cr', appDir]);
  } catch {
    // Best-effort quarantine clear
  }
}

export function getReleaseAssetUrls(version) {
  const archiveName = 'PromptDjAudio-macos-universal.tar.gz';
  const shaName = `${archiveName}.sha256`;
  const list = [];
  if (version) {
    const base = `https://github.com/endorsiVal/PromptDj/releases/download/v${String(version).replace(/^v/, '')}`;
    list.push({ archiveUrl: `${base}/${archiveName}`, shaUrl: `${base}/${shaName}` });
  }
  const latestBase = 'https://github.com/endorsiVal/PromptDj/releases/latest/download';
  list.push({ archiveUrl: `${latestBase}/${archiveName}`, shaUrl: `${latestBase}/${shaName}` });
  return list;
}

async function defaultDownloadIntoBundle({ version, tmpDir, stagingAppDir, signIdentity = '-', stateDir }) {
  const candidates = getReleaseAssetUrls(version);
  const archivePath = join(tmpDir, 'PromptDjAudio-macos-universal.tar.gz');
  const shaPath = join(tmpDir, 'PromptDjAudio-macos-universal.tar.gz.sha256');
  let lastErr = null;

  for (const { archiveUrl, shaUrl } of candidates) {
    try {
      await execFileAsync('/usr/bin/curl', ['-fsSL', '-L', '--max-time', '45', archiveUrl, '-o', archivePath]);
      await execFileAsync('/usr/bin/curl', ['-fsSL', '-L', '--max-time', '15', shaUrl, '-o', shaPath]);

      const expected = readFileSync(shaPath, 'utf8');
      const check = verifySha256File(archivePath, expected);
      if (!check.ok) {
        throw new Error(check.error);
      }

      const listed = await execFileAsync('/usr/bin/tar', ['-tzf', archivePath]);
      const entries = listed.stdout.split(/\r?\n/).filter(Boolean);
      const validEntries = validateTarEntryList(entries);
      if (!validEntries.ok) {
        throw new Error(validEntries.error);
      }

      const extractDir = join(tmpDir, 'extract');
      rmSync(extractDir, { recursive: true, force: true });
      mkdirSync(extractDir, { recursive: true });
      await execFileAsync('/usr/bin/tar', ['-xzf', archivePath, '-C', extractDir]);

      const extractedApp = join(extractDir, 'PromptDjAudio.app');
      if (!existsSync(join(extractedApp, 'Contents', 'MacOS', 'PromptDjAudio'))) {
        throw new Error('Extracted archive is missing PromptDjAudio executable');
      }
      rmSync(stagingAppDir, { recursive: true, force: true });
      cpSync(extractedApp, stagingAppDir, { recursive: true });
      chmodSync(join(stagingAppDir, 'Contents', 'MacOS', 'PromptDjAudio'), 0o755);
      await defaultClearQuarantine(stagingAppDir);
      await defaultCodesign(stagingAppDir, signIdentity);
      return;
    } catch (err) {
      lastErr = err;
      appendBridgeLog(stateDir, `Release download attempt failed (${archiveUrl}): ${err.message}`);
    }
  }
  throw lastErr || new Error('Failed to download prebuilt PromptDjAudio.app');
}

function atomicallyReplaceApp(stagingAppDir, targetAppDir) {
  const backupDir = `${targetAppDir}.bak.${process.pid}`;
  rmSync(backupDir, { recursive: true, force: true });
  let hadPrevious = false;
  if (existsSync(targetAppDir)) {
    renameSync(targetAppDir, backupDir);
    hadPrevious = true;
  }
  try {
    renameSync(stagingAppDir, targetAppDir);
    if (hadPrevious) rmSync(backupDir, { recursive: true, force: true });
  } catch (err) {
    if (hadPrevious && !existsSync(targetAppDir) && existsSync(backupDir)) {
      renameSync(backupDir, targetAppDir);
    }
    throw err;
  }
}

export function isHelperFresh({ pluginRoot, stateDir }) {
  const targetExec = join(stateDir, 'PromptDjAudio.app', 'Contents', 'MacOS', 'PromptDjAudio');
  if (!existsSync(targetExec)) return false;
  const sourceHash = computeNativeSourceHash(pluginRoot);
  if (!sourceHash) return true;
  const meta = readHelperMeta(stateDir);
  return Boolean(meta && meta.sourceHash === sourceHash);
}

export async function ensureMacAudioHelper({
  pluginRoot,
  stateDir,
  onProgress = () => {},
  allowDownload = true,
  force = false,
  signIdentity = '-',
  deps = {},
} = {}) {
  const platform = deps.platform || process.platform;
  if (platform !== 'darwin') {
    return { ok: false, skipped: true, reason: 'non-darwin', helper: null };
  }

  ensureStateDir(stateDir);
  const sourceHash = computeNativeSourceHash(pluginRoot);
  const version = deps.version || readPluginVersion(pluginRoot);
  const targetAppDir = join(stateDir, 'PromptDjAudio.app');
  const targetExec = join(targetAppDir, 'Contents', 'MacOS', 'PromptDjAudio');

  // Fast path without taking lock when bundle is already fresh.
  if (!force && existsSync(targetExec)) {
    const meta = readHelperMeta(stateDir);
    if (!sourceHash || (meta && meta.sourceHash === sourceHash)) {
      return {
        ok: true,
        method: 'cached',
        sourceHash,
        helper: resolveAudioHelper(pluginRoot, stateDir),
      };
    }
  }

  const releaseLock = await acquireBuildLock(stateDir);
  const tmpDir = join(stateDir, `.tmp-audio-build-${process.pid}`);
  try {
    // Double-check after acquiring lock in case another process finished building.
    if (!force && existsSync(targetExec)) {
      const meta = readHelperMeta(stateDir);
      if (!sourceHash || (meta && meta.sourceHash === sourceHash)) {
        return {
          ok: true,
          method: 'cached',
          sourceHash,
          helper: resolveAudioHelper(pluginRoot, stateDir),
        };
      }
    }

    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const stagingAppDir = join(tmpDir, 'PromptDjAudio.app');

    // 1. Copy prebuilt bundle from pluginRoot/bin if available and current.
    const bundledApp = join(pluginRoot, 'bin', 'PromptDjAudio.app');
    const bundledExec = join(bundledApp, 'Contents', 'MacOS', 'PromptDjAudio');
    if (!force && existsSync(bundledExec)) {
      onProgress('Copying bundled macOS audio helper...');
      if (deps.copy) {
        await deps.copy({ bundledApp, stagingAppDir, signIdentity });
      } else {
        cpSync(bundledApp, stagingAppDir, { recursive: true });
        chmodSync(join(stagingAppDir, 'Contents', 'MacOS', 'PromptDjAudio'), 0o755);
        await defaultCodesign(stagingAppDir, signIdentity);
      }
      atomicallyReplaceApp(stagingAppDir, targetAppDir);
      writeHelperMeta(stateDir, {
        sourceHash: sourceHash || 'bundled',
        version,
        method: 'bundled_copy',
        builtAt: new Date().toISOString(),
      });
      return {
        ok: true,
        method: 'bundled_copy',
        sourceHash,
        helper: resolveAudioHelper(pluginRoot, stateDir),
      };
    }

    // 2. Compile natively with Xcode Command Line Tools (zero download, zero quarantine).
    const hasSwiftc = deps.hasSwiftc ? await deps.hasSwiftc() : await defaultHasSwiftc();
    if (hasSwiftc && existsSync(join(pluginRoot, 'native', 'promptdj-audio.swift'))) {
      onProgress('Compiling native macOS audio helper...');
      appendBridgeLog(stateDir, 'Compiling PromptDjAudio.app into PLUGIN_DATA via xcrun swiftc');
      if (deps.compile) {
        await deps.compile({ pluginRoot, stagingAppDir, signIdentity });
      } else {
        await defaultCompileIntoBundle({ pluginRoot, stagingAppDir, signIdentity });
      }
      atomicallyReplaceApp(stagingAppDir, targetAppDir);
      writeHelperMeta(stateDir, {
        sourceHash,
        version,
        method: 'compiled',
        builtAt: new Date().toISOString(),
      });
      return {
        ok: true,
        method: 'compiled',
        sourceHash,
        helper: resolveAudioHelper(pluginRoot, stateDir),
      };
    }

    // 3. Fallback: download SHA-256-verified universal release binary.
    if (allowDownload) {
      onProgress('Downloading prebuilt macOS audio helper...');
      appendBridgeLog(stateDir, 'swiftc not found; downloading SHA-256-verified PromptDjAudio release');
      if (deps.download) {
        await deps.download({ version, tmpDir, stagingAppDir, signIdentity, stateDir });
      } else {
        await defaultDownloadIntoBundle({ version, tmpDir, stagingAppDir, signIdentity, stateDir });
      }
      atomicallyReplaceApp(stagingAppDir, targetAppDir);
      writeHelperMeta(stateDir, {
        sourceHash,
        version,
        method: 'downloaded',
        builtAt: new Date().toISOString(),
      });
      return {
        ok: true,
        method: 'downloaded',
        sourceHash,
        helper: resolveAudioHelper(pluginRoot, stateDir),
      };
    }

    return {
      ok: false,
      skipped: false,
      reason: 'swiftc_unavailable',
      error: 'Xcode Command Line Tools (swiftc) not installed and downloads disabled.',
      helper: null,
    };
  } catch (err) {
    appendBridgeLog(stateDir, `Audio helper provisioning failed: ${err.message}`);
    return {
      ok: false,
      skipped: false,
      reason: 'provision_failed',
      error: err.message,
      helper: resolveAudioHelper(pluginRoot, stateDir),
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
    releaseLock();
  }
}

export { copyFileSync };
