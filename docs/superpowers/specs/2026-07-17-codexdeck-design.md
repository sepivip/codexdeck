# codexdeck — Design Spec

> **Historical design record.** This captures the pre-implementation plan (a
> Windows named pipe + `NODE_OPTIONS` shim). The shipped product evolved to a
> USB/IP virtual device with a headless Node host — see the
> [README](../../../README.md) for the as-built architecture.

**Date:** 2026-07-17
**Status:** Approved design, pre-implementation
**Hardware (control surface):** Ajazz AKP03E (USB `0x0300:0x3002`, CRT protocol v3)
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
required — the AKP03E stands in for the ~$230 device.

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
- The full knob/button control mapping (M-D) — designed in §6 for context, but
  **post-hero-loop**; v1 leaves the knobs/buttons wired-but-unmapped.
- The full action catalogue / software layers (M-E).
- The Electron app shell (M-F — the phase-2 target; v1 proves the loop with a minimal page).
- Broad macOS support (deferred to a later version). The upstream macOS-only IOKit
  virtual-HID helper is dropped **permanently** — Windows doesn't need it.

## 2. Feasibility — proven by spike (2026-07-17)

Every load-bearing assumption *except one* (the app↔emulator integration, M-A) was verified
on this machine before design:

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

### Phase 2 — the Electron app

The **bridge becomes Electron main** (Node: pipe, emulator, launches Codex with the
injection); the **browser page becomes the renderer** (WebHID driver + canvas + a branded
control UI); the WebSocket collapses into Electron IPC.

**Phase 1 must not hard-code the WS boundary.** The one seam that genuinely changes between
phases is the browser↔bridge transport (WebSocket → IPC). claudedeck wires raw `WebSocket` at
every call site; copying that would force a phase-2 rewrite of every one. So phase 1
introduces a transport-agnostic **`Channel`** interface (mirroring the driver's `Transport`
abstraction) carrying the lighting/input messages, with WebSocket as the only phase-1
implementation and Electron IPC as a drop-in later. The rest of the boundary is clean:
protocol/driver move into the renderer and emulator/pipe/launcher into main, unchanged. Two
smaller phase-2 items are bounded glue, not rework: WebHID's permission flow
(`navigator.hid.requestDevice` prompt → Electron's main-process `select-hid-device` handler)
and page delivery (Vite serve → `BrowserWindow.loadFile`).

**Why the browser owns the deck the whole time:** WebHID is Chromium-only, so the deck lives
in the renderer — exactly the path that becomes the Electron renderer. This reuses
claudedeck's *proven* WebHID driver and sidesteps the unproven "node-hid reaching the AKP03E
vendor collection on Windows" risk. (Tauri was rejected: no reliable WebHID, no Node — it
would discard both the driver and the UI.) The JPEG encoding is a small helper
(`encodeKeyJpeg` + the 90°-CW convention) lifted from claudedeck's `apps/demo`; the actual
Codex agent-state key tiles are **new** work (claudedeck's tiles are Claude-specific).

## 4. What we vendor (both sources MIT; copy, don't rewrite the tested parts)

### From upstream `mpociot/codex-micro-stream-deck-emulator` (credited in `NOTICE`)
The load-bearing, protocol-accurate core. Rewriting these would reintroduce the exact bugs
the author already fixed (the newline-vs-balanced-brace framing asymmetry; the `act:2`
encoder rule):
- `emulator.js` (JSON-RPC state machine), `framing.js` (64-byte HID framing), `link.js`,
  the Codex `protocol.js` constants, `states.js` (state→color), `keycaps.js` (action
  catalogue — upstream ships a trimmed **28-entry** subset; the app's full **37-entry** set
  is restored on top, see §5/§13 Q5).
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

**Built on top of the vendored core (upstream lacks these):** upstream's Stream Deck emulator
has **no joystick concept**, so `joystick_pos` emission and the full 37-keycap catalogue are
added on top. Upstream is authoritative for RPC/framing *behavior*, **not** for analog
controls or catalogue counts (per the §5 research).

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
- **6 action slots** across the 7 keycodes `ACT06–ACT12` (the push-to-talk mic is a
  **double-wide** key spanning `ACT10`+`ACT11`, so 7 codes → 6 bindable slots). Default:
  `ACT06`=FAST, `ACT07`=APPROVE, `ACT08`=REJECT, `ACT09`=SPLIT, `ACT10_ACT11`=MIC
  (push-to-talk), `ACT12`=CODEX (submit).
- **1 rotary encoder**: rotation `ENC_CW`/`ENC_CC` with a **single live `encoderMode`**
  (`composer-navigation` default, `reasoning` alternate — one mode at a time). The `act:2`
  rule: the app advances only when `act===2` (one event per detent, not a press/release pair).
  Physically clickable (`ENC_CLK`) but **not bound by the app by default**. Reasoning effort
  is *also* reachable via discrete `MIND+`/`MIND−` keycaps
  (`composer.increase/decreaseReasoningEffort`).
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

The app models **one** rotary encoder with a single live `encoderMode`, so only one knob can
drive the real `ENC_CW`/`ENC_CC` events; the others use **discrete command keycaps** (e.g.
`MIND±`) so all three knobs stay independent without mode-flipping.

| AKP03E control | Codex Micro | Behavior |
|---|---|---|
| **6 LCD keys** | `AG00–AG05` agent keys | state-colored (palette §5); tap = jump to task; double-tap = foreground *(unverified — §13 Q4)* |
| **Knob 0** rotate / press | reasoning depth *(headline)* / **Submit** (`CODEX`) | discrete `MIND+`/`MIND−` commands (no encoder-mode dependence) |
| **Knob 1** rotate / press | composer navigation / **Fast mode** (`FAST`) | the real encoder `ENC_CW`/`ENC_CC` (`act:2`), navigation mode |
| **Knob 2** rotate / press | navigate back/forward / **Split** (`SPLIT`) | joystick stand-in — 2 of its 4 axes; default is navigation, not skills (§13 Q3) |
| **Button 0 / 1 / 2** | **Approve** / **Reject** / **Push-to-talk** (`MIC`, hold) | reflexive actions + hold for PTT |
| **layer toggle** *(M-E)* | the touch sensor's 6 layers | **deferred**; no physical input is free, so it needs a dedicated gesture (reserved LCD key or knob long-press) |

**Unavoidable compromises (the AKP03E has fewer controls):**
1. **One encoder, three knobs** → only Knob 1 uses the real encoder; reasoning/nav on the
   others use discrete commands (functionally equivalent, not wire-identical).
2. No 2D joystick → its 4-way navigation collapses onto Knob 2's 2 axes (loses simultaneity
   and the plan-mode/sidebar directions by default; those move to the layer overflow).
