#!/usr/bin/env node
/**
 * PromptDj Marketplace-native stdio MCP server entrypoint.
 *
 * Launched automatically by Antigravity from `mcp_config.json` using the
 * built-in Node.js runtime (`"command": "node"`). Uses a 250ms deferred start
 * so short-lived `tools/list` probes never steal the leader PID lock or spawn
 * the macOS audio capture helper unnecessarily.
 *
 * Strictly zero stdout writes outside JSON-RPC MCP responses.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPromptDjController } from '../src/bridge/ipc_controller.mjs';
import {
  appendBridgeLog,
  getStateDir,
  isNonDesktopHost,
  readPluginVersion,
} from '../src/bridge/runtime.mjs';
import {
  createMcpProtocolHandler,
  createMessageFramer,
  encodeMessage,
} from '../src/mcp/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');

function parseDataDirArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir' && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith('--data-dir=')) return argv[i].slice('--data-dir='.length);
  }
  return undefined;
}

const dataDirArg = parseDataDirArg(process.argv.slice(2));
const stateDir = getStateDir({ dataDir: dataDirArg });
const version = readPluginVersion(PLUGIN_ROOT);
const nonDesktop = isNonDesktopHost();

const controller = createPromptDjController({
  pluginRoot: PLUGIN_ROOT,
  stateDir,
  enableCdp: !nonDesktop,
  autoProvision: !nonDesktop,
  notifyNoCdp: false,
});

const protocol = createMcpProtocolHandler({ controller, version, pluginRoot: PLUGIN_ROOT, stateDir });

let shuttingDown = false;
let startTimer = null;

function reply(payload, mode) {
  if (!payload || shuttingDown) return;
  try {
    process.stdout.write(encodeMessage(payload, mode));
  } catch {
    // Ignore broken pipe on host exit
  }
}

function scheduleDeferredStart() {
  if (startTimer || shuttingDown || nonDesktop) return;
  startTimer = setTimeout(() => {
    startTimer = null;
    if (shuttingDown) return;
    try {
      controller.ensureStarted();
    } catch (err) {
      appendBridgeLog(stateDir, `Deferred controller start failed: ${err.message}`);
    }
  }, 250);
  startTimer.unref?.();
}

const pushChunk = createMessageFramer((msg, mode) => {
  void protocol.handleMessage(msg).then((res) => {
    if (res) reply(res, mode);
  });
});

process.stdin.on('data', (chunk) => {
  pushChunk(chunk);
  scheduleDeferredStart();
});
process.stdin.resume();

function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (startTimer) {
    clearTimeout(startTimer);
    startTimer = null;
  }
  try {
    controller.shutdown();
  } catch {
    // Best-effort cleanup
  }
  appendBridgeLog(stateDir, `MCP server exiting (${reason})`);
  process.exit(0);
}

process.stdin.on('end', () => shutdown('stdin-end'));
process.stdin.on('close', () => shutdown('stdin-close'));
process.stdin.on('error', () => shutdown('stdin-error'));
process.stdout.on('error', () => shutdown('stdout-error'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
