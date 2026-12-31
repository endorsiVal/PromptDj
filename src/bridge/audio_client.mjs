/**
 * Audio stream controller for PromptDj.
 *
 * On macOS:
 *   Automatically provisions `${PLUGIN_DATA}/PromptDjAudio.app` if missing or
 *   outdated (zero manual CLI steps), creates a private (0600) Unix domain socket,
 *   and launches PromptDjAudio.app via LaunchServices (`open -g -n -a ...`) so macOS
 *   TCC attributes System Audio Recording cleanly to PromptDj Audio.
 *
 * On Linux/Windows, when the helper is unavailable, or in Demo mode:
 *   Emits smooth synthetic 60 FPS groove frames via `generateDemoFrame`.
 *
 * Strictly zero stdout writes so MCP stdio framing stays pure.
 */
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDemoFrame, parseAudioMessage } from '../core/audio_math.mjs';
import { ensureMacAudioHelper, isHelperFresh } from './audio_provisioner.mjs';
import { appendBridgeLog, getStateDir, resolveAudioHelper } from './runtime.mjs';

export function buildHelperSocketPath(pid = process.pid) {
  // Keep path short for macOS 104-byte sun_path limit.
  const base = tmpdir();
  const shortDir = base.length > 60 ? '/tmp' : base;
  return join(shortDir, `pdj-${pid}-${Date.now().toString(36)}.sock`);
}

export class AudioStreamClient extends EventEmitter {
  constructor({
    pluginRoot,
    stateDir = getStateDir(),
    source = 'auto',
    fps = 60,
    autoProvision = true,
  } = {}) {
    super();
    this.pluginRoot = pluginRoot;
    this.stateDir = stateDir;
    this.source = source;
    this.fps = fps;
    this.autoProvision = autoProvision;
    this.server = null;
    this.clientSocket = null;
    this.socketPath = null;
    this.child = null;
    this.demoTimer = null;
    this.demoStart = 0;
    this.lineBuf = '';
    this.stopped = true;
    this.restartTimer = null;
    this.restartAttempts = 0;
    this.provisionPromise = null;
    this.latestFrame = null;
    this.latestFrameAt = 0;
    this.status = {
      state: 'idle',
      backend: 'none',
      sampleRate: 0,
      hint: '',
      error: '',
    };
  }

  start() {
    this.stopped = false;
    this._stopActive();

    if (this.source === 'off') {
      this._setStatus({ state: 'paused', backend: 'none', hint: '', error: '' });
      return;
    }

    if (this.source === 'demo') {
      this._startDemo('demo');
      return;
    }

    const helper = resolveAudioHelper(this.pluginRoot, this.stateDir);
    const needsProvision =
      process.platform === 'darwin' &&
      this.autoProvision &&
      (!helper || (helper.location === 'plugin_data' && !isHelperFresh({ pluginRoot: this.pluginRoot, stateDir: this.stateDir })));

    if (needsProvision) {
      this._provisionAndStart();
      return;
    }

    if (!helper) {
      if (this.source === 'system') {
        this._setStatus({
          state: 'missing_helper',
          backend: 'none',
          hint: 'Use PromptDj Studio → Setup macOS Audio (or run `node scripts/build-audio.mjs`) to install PromptDjAudio.app.',
          error: 'Native macOS audio helper is not installed yet.',
        });
      } else {
        this._startDemo(
          'demo_fallback',
          process.platform === 'darwin'
            ? 'Native audio helper not installed — running Demo groove. Open PromptDj Studio to set up live Mac audio.'
            : 'Live system audio capture targets macOS — running Demo groove.',
        );
      }
      return;
    }

    if (process.platform !== 'darwin' && helper.kind === 'app') {
      this._startDemo('demo_fallback', 'Live system audio capture targets macOS — running Demo groove.');
      return;
    }

    this._startNativeHelper(helper);
  }

