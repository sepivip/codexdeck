# codexdeck — Design Spec

**Date:** 2026-07-17
**Status:** Approved design, pre-implementation
**Hardware (control surface):** Ajazz AKP03E (USB `0300:3002`, CRT protocol v3)
**Emulation target:** Work Louder × OpenAI **Codex Micro** (USB `0x303A:0x8360`)
**Platform:** Windows first (macOS later)

> **Not affiliated with OpenAI, Work Louder, or Elgato.** "Codex", "Codex Micro",
> "Stream Deck", and "Work Louder" are trademarks of their owners. This is an
> independent interoperability project for people who own the hardware.

## 1. Concept

Make an **Ajazz AKP03E** present itself to the **OpenAI Codex desktop app** as a real
**Codex Micro** macro pad. The app sees a genuine Codex Micro: the 6 LCD keys become the
agent keys and light with each Codex task's live state; the knobs and buttons drive Codex
actions (approve/reject, reasoning depth, push-to-talk, submit, …). No vendor hardware
required — the AKP03E stands in for the $230 device.

This is a **Windows-first port** of the MIT project
[`mpociot/codex-micro-stream-deck-emulator`](https://github.com/mpociot/codex-micro-stream-deck-emulator)
(which targets the Elgato Stream Deck on macOS), retargeted to the AKP03E and to Windows,
and set up to grow into a real desktop **app** (not a browser tab).

It is a **separate project** from `claudedeck` (which drives *Claude Code* via hooks).
Codex has no hook surface to attach to; the whole mechanism here is HID-device
impersonation, so this gets its own repo. codexdeck reuses claudedeck's proven AKP03E
device stack (copied in, credited), but ships and versions independently.

### Goals (v1 = the hero loop)
- The Codex app **detects the AKP03E as a Codex Micro** and completes the RPC handshake.
- The **6 LCD keys mirror the 6 agent keys** (`AG00–AG05`), lit by live task state.
- **Pressing an agent key** registers in the app (jump to that task).

### Non-goals (v1)
- The full action catalogue / software layers (M-E).
- The Electron app shell (M-F — the phase-2 target; v1 proves the loop with a minimal page).
- macOS support and the native IOKit virtual-HID helper (upstream's macOS-only,
  entitlement-blocked path — dropped entirely here).

## 2. Feasibility — proven by spike (2026-07-17)

Every load-bearing assumption was verified on this machine before design:

| Gate | Result |
|---|---|
| Codex app is Electron? | ✅ Electron **150.0.7871.124**, Node **24**, OpenAI "owl" shell (MSIX `OpenAI.Codex`) |
| Ships `node-hid`? | ✅ `@worklouder/device-kit-oai` → `wl-device-kit` → `node-hid` → `HID.node` (win32-x64) |
| Fuse permits injection? | ✅ `EnableNodeOptionsEnvironmentVariable: ON` |
| Codex Micro feature present? | ✅ VID `0x303A`, PID `0x8360`, `v.oai.hid`, `v.oai.thstatus`, `v.oai.rgbcfg`, `ENC_CW`, `AG00`, `ACT10` in `app.asar` |
| Injection actually runs? | ✅ preload executed in `electron/js2c/browser_init` (the **main** process); `Module._load` hookable |
| MSIX blocks launch/env? | ✅ No — plain `Start-Process ChatGPT.exe` with process-scoped env works (Windows is *easier* than macOS here) |

**One load-bearing unknown remains (M-A):** whether the real Codex app, talking to *our*
emulator over the pipe, actually detects the device and drives lighting end-to-end. That is
the first milestone's job to close.

## 3. Architecture — "Path: shim-inject", Node core → Electron shell

The interesting logic is pure Node and testable without any device. Getting the Codex app to
*see* a device is a separate concern, handled by the shim.

### Phase 1 — prove the hero loop (headless bridge + minimal browser page)

```
 Codex app (Electron 150, UNMODIFIED)
   │  shim injected: NODE_OPTIONS=--require preload.cjs → patches node-hid
   │  app enumerates + opens a fake "Codex Micro"
   ▼   64-byte HID frames
 \\.\pipe\codex-micro-vhid   (Windows named pipe)
   ▼
 bridge  (Node process)
   ├─ NamedPipeServerTransport  — listens on the pipe
   ├─ link → emulator           — JSON-RPC handshake, emits 'lighting'
   └─ AKP03E backend
        │  WebSocket  (lighting ⇄ input)     ← claudedeck's bridge↔browser pattern
        ▼
 browser page  — owns the AKP03E via claudedeck's WebHID driver; renders keys on canvas
        ▼  WebHID
 AKP03E  (6 LCD keys light with task state)
```

### Phase 2 — the Electron app (no rework)

The **bridge becomes Electron main** (Node: pipe, emulator, launches Codex with the
injection); the **browser page becomes the renderer** (WebHID driver + canvas + a branded
control UI); the WebSocket collapses into Electron IPC. Every phase-1 module survives verbatim.

**Why the browser owns the deck the whole time:** WebHID is Chromium-only, so the deck lives
in the renderer — which is exactly the path that becomes the Electron renderer. This reuses
claudedeck's *proven* WebHID driver and `canvas` JPEG encoder unchanged, and sidesteps the
unproven "node-hid reaching the AKP03E vendor collection on Windows" risk. (Tauri was
rejected: no reliable WebHID, no Node — it would discard both the driver and the UI.)

## 4. What we vendor (both sources MIT; copy, don't rewrite the tested parts)

### From upstream `mpociot/codex-micro-stream-deck-emulator` (credited in `NOTICE`)
The load-bearing, protocol-accurate core. Rewriting these would reintroduce the exact bugs
the author already fixed (the newline-vs-balanced-brace framing asymmetry; the `act:2`
encoder rule):
- `emulator.js` (JSON-RPC state machine), `framing.js` (64-byte HID framing), `link.js`,
  `protocol.js`, `states.js` (state→color), `keycaps.js` (action catalogue).
- `shim/patch.cjs` + `shim/preload.cjs` — the `node-hid` monkeypatch. **Platform-neutral
  Node; Windows-ready as-is** (spike-confirmed to load).
- `transports/socket-server.js`, `socket.js`, `loopback.js`.
- the test suite (framing, selftest, shim) — adapted for the named pipe.

### From `claudedeck` (the user's own MIT code — copied in so codexdeck stands alone)
- `packages/protocol` — AKP03E CRT byte-building, pure/Node-ready, reused unchanged.
- `packages/driver` — the `Deck` driver + `Transport` abstraction + WebHID transport + mock.

### Replaced / dropped
- `src/streamdeck.js` → a new **AKP03E backend** (input→notifications, lighting→key images)
  on claudedeck's driver.
- `src/renderer.js` → **canvas** key rendering in the browser (no `sharp`; icons via Lucide
  SVG drawn to canvas — zero native deps, honoring the repo's stdlib-first dependency rule).
- `shim/launch-chatgpt.sh` → **`launch-codex.ps1`** (PowerShell).
- `native/` Swift IOKit helper → **dropped** (macOS-only, entitlement-blocked, irrelevant
  on Windows).

**Free migration:** upstream's transport is Node `net`, which speaks Windows named pipes
natively — "Unix socket → named pipe" is just handing it `\\.\pipe\codex-micro-vhid` instead
of a `.sock` path. Same code, different string.

## 5. The real Codex Micro — ground truth (researched 2026-07-17)

Cross-checked across three independent sources (upstream reverse-engineered catalogue; the
physical product page + reviews; the Codex app's own device model extracted from the local
`app.asar`). High confidence.

**Physical controls:** 13 mechanical switches + 1 clickable rotary encoder + 1 analog
joystick + 1 capacitive touch sensor.
- **6 agent/thread keys** `AG00–AG05` (top row, per-key RGB; lit per assigned thread).
- **6 action slots** across keycodes `ACT06–ACT12` (the push-to-talk mic is a **double-wide**
  key spanning `ACT10`+`ACT11`). Default: `ACT06`=FAST, `ACT07`=APPROVE, `ACT08`=REJECT,
  `ACT09`=SPLIT, `ACT10_ACT11`=MIC (push-to-talk), `ACT12`=CODEX (submit).
- **1 encoder** `ENC_CW`/`ENC_CC`/`ENC_CLK`; dual-mode (`composer-navigation` default,
  `reasoning` alternate). The `act:2` rule: the app advances on a rotation only when
  `act===2` (one event per detent, not a press/release pair).
- **1 analog joystick** → 4 directions (default nav: plan-mode / forward / sidebar / back).
- **1 capacitive touch sensor** cycling **6 firmware layers** (Layer 1 = Codex-native;
  2–6 = user via VIA).

**Key finding:** the real device is **not one-key-per-action.** It reaches a **37-keycap**
catalogue through five multiplexing mechanisms — 6 firmware layers (touch sensor),
hardware-sensed swappable keycaps, the dual-mode encoder, agent-source modes
(pinned/recent/priority/custom), and custom-shortcut keycaps. **So a software "layer" on the
AKP03E is a faithful replica of the touch sensor, not an invention.**

**Agent state colors (exact app palette):** idle `#FFFFFF` · thinking/working `#304FFE` ·
complete/unread `#00FF4C` · needs-input/awaiting `#FF6D00` · error `#FF0033` · off `#000000`.

## 6. Control mapping (AKP03E) — faithful, data-driven

The 6 default actions fit with **no layer needed**, because each knob offers a rotate *and* a
press. The mapping is a **profile** (data, not code — following claudedeck's `launchpad.ts`
doctrine), so any binding is trivially reassigned.

| AKP03E control | Codex Micro | Behavior |
|---|---|---|
| **6 LCD keys** | `AG00–AG05` agent keys | state-colored (palette §5); tap = select, double-tap = foreground |
| **Knob 0** rotate / press | reasoning depth *(headline dial)* / **Submit** (`CODEX`) | encoder `reasoning` mode + `act:2` |
| **Knob 1** rotate / press | composer navigation / **Fast mode** (`FAST`) | encoder default mode |
| **Knob 2** rotate / press | skill/workflow cycle *(joystick stand-in)* / **Split** (`SPLIT`) | |
| **Button 0 / 1 / 2** | **Approve** / **Reject** / **Push-to-talk** (`MIC`, hold) | reflexive actions + hold for PTT |
| **software layer toggle** | the touch sensor's 6 layers | reaches the rest of the 37 keycaps |

**Unavoidable compromises (the AKP03E has fewer controls):**
1. No capacitive touch sensor → the layer cycle is a software toggle (faithful semantics,
   different gesture).
2. No 2D joystick → its 4-way radial collapses onto a knob (sequential, loses simultaneity).
3. The mic is double-wide on hardware → a single button hold (loses tactile prominence).

## 7. Runtime data flow — the hero loop

1. Codex app boots with the shim → enumerates the fake Codex Micro → opens it → JSON-RPC
   handshake (`device.status`, `sys.version`, `v.oai.rgbcfg`, `v.oai.thstatus`) over the pipe
   → the emulator answers.
2. App pushes per-slot colors (`v.oai.thstatus`) → emulator emits `lighting` → AKP03E backend
   → WS → browser → canvas key image → WebHID → **LCD keys glow blue/green/amber by state.**
3. User **presses an LCD key** → WebHID → browser → WS → bridge → emulator emits `v.oai.hid`
   → pipe → **the app jumps to that task.**

Every failure mode is safe: if the bridge/browser/deck is absent, the app simply behaves as
if no Codex Micro is attached (the shim never crashes the host app).

## 8. Injection & launcher (Windows)

- **Shim** (`patch.cjs` + `preload.cjs`, vendored as-is): patches `node-hid` to advertise the
  fake Codex Micro and forwards 64-byte reports over the named pipe. Try/catch — never takes
  the app down.
- **`launch-codex.ps1`:**
  - Resolves the exe via `Get-AppxPackage OpenAI.Codex` → `…\app\ChatGPT.exe` (survives
    version bumps — no hard-coded MSIX path).
  - Sets `NODE_OPTIONS="--require <abs>\preload.cjs"` and `CODEX_MICRO_SOCKET=\\.\pipe\…`
    **scoped to the launched process only** — never User/Machine scope. (Footgun: a global
    `NODE_OPTIONS` would make every `node`/`npm` on the machine load the preload.)
  - Gracefully closes running Codex, then `Start-Process` — env propagates, package identity
    survives, **no `Invoke-CommandInDesktopPackage` needed** (spike-confirmed).

## 9. Tech stack

- **TypeScript / Node** throughout; **pnpm** workspace (pnpm-only, frozen-lockfile CI, no
  `minimumReleaseAge` bypass, minimal deps — stdlib first).
- **bridge/emulator:** Node built-ins (`net`, `http`, `ws`) — minimal deps, no framework.
- **browser page:** Vite; reuses claudedeck's WebHID driver + in-browser `canvas` rendering.
- **Phase-2 app:** Electron (main = bridge, renderer = the page). Not Tauri.
- **Repo:** pnpm monorepo — `packages/*` (protocol, driver, emulator, bridge) + `apps/*`.

## 10. Testing

- **AKP03E protocol** — golden byte fixtures (ported from claudedeck).
- **Codex framing** — 64-byte report + the newline/balanced-brace asymmetry (upstream test).
- **Emulator selftest** — full JSON-RPC handshake over a loopback transport with a fake host
  sending bare JSON (upstream `selftest`).
- **Shim** — `patch.cjs` round-trip over a **real named pipe** (adapt upstream `shim.test`).
- **AKP03E backend** — input→notification + lighting→key-image via `MockTransport`, no device.
- **E2E (manual)** — real Codex + real AKP03E: detect → light with state → press to jump;
  plus the fallback (kill the bridge → the app degrades gracefully).

## 11. Milestones (hero-loop-first; each its own later spec/plan)

- **M-A — Detection spike (de-risk, gates everything):** minimal bridge listens on the pipe +
  runs the emulator handshake; launch real Codex with the shim; confirm the app **detects the
  Codex Micro and pushes lighting**. No deck yet. Closes the one remaining unknown.
- **M-B — AKP03E backend + browser page:** WebHID driver owns the deck (reuse claudedeck),
  canvas key rendering, WS relay; 6 LCDs light with state colors.
- **M-C — Hero loop end-to-end:** real Codex + real AKP03E; agent keys track live task state;
  press to jump. The signature moment.
- **M-D — Full faithful controls:** knobs (reasoning/nav/skills + presses), buttons
  (approve/reject/ptt), the 6 default actions, `act:2` handling; data-driven profile.
- **M-E — Layer toggle + catalogue:** the software replica of the touch sensor's 6 layers →
  the rest of the 37 keycaps.
- **M-F — Electron app (phase 2):** bridge → main, page → renderer, IPC, tray, auto-launch.
- **M-G — OSS polish:** README / NOTICE / credits / SECURITY / gitleaks; stays private,
  flip-to-public-ready.

## 12. Risks & mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| App doesn't detect our emulator over the pipe | High | **M-A spike** proves it before any UI is built. |
| Codex app update breaks the shim / protocol | Medium | Injection modifies no app files; pin nothing; degrade to "no device". Re-verify on updates. |
| `node-hid` on Windows can't reach the AKP03E vendor collection | — (avoided) | The deck is owned via **WebHID in the browser**, not node-hid — this risk is designed out. |
| MSIX ACLs block launch / env | Low | Spike-confirmed: `Start-Process ChatGPT.exe` + process-scoped env works. |
| Global `NODE_OPTIONS` pollutes the machine | Medium | Launcher sets it **process-scoped only**; documented footgun. |
| License contamination | Medium | Both sources MIT; copy with `NOTICE` credit; clean-room AKP03E protocol already credited. |
| Trademark (Codex / Work Louder / Elgato) | Low | "Not affiliated" disclaimer; ships no vendor code/assets; name easy to change pre-public. |

## 13. Open questions (carried into implementation)

1. Is the encoder **click** bound to anything by the app? (No handler found; low risk — we
   assign the knob-press ourselves.)
2. How do the 6 firmware layers interact with what the Codex app "sees" (pure keystroke remap
   vs. app-visible)? Affects how literally we model the layer toggle.
3. Joystick **default** — navigation vs. a 4-skill radial. Our Knob-2 = skill-cycle assumes
   the skills reading; the truer default may be navigation.
4. Agent **double-tap-to-foreground** — reported for hardware, not confirmed in app code.
   Verify before promising it.
5. Exact `keycaps.js` catalogue vs. the app's 37-entry set — reconcile at build time
   (upstream shipped a trimmed subset).

## 14. Open-source readiness (private now → public later)

- **MIT** + `NOTICE` crediting `mpociot/codex-micro-stream-deck-emulator` and the AKP03E
  reverse-engineering lineage (mirajazz / opendeck-akp03 / mirabox-streamdock-node).
- **Local-only** by construction: named pipe + localhost WS; no external network.
- Secrets hygiene from commit 1: `.gitignore`, gitleaks pre-commit, `SECURITY.md`.
- "Not affiliated" disclaimer in `README`; name easy to change before going public.
