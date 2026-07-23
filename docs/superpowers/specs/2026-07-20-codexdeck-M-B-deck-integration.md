# codexdeck M-B — Deck Integration (lighting + input + full control mapping)

> **Historical design record.** The lighting/input/control-mapping design here
> shipped, but the transport described (a Windows named pipe) was replaced by a
> USB/IP virtual device + headless Node host — see the
> [README](../../../README.md) for the as-built architecture.

**Date:** 2026-07-20
**Status:** Approved design, pre-implementation
**Builds on:** M-A (merged, `142527e`) — the Codex app detects our virtual Codex Micro over
`\\.\pipe\codex-micro-vhid`, completes the handshake, and streams live lighting.
**Realizes:** spec §3 (phase-1 architecture), §6 (control mapping), and milestones M-B1/M-B2/M-C/M-D.

## 1. Concept

Close the last hop. Today the chain is `Codex → shim → pipe → bridge → (nothing)`. M-B
attaches the real hardware: the **AKP03E's 6 LCD keys become the Codex agent keys**, lit by
live task state, and its **buttons and knobs drive Codex actions** back through the pipe.

At the end of M-B, codexdeck is a working Codex Micro — not a proof.

### Goals
- **Lighting:** Codex task state → the 6 LCD keys, in the app's own palette.
- **Input:** tapping an LCD key jumps to that task in Codex.
- **Full control mapping:** the knobs and buttons drive reasoning, navigation, approve,
  reject, submit, push-to-talk, split (spec §6).
- **Gate the pipe** before any synthetic input can flow through it.

### Non-goals (deferred)
- The **action-mode layer** (repainting the LCDs as action keys) — M-E. This is also the
  only place the app's real icons would ever be displayed (see §7).
- The **Electron shell** — M-F. M-B ships a browser page, deliberately behind a `Channel`
  so the move is not a rewrite.
- macOS.

## 2. What M-A established (these are inputs, not assumptions)

| Fact | Source | Consequence for M-B |
|---|---|---|
| State palette: idle `#FFFFFF`, thinking `#304FFE`, complete `#00FF4C`, needs-input `#FF6D00`, error `#FF0033` | confirmed live | render these exactly |
| **`b` (brightness) is a float, animated frame-by-frame over the wire** (0→1 in 0.1 steps) | `captures/2026-07-20-M-A-verify.jsonl` | **the render path must coalesce — see §5** |
| All six slots always carry the **same** `b` | same capture | brightness maps to the deck's *global* `LIG` |
| `thstatus` threads carry undocumented `sk`/`sa` | same capture | carry through; do not choke on them |
| The app pushes **zeroed** `rgbcfg`/`thstatus` before real state | same capture | render as blank/off, never as an error |
| `device.status` is polled repeatedly; `sys.version` never requested | same capture | keep answering both regardless |

## 3. Repo shape — the pnpm workspace lands here

A second package now genuinely exists, so the workspace split (deferred from M-A) happens
as **checkpoint 0**, mechanically, with the existing 15 tests proving nothing broke.

```
codexdeck/
  pnpm-workspace.yaml            NEW
  packages/
    emulator/                    MOVED from src/ — Codex JSON-RPC core (zero-dep JS)
    bridge/                      NEW  — startBridge + Channel server + deck backend
    deck-protocol/               VENDORED from claudedeck packages/protocol (AKP03E CRT bytes)
    deck-driver/                 VENDORED from claudedeck packages/driver (Deck + WebHID transport + mock)
  apps/
    web/                         NEW  — Vite page: owns the deck, renders tiles
  shim/                          FORKED (see §6) — node-hid injection
  bin/  scripts/  captures/  docs/
```

**Dependency boundary (important):** the **Node side stays zero-dependency** (`node:*` +
`node:test` only) — emulator, bridge, shim, launcher. The **browser side** (`apps/web`)
takes Vite + TypeScript, because it must build for a browser and the vendored claudedeck
driver is TypeScript. `pnpm` only, frozen lockfile, no `minimumReleaseAge` bypass.

## 4. The `Channel` — the seam that must not be hard-coded