  async provisionNow({ force = false } = {}) {
    if (process.platform !== 'darwin') {
      return { ok: false, skipped: true, reason: 'non-darwin', helper: null };
    }
    this._setStatus({
      state: 'provisioning_audio',
      backend: 'none',
      hint: 'Setting up native macOS system audio engine (one-time)...',
      error: '',
    });
    const res = await ensureMacAudioHelper({
      pluginRoot: this.pluginRoot,
      stateDir: this.stateDir,
      force,
      onProgress: (msg) => {
        if (!this.stopped) {
          this._setStatus({ state: 'provisioning_audio', backend: 'none', hint: msg, error: '' });
        }
      },
    });
    if (!this.stopped && res.ok && this.source !== 'off' && this.source !== 'demo') {
      this._startNativeHelper(res.helper);
    } else if (!this.stopped && !res.ok) {
      if (this.source === 'auto') {
        this._startDemo('demo_fallback', `${res.error || 'Could not install macOS helper'} — running Demo groove.`);
      } else {
        this._setStatus({
          state: 'missing_helper',
          backend: 'none',
          hint: 'Install Xcode Command Line Tools (`xcode-select --install`) or check internet access, then retry.',
          error: res.error || 'Provisioning failed',
        });
      }
    }
    return res;
  }

  _provisionAndStart() {
    if (this.provisionPromise) return;
    this._setStatus({
      state: 'provisioning_audio',
      backend: 'none',
      hint: 'Setting up native macOS system audio engine (one-time)...',
      error: '',
    });

    this.provisionPromise = ensureMacAudioHelper({
      pluginRoot: this.pluginRoot,
      stateDir: this.stateDir,
      onProgress: (msg) => {
        if (!this.stopped) {
          this._setStatus({ state: 'provisioning_audio', backend: 'none', hint: msg, error: '' });
        }
      },
    })
      .then((res) => {
        this.provisionPromise = null;
        if (this.stopped || this.source === 'off' || this.source === 'demo') return;
        if (res.ok && res.helper) {
          appendBridgeLog(this.stateDir, `Audio helper ready via ${res.method}`);
          this._startNativeHelper(res.helper);
          return;
        }
        if (this.source === 'auto') {
          this._startDemo('demo_fallback', `${res.error || 'macOS helper unavailable'} — running Demo groove.`);
        } else {
          this._setStatus({
            state: 'missing_helper',
            backend: 'none',
            hint: 'Install Xcode Command Line Tools (`xcode-select --install`) or click Setup Mac Audio in PromptDj Studio.',
            error: res.error || 'Native audio helper could not be provisioned.',
          });
        }
      })
      .catch((err) => {
        this.provisionPromise = null;
        if (this.stopped) return;
        appendBridgeLog(this.stateDir, `Unexpected provision error: ${err.message}`);
        if (this.source === 'auto') {
          this._startDemo('demo_fallback', `${err.message} — running Demo groove.`);
        } else {
          this._setStatus({ state: 'missing_helper', backend: 'none', error: err.message });
        }
      });
  }

  setSource(nextSource) {
    if (nextSource === this.source && !this.stopped) return;
    this.source = nextSource;
    this.restartAttempts = 0;
    if (!this.stopped) this.start();
  }

  stop() {
    this.stopped = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this._stopActive();
    this._setStatus({ state: 'stopped', backend: 'none', hint: '', error: '' });
  }

  _setStatus(patch) {
    this.status = {
      state: patch.state ?? this.status.state,
      backend: patch.backend ?? this.status.backend,
      sampleRate: patch.sampleRate ?? this.status.sampleRate,
      hint: patch.hint ?? '',
      error: patch.error ?? '',
    };
    this.emit('status', this.status);
  }

  _recordFrame(frame) {
    this.latestFrame = frame;
    this.latestFrameAt = Date.now();
    this.emit('frame', frame);
  }

  _startDemo(backend = 'demo', hint = '') {
    this._stopActive();
    this.demoStart = Date.now();
    this._setStatus({ state: 'demo', backend, sampleRate: 48000, hint, error: '' });
    const intervalMs = Math.max(16, Math.round(1000 / Math.min(60, this.fps)));
    this.demoTimer = setInterval(() => {
      if (this.stopped) return;
      const elapsed = (Date.now() - this.demoStart) / 1000;
      this._recordFrame(generateDemoFrame(elapsed));
    }, intervalMs);
    this.demoTimer.unref?.();
  }

