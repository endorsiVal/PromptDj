<div align="center">

<img src="assets/logo.svg" width="96" height="96" alt="PromptDj logo" />

<h1>PromptDj</h1>

<p><b>Turn the Antigravity prompt snow bar into a fluid, real-time macOS system audio visualizer.</b><br/>
Pure Apple Core Audio Process Taps · Zero virtual audio drivers · Zero npm dependencies · Zero <code>.asar</code> patches.</p>

[![CI](https://github.com/endorsiVal/PromptDj/actions/workflows/ci.yml/badge.svg)](https://github.com/endorsiVal/PromptDj/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb.svg)](LICENSE)
[![macOS 14.2+](https://img.shields.io/badge/macOS-14.2%2B%20Core%20Audio%20Tap-0ea5e9.svg)](#requirements)
[![Dependencies: 0](https://img.shields.io/badge/dependencies-0-16a34a.svg)](package.json)

</div>

---

Antigravity v2.38+ added a seasonal frost &amp; snow bar above the prompt composer (`[data-testid="holiday-snow-overlay"]`). **PromptDj** brings that snow rim to life: when music plays on your Mac, the snowdrift ripples, pulses, sparkles, and bursts in sync with your system audio output at 60–120 FPS — and gently settles back into serene falling snow when quiet.

If you turn off **Seasonal touches** (or after January 1, 2027), PromptDj automatically mounts its own matching frosted rim so your visualizer keeps running year-round.

## Presets &amp; Palettes

Hover over the prompt box to reveal a compact, theme-aware control pill:

| Preset | Look |
| :--- | :--- |
| **Drift** *(default)* | Living 3-layer snowdrift crest with specular rim glow &amp; beat-launched frost mist sparks |
| **Flurry** | Tapered frosted-glass spectrum columns crowned with gravity-damped floating snow caps |
| **Aurora** | Translucent northern-lights curtains undulating smoothly above a luminous snow rim |
| **Pulse** | Symmetric DJ waveform blooming from center with sub-bass frost shimmer |

Palettes: **Frost** · **Aurora** · **Prism** · **Ember** · **Theme** (automatically reads your Antigravity theme accent and light/dark luminance).

## Requirements

- **Google Antigravity App** (desktop v2.38+ recommended) started with `--remote-debugging-port=0` (loopback only — see step 2 below).
- **macOS 14.2+** for native driverless **Core Audio Process Taps** (with automatic **ScreenCaptureKit** fallback on macOS 13.0–14.1).
- On Linux/Windows (or before installing the macOS helper), PromptDj runs cleanly in **Demo** groove mode so you can preview every preset right away.

## Quick Start

### 1. Install the plugin

```bash
git clone https://github.com/endorsiVal/PromptDj.git ~/.gemini/config/plugins/prompt-dj
node ~/.gemini/config/plugins/prompt-dj/scripts/build-audio.mjs
```

`build-audio.mjs` compiles `native/promptdj-audio.swift` into a lightweight headless `PromptDjAudio.app` bundle using `xcrun swiftc` (or downloads the prebuilt universal `arm64` + `x86_64` archive from [GitHub Releases](https://github.com/endorsiVal/PromptDj/releases) if Xcode Command Line Tools are not installed).

### 2. Launch Antigravity with loopback remote debugging (zero patching)

PromptDj never modifies Antigravity's `.app` bundle or `.asar` archive. Run this once:

```bash
# Default (zero background processes): creates ~/Applications/Antigravity (PromptDj).app
node ~/.gemini/config/plugins/prompt-dj/scripts/enable_cdp.mjs

# Optional: 0%-CPU macOS LaunchAgent watcher so clicking the regular Dock icon keeps working
node ~/.gemini/config/plugins/prompt-dj/scripts/enable_cdp.mjs --watcher
```

> Already using another CDP launcher such as Chuanban or `agy-open-with`? `enable_cdp.mjs` detects it and skips duplicate setup automatically.

### 3. Grant System Audio Recording once

The first time `PromptDjAudio.app` starts, macOS prompts for **System Audio Recording** (listed under **System Settings → Privacy & Security → Screen & System Audio Recording**). Enable **PromptDj Audio** once — no BlackHole, no Soundflower, no kernel extensions.

## Architecture

```text
Mac System Audio Output
  └─▶ PromptDjAudio.app (Swift, LSUIElement=true, Core Audio Tap / ScreenCaptureKit)
        • Lock-free / trylock real-time ring buffer (zero allocs on IO thread)
        • Accelerate vDSP 2048-pt Hann FFT → 48 log-spaced bands + beat/energy scalars
        • Streams compact NDJSON over private 0600 Unix domain socket (no TCP port)
          └─▶ Antigravity Headless Sidecar (sidecars/bridge/main.mjs, Node built-ins only)
                • Connects out to loopback DevToolsActivePort (opens zero listening ports)
                • Injects src/renderer/visualizer.{js,css} + binds __promptDjRpc
                • Throttles to 2 Hz in silence, exits cleanly with Antigravity
                  └─▶ Canvas2D Overlay on #antigravity.agentSidePanelInputBox
                        • Replaces [data-testid="holiday-snow-overlay"] canvas non-destructively
                        • Restores native snow immediately on pause/disable/uninstall
```

## Privacy &amp; Security

- **100% in-memory audio analysis**: raw PCM samples live only in a ~1.3s ring buffer, are reduced to 48 magnitude floats at 60 Hz, and are overwritten immediately. Audio is **never recorded, saved to disk, logged, or uploaded**.
- **Zero open network ports**: the sidecar connects strictly to loopback `127.0.0.1` (`DevToolsActivePort`) and communicates with `PromptDjAudio.app` over a user-only `0600` Unix domain socket.
- **Zero external dependencies**: Node.js built-ins + Apple system frameworks only.
- **Clean teardown**: disabling or uninstalling PromptDj removes injected DOM, restores Antigravity's native snow canvas, and terminates the audio helper automatically.

## Commands

```bash
npm run validate                          # Validate plugin.json, sidecar.json, SKILL.md
npm test                                  # Run unit & DOM lifecycle test suite
npm run status                            # Show install, CDP, config, and helper status
npm run demo                              # Preview demo/index.html in a local browser
node scripts/build-audio.mjs --universal  # Build arm64 + x86_64 universal PromptDjAudio.app
node scripts/build-audio.mjs --download   # Download prebuilt universal helper from Releases
node scripts/enable_cdp.mjs --remove      # Remove launcher / optional LaunchAgent watcher
node scripts/install.mjs --uninstall      # Cleanly uninstall plugin & helpers
```

You can also invoke `/prompt-dj` inside Antigravity chat to check status, change presets, or troubleshoot permissions.

## Troubleshooting

- **Hover pill shows `Grant Audio`**: Open **System Settings → Privacy & Security → Screen & System Audio Recording**, enable **PromptDj Audio**, then toggle PromptDj off and on under **Plugins → Installed** (or click **Open System Settings** in the PromptDj popover).
- **Nothing appears over the prompt box**: Make sure Antigravity was launched with `--remote-debugging-port=0` (use `~/Applications/Antigravity (PromptDj).app`). Check `node scripts/install.mjs --status` to verify `cdpEndpoint` is detected.
- **No sound or silent track**: PromptDj glides gently down to its resting snowdrift during silence and drops idle IPC to 2 Hz (~0% CPU). Switching output devices (e.g., speakers to AirPods) automatically rebuilds the Core Audio tap.
- **Want to test without a Mac?**: Run `npm run demo` and open `http://127.0.0.1:4173` — it loads the exact production `visualizer.js` and `visualizer.css` with a built-in Web Audio synth deck.

## Contributing &amp; License

Issues and pull requests are welcome at [endorsiVal/PromptDj](https://github.com/endorsiVal/PromptDj). Licensed under [MIT](LICENSE).
