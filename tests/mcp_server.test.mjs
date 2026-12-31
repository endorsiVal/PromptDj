import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPromptDjController } from '../src/bridge/ipc_controller.mjs';
import {
  MCP_APP_MIME,
  STUDIO_RESOURCE_URI,
  createMcpProtocolHandler,
  createMessageFramer,
  encodeMessage,
} from '../src/mcp/server.mjs';
import { buildStudioHtml } from '../src/mcp/studio_html.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('framing helpers support both NDJSON and Content-Length modes', () => {
  const seen = [];
  const push = createMessageFramer((msg, mode) => seen.push({ msg, mode }));

  push(encodeMessage({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'ndjson'));
  const lsp = encodeMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'lsp');
  // Split chunk mid-header and mid-body
  push(lsp.slice(0, 12));
  push(lsp.slice(12));

  assert.equal(seen.length, 2);
  assert.equal(seen[0].mode, 'ndjson');
  assert.equal(seen[0].msg.id, 1);
  assert.equal(seen[1].mode, 'lsp');
  assert.equal(seen[1].msg.id, 2);
});

test('Studio MCP App HTML is self-contained with zero external network URLs', () => {
  const html = buildStudioHtml({ version: '2.0.0' });
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /ui\/initialize/);
  assert.match(html, /ui\/notifications\/initialized/);
  assert.match(html, /ui\/notifications\/host-context-changed/);
  assert.match(html, /poll_frame/);
  assert.equal(/https?:\/\//i.test(html), false, 'Studio HTML must have zero external URLs for strict CSP');
  assert.ok(Buffer.byteLength(html, 'utf8') < 100 * 1024, 'Studio HTML should stay well under 100 KB');
});

test('MCP protocol handler exposes MCP App entrypoints, resources, and tools', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'pdj-mcp-'));
  const controller = createPromptDjController({
    pluginRoot: ROOT,
    stateDir,
    enableCdp: false,
    autoProvision: false,
  });

  try {
    const proto = createMcpProtocolHandler({ controller, version: '2.0.0' });

    const init = await proto.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25' },
    });
    assert.equal(init.result.protocolVersion, '2025-11-25');
    assert.equal(init.result.serverInfo.name, 'prompt-dj');

    const toolsRes = await proto.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = toolsRes.result.tools;
    const openStudio = tools.find((t) => t.name === 'open_studio');
    const pollFrame = tools.find((t) => t.name === 'poll_frame');
    assert.ok(openStudio);
    assert.equal(openStudio._meta.ui.resourceUri, STUDIO_RESOURCE_URI);
    const eps = openStudio._meta['com.google.antigravity/ui'].entrypoints;
    assert.ok(eps.some((e) => e.type === 'aux_pane' && e.tabKey === 'resourceUri'));
    assert.ok(eps.some((e) => e.type === 'global'));
    assert.deepEqual(pollFrame._meta.ui.visibility, ['app']);

    const resList = await proto.handleMessage({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
    assert.equal(resList.result.resources[0].uri, STUDIO_RESOURCE_URI);
    assert.equal(resList.result.resources[0].mimeType, MCP_APP_MIME);

    const resRead = await proto.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'resources/read',
      params: { uri: STUDIO_RESOURCE_URI },
    });
    assert.equal(resRead.result.contents[0].mimeType, MCP_APP_MIME);
    assert.match(resRead.result.contents[0].text, /PromptDj Studio/);

    // Configure writes strictly to PLUGIN_DATA (stateDir)
    const cfgRes = await proto.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'configure', arguments: { preset: 'aurora', palette: 'prism', source: 'demo' } },
    });
    assert.equal(cfgRes.result.structuredContent.config.preset, 'aurora');
    assert.equal(cfgRes.result.structuredContent.config.palette, 'prism');
    assert.equal(existsSync(join(stateDir, 'config.json')), true);
    assert.equal(existsSync(join(ROOT, 'config.json')), false, 'must never write config into PLUGIN_ROOT');

    const saved = JSON.parse(readFileSync(join(stateDir, 'config.json'), 'utf8'));
    assert.equal(saved.preset, 'aurora');

    // Open studio returns structured state + text summary
    const studioRes = await proto.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'open_studio', arguments: { preset: 'pulse' } },
    });
    assert.equal(studioRes.result.structuredContent.config.preset, 'pulse');
    assert.match(studioRes.result.content[0].text, /Opened PromptDj Studio/);

    // Poll frame returns live demo frame after short tick
    await new Promise((r) => setTimeout(r, 60));
    const frameRes = await proto.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'poll_frame', arguments: {} },
    });
    assert.ok(Array.isArray(frameRes.result.structuredContent.packed));
    assert.equal(frameRes.result.structuredContent.packed.length, 55);
  } finally {
    controller.shutdown();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('single-instance leader/follower IPC forwards RPC and promotes cleanly when leader shuts down', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'pdj-ipc-'));
  const leader = createPromptDjController({
    pluginRoot: ROOT,
    stateDir,
    enableCdp: false,
    autoProvision: false,
  });
  const follower = createPromptDjController({
    pluginRoot: ROOT,
    stateDir,
    enableCdp: false,
    autoProvision: false,
  });

  try {
    assert.equal(leader.ensureStarted(), 'leader');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(follower.ensureStarted(), 'follower');

    const updated = await follower.setConfig({ preset: 'flurry', source: 'demo' });
    assert.equal(updated.config.preset, 'flurry');

    const leaderState = await leader.getState();
    assert.equal(leaderState.config.preset, 'flurry');

    await new Promise((r) => setTimeout(r, 50));
    const frameViaFollower = await follower.getLatestFrame();
    assert.equal(frameViaFollower.ok, true);
    assert.equal(frameViaFollower.config.preset, 'flurry');

    // Shutdown leader and verify follower promotes cleanly
    leader.shutdown();
    await new Promise((r) => setTimeout(r, 60));
    const afterPromote = await follower.setConfig({ palette: 'ember' });
    assert.equal(afterPromote.config.palette, 'ember');
    assert.equal(follower.getRole(), 'leader');
  } finally {
    follower.shutdown();
    leader.shutdown();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('scripts/mcp-server.mjs speaks pure JSON-RPC on stdout with zero stray output', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'pdj-stdio-'));
  try {
    const child = spawn(process.execPath, [join(ROOT, 'scripts', 'mcp-server.mjs'), '--data-dir', stateDir], {
      env: { ...process.env, PLUGIN_DATA: stateDir, PROMPTDJ_FORCE_BRIDGE: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const messages = [];
    let rawOut = '';
    const push = createMessageFramer((msg) => messages.push(msg));
    child.stdout.on('data', (chunk) => {
      rawOut += chunk.toString('utf8');
      push(chunk);
    });

    child.stdin.write(encodeMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }));
    child.stdin.write(encodeMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    child.stdin.write(encodeMessage({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: STUDIO_RESOURCE_URI } }));

    const deadline = Date.now() + 4000;
    while (messages.length < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    child.stdin.end();
    await new Promise((r) => child.once('exit', r));

    assert.equal(messages.length, 3, `expected 3 JSON-RPC replies, got ${messages.length}`);
    // Confirm every single non-empty stdout line is strict JSON
    for (const line of rawOut.trim().split('\n')) {
      const parsed = JSON.parse(line);
      assert.equal(parsed.jsonrpc, '2.0');
    }
    assert.equal(messages[0].result.serverInfo.name, 'prompt-dj');
    assert.equal(messages[1].result.tools.length, 5);
    assert.equal(messages[2].result.contents[0].mimeType, MCP_APP_MIME);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