The one boundary that changes at M-F (WebSocket → Electron IPC). Both sides speak this
interface; WebSocket is merely the first implementation.

```ts
type ChannelMessage =
  // bridge -> page
  | { type: 'lighting'; slots: (SlotState | null)[]; keys: RgbCfg | null; ambient: RgbCfg | null }
  | { type: 'codex';    connected: boolean }          // is the Codex app on the pipe?
  // page -> bridge
  | { type: 'input';    control: 'key' | 'button' | 'knobPress' | 'knobTurn';
                        index: number; pressed?: boolean; delta?: 1 | -1 }
  | { type: 'hello';    token: string }               // §6

interface Channel {
  send(msg: ChannelMessage): void;
  onMessage(cb: (msg: ChannelMessage) => void): void;
  onOpen(cb: () => void): void;
  onClose(cb: () => void): void;
  close(): void;
}
```

**Acceptance criterion:** no file outside the Channel implementations may reference
`WebSocket`, `ws`, `ipcRenderer`, or `ipcMain`. This is the lesson from claudedeck, where
raw `ws.*` at every call site would force a rewrite at M-F.

## 5. Lighting → keys, and the brightness firehose

The single hardest constraint M-A handed us. The app streams a `thstatus` RPC **per
animation frame** during auto-dim. Re-encoding six 60×60 JPEGs per frame and pushing them
over HID will not keep up (the AKP03E requires *serialized* writes).

**The split:**

| Change detected | Action | Cost |
|---|---|---|
| A slot's **colour** (`c`) changed | re-render that key's JPEG → `setKeyImage(i, …)` | expensive, rare |
| Only **brightness** (`b`) changed | one `setBrightness(round(b × 100))` (`LIG`) | cheap, frequent |
| Nothing changed | drop the frame | free |

This works because M-A proved all six slots share one `b`. The backend takes
`b = slots.find(s => s)?.b` and issues a single global brightness write.

**If slots ever diverge** (unobserved, but possible): fall back to baking brightness into the
rendered colour for the divergent slots, and log it once. Detect explicitly — do not
silently render the wrong thing.

**Rendering rules (pure, unit-tested):**
- `c` is packed RGB; `c === 0` **or** `e === 0` → the key is *off* → render the unlit cap,
  **not black** (black reads as a broken screen — upstream's reasoning, and correct here).
- Key image is 60×60, JPEG q90, **rotated 90° CW** (the AKP03E protocol convention).
- Coalesce with `requestAnimationFrame`-style batching: at most one deck write per frame,
  newest state wins.

## 6. Input, and gating the pipe (non-negotiable, lands with input)

Deck input → `Channel{type:'input'}` → bridge → profile resolver → `emulator.sendKey(...)`
→ `v.oai.hid` over the pipe. Knob turns emit **`act: 2`, one event per detent** (never a
press/release pair) — the app ignores `ENC_CW`/`ENC_CC` at act 0/1.

**Control mapping** is spec §6 verbatim, as a **data-driven profile** (not code):

| AKP03E | Codex Micro |
|---|---|
| 6 LCD keys | `AG00–AG05` — tap = jump to task |
| Knob 0 rot / press | reasoning (`MIND+`/`MIND−`) / **Submit** (`CODEX`) |
| Knob 1 rot / press | composer navigation (real encoder `ENC_CW`/`ENC_CC`, `act:2`) / **Fast** |
| Knob 2 rot / press | navigate back/forward (joystick stand-in) / **Split** |
| Button 0 / 1 / 2 | **Approve** / **Reject** / **Push-to-talk** (hold) |

### Pipe gating

Until now the pipe carried lighting *out*. The moment it carries **synthetic keystrokes into
a live Codex session**, an unauthenticated local channel becomes an input-injection surface
(spec §12; the same class of hole claudedeck closed in `c671417`).

Node cannot set a Windows pipe DACL, so we use a **per-launch token**:
1. `launch-codex.ps1` generates a cryptographically random token, passes it to **both** the
   bridge (`CODEX_MICRO_TOKEN`) and the injected app (same env var).
2. The shim's first frame on connect is a `hello` carrying the token.
3. The bridge **drops any connection** whose first frame is not a matching `hello` within a
   short timeout, and logs the rejection.

**Consequence — the shim stops being a byte-identical vendor.** `shim/patch.cjs` becomes a
**documented fork** of upstream `@7093bd4`: a header comment listing the codexdeck deltas,
and a `NOTICE` update. `framing.js` / `protocol.js` / `emulator.js` / `link.js` / transports
**remain byte-identical**. This is a deliberate, recorded divergence — not drift.

## 7. Key visuals — solid colour *is* the exact answer

The real Codex Micro's agent keys are frosted caps glowing **one solid colour** — no icon.
So for the agent view, solid state colour is not a simplification, it is fidelity.

The app's own icons (`<svg class="codex-icon" viewBox="0 0 20 20">`, extractable from
`app.asar`) belong to the **action keys** — which on the AKP03E map to the 3 buttons and 3
knob-presses, none of which have a display. **There is nowhere to draw them in M-B.**