  _startNativeHelper(helper) {
    this._setStatus({ state: 'starting', backend: helper.kind, hint: '', error: '' });
    const sockPath = buildHelperSocketPath();
    this.socketPath = sockPath;

    try {
      rmSync(sockPath, { force: true });
    } catch {
      // Ignore missing file
    }

    const server = net.createServer((sock) => {
      if (this.clientSocket) {
        sock.destroy();
        return;
      }
      this.clientSocket = sock;
      this.restartAttempts = 0;
      sock.setEncoding('utf8');
      sock.on('data', (chunk) => this._onSocketData(chunk));
      sock.on('close', () => {
        if (this.clientSocket === sock) this.clientSocket = null;
        if (!this.stopped) this._scheduleRestart('Audio helper disconnected');
      });
      sock.on('error', () => {
        // Handled by close
      });
    });

    this.server = server;
    server.on('error', (err) => {
      if (this.stopped) return;
      this._setStatus({ state: 'error', backend: 'none', error: err.message });
      this._scheduleRestart(err.message);
    });

    server.listen(sockPath, () => {
      try {
        // Restrict socket to current user (0600) before launching helper.
        chmodSync(sockPath, 0o600);
      } catch {
        // Best-effort chmod
      }

      const helperArgs = [
        '--socket',
        sockPath,
        '--source',
        this.source === 'system' ? 'auto' : this.source,
        '--parent-pid',
        String(process.pid),
        '--fps',
        String(this.fps),
      ];

      if (helper.kind === 'app' && process.platform === 'darwin') {
        // LaunchServices launch ensures macOS TCC grants Screen & System Audio
        // Recording to PromptDjAudio.app instead of the parent terminal/host.
        execFile('/usr/bin/open', ['-g', '-n', '-a', helper.appBundle, '--args', ...helperArgs], (err) => {
          if (err && !this.stopped) {
            this._setStatus({ state: 'error', backend: 'coreaudio', error: err.message });
            this._scheduleRestart(err.message);
          }
        });
      } else {
        const child = spawn(helper.executable, helperArgs, {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        this.child = child;
        child.on('error', (err) => {
          if (!this.stopped) this._scheduleRestart(err.message);
        });
        child.on('exit', () => {
          if (this.child === child) this.child = null;
          if (!this.stopped) this._scheduleRestart('Audio helper exited');
        });
      }
    });
  }

  _onSocketData(chunk) {
    this.lineBuf += chunk;
    if (this.lineBuf.length > 256 * 1024) {
      this.lineBuf = '';
      return;
    }
    let idx;
    while ((idx = this.lineBuf.indexOf('\n')) !== -1) {
      const line = this.lineBuf.slice(0, idx);
      this.lineBuf = this.lineBuf.slice(idx + 1);
      const parsed = parseAudioMessage(line);
      if (!parsed) continue;
      if (parsed.type === 'status') {
        this._setStatus(parsed);
      } else if (parsed.type === 'frame') {
        this._recordFrame(parsed);
      }
    }
  }

  _scheduleRestart(reason) {
    this._stopActive();
    if (this.stopped) return;
    this.restartAttempts += 1;
    if (this.restartAttempts > 5) {
      if (this.source === 'auto') {
        this._startDemo('demo_fallback', `${reason} — switched to Demo groove.`);
      } else {
        this._setStatus({
          state: 'error',
          backend: 'none',
          hint: 'Check System Settings → Privacy & Security → Screen & System Audio Recording, then retry.',
          error: reason,
        });
      }
      return;
    }
    const delayMs = Math.min(8000, 500 * 2 ** (this.restartAttempts - 1));
    this.restartTimer = setTimeout(() => {
      if (!this.stopped) this.start();
    }, delayMs);
    this.restartTimer.unref?.();
  }

  _stopActive() {
    if (this.demoTimer) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    if (this.clientSocket) {
      try {
        this.clientSocket.destroy();
      } catch {
        // Ignore
      }
      this.clientSocket = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // Ignore
      }
      this.server = null;
    }
    if (this.child) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      this.child = null;
    }
    if (this.socketPath) {
      try {
        rmSync(this.socketPath, { force: true });
      } catch {
        // Ignore
      }
      this.socketPath = null;
    }
    this.lineBuf = '';
  }
}
