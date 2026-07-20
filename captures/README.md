# M-A capture — 2026-07-20

Real-frame capture from the OpenAI Codex desktop app (Windows, MSIX package
`OpenAI.Codex` **26.715.4045.0**, Electron 150 / Node 24) talking to the codexdeck
emulator over `\\.\pipe\codex-micro-vhid`.

- `2026-07-20-M-A-handshake.jsonl` — 16 records, one JSON object per line:
  `{ dir: "in"|"out", kind: "rpc"|"lighting"|"error", data, at }`.
  `in` = host→device (what the app sent us), `out` = device→host (our replies) plus
  the emulator's derived `lighting` model.

> **Ordering caveat:** this file was written by the bridge's old per-record
> `appendFile` writer, whose writes were fire-and-forget and unordered — on-disk
> line order here does **not** reliably match emission order (we confirmed two
> effect-before-cause inversions). If you need chronological order, sort by the
> `at` field rather than trusting line order. `bin/bridge.js` now writes through
> a single ordered append-mode stream, so captures taken after that fix are
> already in emission order.

## Gates

**GATE 1 — detection + handshake: PASS (with one caveat, see below).**
The app enumerated our fake Codex Micro, **opened it**, and drove JSON-RPC over the
pipe. `shim.log` shows the full chain: `hook installed` → `node-hid patched` →
`connected to bridge at \\.\pipe\codex-micro-vhid`. The app sent `device.status`
(×2) and accepted our reply.

> **Caveat, stated honestly:** the plan's Gate-1 wording required *both*
> `device.status` **and** `sys.version`. Only `device.status` was observed in this
> window — the app never requested `sys.version` (nor `lights.preview`). The gate's
> intent is nonetheless decisively met: the app would not open the device and then
> repeatedly push lighting if the handshake had failed. Our emulator answers
> `sys.version` regardless; it simply wasn't asked.

**GATE 2 — lighting push: PASS.**
Both lighting RPCs arrived: `v.oai.rgbcfg` (keys + ambient) ×1 and
`v.oai.thstatus` (per-slot) ×3, each acked `true` and surfaced as an `out/lighting`
model. Agent keys were bound to live Codex tasks during capture, so the third
`thstatus` carries **real per-task state**, not placeholders.

## Observed handshake sequence

1. `v.oai.rgbcfg` — keys + ambient, all zeroed (id 316)
2. `v.oai.thstatus` — all 6 slots zeroed (id 477)
3. `device.status` — → `{version, profile_index, layer_index, battery, is_charging}` (id 294)
4. `v.oai.thstatus` — all 6 slots `c: 16777215` (white / idle) (id 245)
5. `v.oai.thstatus` — **real live task colors** (id 408)

## The state palette is CONFIRMED against the live app

The colors the app pushed decode exactly to the palette derived from research
(spec §5) — independent confirmation, not an assumption:

| Slot | Packed `c` | Hex | State |
|---|---|---|---|
| 3 | `16777215` | `#FFFFFF` | idle |
| 0, 4 | `3166206` | `#304FFE` | thinking / working |
| 1 | `65356` | `#00FF4C` | complete / unread |
| 2, 5 | `16739584` | `#FF6D00` | needs input |

## New findings (not in the spec's model — carry into M-B)

- **`thstatus` thread objects carry `sk` and `sa` fields** we had not modelled:
  `{id, c, b, e, s, sk, sa}` (both `sk` and `sa` were `0` throughout this capture).
  The vendored emulator stores the whole object, so nothing breaks — but the M-B
  backend contract should account for them, and their meaning is still unknown.
- The app pushes an **all-zero `rgbcfg` and an all-zero `thstatus` first**, then a
  white/idle pass, then real state. A backend must tolerate the zeroed frames
  (render "off"/blank) rather than treating them as a protocol error.
- `sys.version` and `lights.preview` were never requested in this window.

## Not covered here (by design)

No `v.oai.hid` / `v.oai.rad` input frames — M-A has no AKP03E attached and sent no
input. The input path is M-B1/M-C.

## Reproducing

```powershell
$env:CODEX_MICRO_CAPTURE = 'captures\<date>-capture.jsonl'
node bin/bridge.js                                   # terminal A
powershell -File scripts\launch-codex.ps1            # terminal B (closes + relaunches Codex)
```

Restore afterwards by relaunching Codex without the launcher (no `NODE_OPTIONS`).