They become useful only with the M-E action-mode layer. At that point the icons must be
**read at runtime from the user's own installed app**, never committed: they are OpenAI's
proprietary assets, upstream deliberately ships Lucide equivalents instead, and codexdeck's
`NOTICE` promises it ships no OpenAI assets. Runtime extraction keeps fidelity exact *and*
the repo clean, and updates automatically when the app does.

## 8. Checkpoints (each independently verifiable)

- **B0 — workspace migration.** pnpm workspace; move `src/` → `packages/emulator`; 15/15 tests still green. Mechanical, no behaviour change.
- **B1 — the deck lights up.** Vendor `deck-protocol`/`deck-driver`; `apps/web` page owns the AKP03E over WebHID; `Channel` (WS) both ends; lighting → tiles with the §5 colour/brightness split. **Verified with the real deck + real Codex.** *This is the payoff moment.*
- **B2 — press-to-jump + pipe gating.** LCD tap → `v.oai.hid` → Codex jumps. Token gating and the shim fork land **in this checkpoint, not after**.
- **B3 — knobs + buttons.** The §6 profile: reasoning, navigation, approve/reject, submit, push-to-talk, split; `act:2` detents.

## 9. Testing

- **Pure/unit (Node, no hardware):** colour-vs-brightness coalescing; slot→tile mapping incl. `c=0`/`e=0` off-state and zeroed frames; input→keycode resolution incl. `act:2`; token gating (accept/reject/timeout); `Channel` contract tests run against both implementations.
- **Driver-level:** deck writes via claudedeck's `MockTransport` — no device.
- **Reconnect matrix (the M-A review's explicit ask):** app disconnects mid-message → reconnect → next request still answered; second connection evicts the first; bridge survives both.
- **E2E (manual, real deck + real Codex):** agent keys track live task colour; auto-dim ramps brightness without stalling; tap jumps to the task; each knob/button fires its action; killing the bridge degrades gracefully.

## 10. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Lighting frame rate outruns HID | **High** | §5 colour/brightness split; batch to one write per frame; measure in B1 before adding input |
| Synthetic input into a live Codex session | **High** | Token gating ships **with** input in B2; never after |
| Forking the shim invites drift from upstream | Medium | Fork is documented in-file + `NOTICE`; every other vendored file stays byte-identical and test-verified |
| Workspace migration breaks working M-A code | Medium | B0 is mechanical and gated on 15/15 green |
| Browser tab must stay open to drive the deck | Low | Accepted; becomes the Electron renderer at M-F |
| WebHID permission prompt UX | Low | Known, bounded; the driver code itself is unchanged at M-F |

## 11. Open questions

1. Do slot brightnesses ever diverge? (Unobserved — §5 has an explicit fallback.)
2. What are `sk` / `sa`? Carried through untouched; meaning still unknown.
3. Does the app send anything when a task *disappears* (slot unassigned), or just `c=0`?
4. Does tapping an agent key require any specific `ag` field value beyond the slot index?
5. Joystick stand-in: is Knob 2 better as navigation (the app's real default) or a skills radial? Decide from feel in B3.
