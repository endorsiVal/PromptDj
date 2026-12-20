#!/usr/bin/env node
/**
 * Antigravity headless sidecar entrypoint (`has_web_ui: false`).
 * Managed by Antigravity's language_server: starts with Antigravity and
 * exits cleanly when Antigravity quits or the plugin is disabled/removed.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBridge } from '../../src/bridge/bridge_daemon.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..', '..');

startBridge({ managedBySidecar: true, pluginRoot: PLUGIN_ROOT });
