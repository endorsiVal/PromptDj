<div align="center">

<img src="assets/logo.svg" width="96" height="96" alt="PromptDj logo" />

<h1>PromptDj</h1>

<p><b>Turn the Antigravity prompt snow bar into a fluid, real-time macOS system audio visualizer.</b><br/>
Built-in Studio MCP App · Zero-config Core Audio Process Taps · Zero virtual drivers · Zero npm dependencies · Zero <code>.asar</code> patches.</p>

[![CI](https://github.com/endorsiVal/PromptDj/actions/workflows/ci.yml/badge.svg)](https://github.com/endorsiVal/PromptDj/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb.svg)](LICENSE)
[![macOS 14.2+](https://img.shields.io/badge/macOS-14.2%2B%20Core%20Audio%20Tap-0ea5e9.svg)](#requirements)
[![Dependencies: 0](https://img.shields.io/badge/dependencies-0-16a34a.svg)](package.json)

<p>
  <a href="antigravity://customizations/marketplaces/antigravity-plugins-partners/plugins/prompt-dj"><b>Open in Antigravity</b></a> ·
  <a href="antigravity://plugin/prompt-dj?marketplace=antigravity-plugins-partners">Short Link</a> ·
  <a href="https://antigravity.google/download">Download Antigravity</a>
</p>

</div>

---

**PromptDj v2.0.0** brings Antigravity's seasonal snow bar above the prompt composer (`[data-testid="holiday-snow-overlay"]`) to life — and ships a built-in **PromptDj Studio** MCP App (`ui://prompt-dj/studio.html`) so it works **immediately on install** in Antigravity's Side Panel and Plugins sidebar, with zero manual CLI commands.

When music plays on your Mac, the snowdrift ripples, pulses, sparkles, and bursts in sync with your system audio output at 60–120 FPS — and settles peacefully back into drifting snow when quiet. If you turn off **Seasonal touches** (or after January 1, 2027), PromptDj automatically mounts a matching year-round frost rim.

## Install

### Antigravity Marketplace *(recommended once listed)*

Open **Plugins → Marketplace**, search for **PromptDj**, and click **Install** — or use the CLI:

```bash
agy plugin install prompt-dj@antigravity-plugins-partners
```

### Direct Install from GitHub *(works right now)*

```bash
agy plugin install https://github.com/endorsiVal/PromptDj
```

PromptDj installs **enabled immediately** (no API keys, no credential prompts, zero `npm install`).

## What Happens Automatically on First Launch

1. **Runs via Antigravity's built-in Node.js runtime** (`mcp_config.json`, `"command": "node"`) — single-instance leader/follower lock ensures multiple chats never spawn duplicate audio helpers.
2. **Auto-provisions native macOS audio into `${PLUGIN_DATA}`** — never writes to the read-only `${PLUGIN_ROOT}` plugin folder:
   - Compiles `PromptDjAudio.app` natively with `xcrun swiftc` (zero download, zero quarantine), **or**
   - Automatically downloads the SHA-256-verified universal (`arm64` + `x86_64`) archive from [GitHub Releases](https://github.com/endorsiVal/PromptDj/releases) if Xcode Command Line Tools aren't installed.
   - Caches by native Swift source hash so JS/UI plugin updates **preserve your macOS audio permission**.
3. **Prompts once for macOS System Audio Recording** — toggle **PromptDj Audio** on under **System Settings → Privacy & Security → Screen & System Audio Recording**; PromptDj retries every 5 seconds and connects automatically with zero restart required.
4. **Opens PromptDj Studio right away** — available from **Plugins → PromptDj Studio** (full-width or side panel), complete with live 60 FPS snow-bar preview, frequency meters, presets, palettes, and a 1-click **Activate on Prompt Snow Bar** button.

## Presets &amp; Palettes

| Preset | Look |
| :--- | :--- |
| **Drift** *(default)* | Living 3-layer snowdrift crest with specular rim glow &amp; beat-launched frost mist sparks |
| **Flurry** | Tapered frosted-glass spectrum columns crowned with gravity-damped floating snow caps |
| **Aurora** | Translucent northern-lights curtains undulating smoothly above a luminous snow rim |
| **Pulse** | Symmetric DJ waveform blooming from center with sub-bass frost shimmer |

Palettes: **Frost** · **Aurora** · **Prism** · **Ember** · **Theme** (matches Antigravity light/dark luminance and accent).

## Included MCP Tools &amp; UI

| Tool | Purpose |
| :--- | :--- |
| `open_studio` | Opens the interactive **PromptDj Studio** MCP App (`aux_pane` &amp; `global` entrypoints) |
| `get_status` | Reports audio backend, sample rate, macOS helper readiness, CDP snow-bar connection, and config |
| `configure` | Live-updates `preset`, `palette`, `source`, `sensitivity`, `snowParticles`, `keepBarWhenSnowOff`, `enabled` |
| `setup_macos` | Auto-provisions/repairs macOS audio helper, opens System Settings audio privacy, restarts audio, or enables/removes the zero-patch snow-bar launcher |
| `poll_frame` | App-only streaming helper (`visibility: ["app"]`) feeding 48-band FFT frames to Studio with zero network ports |

Invoke `/prompt-dj` anytime in chat to check status, switch presets, or troubleshoot permissions.

## Activating on the Prompt Box Snow Bar *(Zero Patching)*

PromptDj Studio works out-of-the-box with zero extra flags. To also animate the **snow bar directly above your Antigravity prompt composer**, click **Activate on Prompt Snow Bar** in PromptDj Studio (or run `node scripts/enable_cdp.mjs`):

- Creates `~/Applications/Antigravity (PromptDj).app` launching Antigravity with loopback-only `--remote-debugging-port=0` (zero background processes, zero `.app`/`.asar` patching).
- Optional `--watcher` installs a 0%-CPU macOS LaunchAgent so clicking the regular Dock icon works too.
- Automatically detects existing launchers (e.g., Chuanban or `agy-open-with`) and skips duplicate setup.

## Requirements

- **Google Antigravity App** (supports MCP Apps &amp; plugins).
- **macOS 14.2+** for driverless **Core Audio Process Taps** (automatic **ScreenCaptureKit** fallback on macOS 13.0–14.1; automatic sample-rate listener for AirPods/Bluetooth switches).
- **Linux / Windows**: runs cleanly in **Demo** groove mode right out of the box.

## Architecture

```text
Mac System Audio Output
  └─▶ ${PLUGIN_DATA}/PromptDjAudio.app (Swift, LSUIElement=true, Core Audio Tap / ScreenCaptureKit)
        • Real-time trylock ring buffer (zero allocs on IO thread) + Bluetooth sample-rate listener
        • Accelerate vDSP 2048-pt Hann FFT → 48 log-spaced bands + beat/energy scalars
        • Private 0600 Unix domain socket IPC (no TCP port)
          └─▶ PromptDj MCP Server (scripts/mcp-server.mjs, Antigravity bundled Node.js, 0 deps)
                • Single-instance PID lock + 0600 Unix IPC forwarding across conversations
                • Streams live frames to PromptDj Studio MCP App (ui://prompt-dj/studio.html)
                • Connects out to loopback DevToolsActivePort when enabled (0 listening ports)
                  └─▶ Canvas2D Overlay on #antigravity.agentSidePanelInputBox
                        • Non-destructively replaces [data-testid="holiday-snow-overlay"]
                        • Restores native snow cleanly on pause/disable/uninstall
```

## Privacy &amp; Security

- **100% in-memory audio analysis**: raw PCM lives only in a tiny ~1.3s ring buffer, is converted to 48 magnitude floats at 60 Hz, and is overwritten immediately. Audio is **never recorded, saved, logged, or uploaded**.
- **Zero open network ports**: connects strictly to loopback `127.0.0.1` (`DevToolsActivePort`) and uses `0600` Unix domain sockets for helper &amp; leader/follower IPC.
- **SHA-256-verified fallback downloads**: when `xcrun swiftc` is absent, downloaded release archives are SHA-256-verified and validated against tar path traversal before unpacking.
- **Strict default-deny CSP**: PromptDj Studio (`ui://prompt-dj/studio.html`) contains zero external CDN scripts, stylesheets, or fonts.

## Development &amp; Release Packaging

```bash
npm run validate                          # Strict Marketplace validation (0 errors, 0 warnings)
npm test                                  # Unit, MCP, IPC, provisioner, and DOM lifecycle tests
npm run package                           # Build dist/PromptDj-plugin-v2.0.0.zip (0755 scripts)
npm run demo                              # Preview / (snow bar) and /studio (MCP App host harness)
node scripts/build-audio.mjs --universal  # Build arm64 + x86_64 universal PromptDjAudio.app
node scripts/enable_cdp.mjs --remove      # Remove optional snow-bar launcher / watcher
node scripts/install.mjs --uninstall      # Cleanly uninstall plugin & helpers
```

> **Marketplace Submission Note**: After pushing a validated release (`npm run validate && npm run package`), submit PromptDj to Google's curated partner catalog (`antigravity-plugins-partners`) via the [Antigravity Marketplace partner intake form](https://forms.gle/2EX5RFYPoJe1UgxR9).

## Troubleshooting

- **Status says `Grant Audio Permission`**: Click **Open Audio Settings** in PromptDj Studio (or popover) → enable **PromptDj Audio** under **System Settings → Privacy & Security → Screen & System Audio Recording**. PromptDj reconnects automatically within seconds.
- **Want to verify the macOS FFT helper directly?**: Run `~/.../PromptDjAudio.app/Contents/MacOS/PromptDjAudio --self-test` — it analyzes a synthetic 440 Hz sine wave through Accelerate `vDSP` and outputs `{"ok":true,...}`.
- **Prompt box snow bar not animating yet**: Click **Activate on Prompt Snow Bar** in PromptDj Studio and open `~/Applications/Antigravity (PromptDj).app`.

## License

MIT — see [LICENSE](LICENSE).