3. No capacitive touch sensor → the layer cycle is a software toggle (faithful semantics,
   different gesture).
4. The mic is double-wide on hardware → a single button hold (loses tactile prominence).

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

### 8.1 Device persistence — why launch control is unavoidable (with injection), and the way out

Researched 2026-07-21. **Injection is structurally tied to controlling Codex's launch.** Windows
offers no supported way to inject `NODE_OPTIONS` into a store-signed MSIX app without being its
launcher: IFEO can't set env vars (and doesn't fire for MSIX activation), App Paths only touches
`%PATH%`, the manifest has no env element, and the **AppX activation broker strips the caller's
environment**. Our launcher works only because it `CreateProcess`-es `ChatGPT.exe` **by full path**
(inheriting our env) rather than activating the AUMID. On this machine Codex has **no `.lnk`, no
taskbar pin, no auto-start** — pure AUMID activation (`OpenAI.Codex_2p2nqsd0c76g0!App`) plus a
`codex://` protocol handler. So shortcut-replacement is a non-starter.

**Consequence for M-F (sharpened):** the Electron shell should **own Codex's launch** — the user
opens codexdeck, which `CreateProcess`-launches Codex with process-scoped injection at login. Same
mechanism as the PS1, but the "run a script first" friction disappears because opening the control
surface is the natural entry point. Optionally register codexdeck as the `codex://` handler.
**Never** use User/Machine `NODE_OPTIONS` (pollutes every node/npm) or IFEO (admin, AV-flagged,
doesn't fire for MSIX).

**The only true "present regardless of launch" — a real virtual HID device — is achievable here,
unlike macOS (new milestone M-G, opt-in).** Microsoft's `vhidmini2` sample builds as a **UMDF2
(user-mode) HID source driver**: it rides the in-box, already-signed kernel reflector, so it ships
**no kernel binary** and is **exempt from kernel code-integrity signing** — a self-signed catalog
in Trusted Publisher suffices (no EV cert, no Partner Center, no test-signing, no Secure-Boot-off,
no watermark). Its default descriptor is already vendor-defined `0xFF00` with 64-byte reports —
edit three size macros + the VID/PID and it matches the Codex Micro. This is the exact fork
upstream hit on macOS, but the gatekeepers invert: macOS's IOKit helper is blocked by an
**Apple-gated entitlement** (an external approver that says no); Windows UMDF trust is
**self-satisfiable** (you mint your own). The thing that died on Mac is feasible for a solo dev on
Windows. Cost: a small C/WDK driver + a user-mode↔driver IPC channel replacing the named-pipe
monkeypatch; users do a one-time cert-trust step at install. (KMDF-via-OSSign free MS signing is a
still-later polish if the project goes fully OSS and wants a no-prompt install.)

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

## 11. Milestones — each its own spec + plan cycle

**The first writing-plans cycle targets M-A *only*.** M-A is a gating de-risk spike whose
observed outputs — the real handshake sequence and the exact `v.oai.thstatus` (lighting) and
`v.oai.hid` (input) frame shapes — are **design inputs** to everything after it. Planning
M-B/M-C before those shapes are captured would be speculative. Each later milestone is planned
in its own cycle, using earlier findings as spec input.

- **M-A — Detection spike (de-risk, gates everything):** the vendored Node emulator + framing +
  named-pipe transport + the shim + `launch-codex.ps1`. Sequence the cheapest kill-signals
  first: (1) prove shim↔emulator round-trip over a **real named pipe** with a fake host (the
  `shim.test` / `selftest`); then (2) launch real Codex and gate on **detection + handshake**;
  then (3) observe the **lighting push**. No deck. **Output:** captured real frame shapes.
- **M-B1 — Bridge AKP03E backend + relay:** the input→notification + lighting→key-image backend
  and the relay, behind the **`Channel`** interface (§3). Pure Node, verified via
  `MockTransport` — no browser, no deck. Owns the reverse **input path** (`v.oai.hid`
  emission). *Acceptance: messages flow through `Channel`, never raw `ws.*`.*
- **M-B2 — Browser page:** Vite page + claudedeck's WebHID driver + **new** Codex agent-state
  canvas tiles + the `Channel` WS client. Verified against a fake lighting feed (no emulator).
- **M-C — Hero loop end-to-end:** wire real Codex + real AKP03E; agent keys track live task
  state; tap to jump; verify graceful degradation. Integration + verification only.
- **M-D — Full faithful controls:** the §6 knob/button mapping, `act:2`, data-driven profile.
- **M-E — Layer toggle + catalogue:** the software replica of the touch sensor's 6 layers →
  the rest of the 37 keycaps (defines the toggle gesture left open in §6).
- **M-F — Electron app (phase 2):** bridge → main, page → renderer, `Channel`→IPC, tray,
  auto-launch — **and owns Codex's launch** (process-scoped injection from the shell; kills the
  launcher friction; `backgroundThrottling: false`, so the deck never freezes when unfocused). §8.1.
- **M-G — Real virtual HID device (opt-in, optional):** UMDF2 `vhidmini2`-derived driver so the
  Codex Micro is present regardless of how Codex launches — no injection, survives reboots. The
  only true fix for "device present without controlling launch," achievable without the signing
  wall on Windows (§8.1). Optional installer component.
- **M-H — OSS polish:** README / NOTICE / credits / SECURITY / gitleaks; stays private,
  flip-to-public-ready.

## 12. Risks & mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| App doesn't detect our emulator over the pipe | High | **M-A spike** proves it before any UI is built. |
| Codex app update breaks the shim / protocol | Medium | Injection modifies no app files; pin nothing; degrade to "no device". Re-verify on updates. |
| `node-hid` on Windows can't reach the AKP03E vendor collection | — (avoided) | The deck is owned via **WebHID in the browser**, not node-hid — this risk is designed out. |
| MSIX ACLs block launch / env | Low | Spike-confirmed: `Start-Process ChatGPT.exe` + process-scoped env works. |
| Global `NODE_OPTIONS` pollutes the machine | Medium | Launcher sets it **process-scoped only**; documented footgun. Also: Node treats `\` as an escape inside a *quoted* `NODE_OPTIONS`, so the value uses forward slashes, and `-DryRun` executes the injection to prove it loads. |
| **Unauthenticated local pipe becomes an input-injection surface at M-B** | **High (from M-B on)** | `\\.\pipe\codex-micro-vhid` accepts *any* local connection and lets the newest evict the current one. Harmless in M-A (worst case: leaked lighting state) — but M-B/M-C send synthetic **key and joystick events** through it into the user's live Codex session, making it a local input-injection channel (the same class of hole claudedeck closed by Origin-gating its bridge WS, `c671417`). **Before M-B input lands:** restrict the pipe DACL to the current user *or* require a per-launch token in the shim's first frame (the launcher already passes env), and build the reconnect test matrix first. |
| License contamination | Medium | Both sources MIT; copy with `NOTICE` credit; the AKP03E protocol was learned clean-room from documented byte sequences, credited to that lineage (§14). |
| Phase-1 → phase-2 (Electron) rework at the WS boundary | Medium | Phase 1 routes lighting/input through a `Channel` abstraction (§3); WebSocket now, IPC drop-in later. |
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
  protocol lineage it was learned from clean-room (mirajazz / opendeck-akp03 /
  mirabox-streamdock-node).
- **Local-only** by construction: named pipe + localhost WS; no external network.
- Secrets hygiene from commit 1: `.gitignore`, gitleaks pre-commit, `SECURITY.md`.
- "Not affiliated" disclaimer in `README`; name easy to change before going public.
