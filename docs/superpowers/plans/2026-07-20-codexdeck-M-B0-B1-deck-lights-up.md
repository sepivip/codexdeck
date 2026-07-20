# codexdeck M-B0 + M-B1 — "The Deck Lights Up" Implementation Plan

> **For agentic workers:** Implement task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task ends with an independently verifiable deliverable.

**Goal:** Migrate to a pnpm workspace, vendor claudedeck's AKP03E device stack, and make the six LCD keys light up with live Codex task colours — verified against the real deck and the real Codex app.

**Architecture:** The Node bridge (emulator + pipe, from M-A) gains a **Channel** server that broadcasts lighting and receives input. A new Vite browser page owns the AKP03E over **WebHID** (claudedeck's proven driver, vendored unchanged), renders 60×60 tiles on canvas, and consumes the Channel. A pure **lighting planner** turns the app's high-rate frame stream into the minimum set of deck operations.

**Tech Stack:** Node ≥18 ESM + `node:test` (bridge/emulator/planner); `ws` (Channel server); Vite + TypeScript (browser page); pnpm workspace.

## Global Constraints

- **pnpm only**, frozen-lockfile installs, no `minimumReleaseAge` bypass.
- **Node side stays dependency-light:** the only runtime dep added is **`ws`** (Channel server). *This is an explicit, reasoned amendment to the M-B spec's "zero-dependency Node side": Node's stdlib has no WebSocket server, and claudedeck — same author, same conventions — already standardises on `ws`. Record it in the spec when the plan lands.*
- **Vendored files stay byte-identical.** From upstream `@7093bd4`: `framing.js`, `protocol.js`, `emulator.js`, `link.js`, `transports/*`, `shim/*`. From claudedeck: `packages/protocol`, `packages/driver`. Moving a file is fine; editing its contents is not.
- **Vendored claudedeck packages keep their `@claudedeck/*` names** — zero import edits, and the name credits the origin accurately.
- **No file outside the Channel implementations may reference `WebSocket`, `ws`, `ipcRenderer`, or `ipcMain`** (spec §4 acceptance criterion — this is what keeps M-F from being a rewrite).
- **Do NOT run `scripts/launch-codex.ps1` without `-DryRun`** except in Task 6, and never kill the Codex app outside that task — the user works on this machine.
- Packed colour `c` is rendered directly as `#RRGGBB`; **do not** re-derive state names.
- Key images: 60×60, JPEG q90, **rotated 90° CW** (claudedeck's `encodeKeyJpeg` already does this).

---

## File Structure

```
codexdeck/
  pnpm-workspace.yaml                  NEW
  package.json                         MODIFIED — workspace root
  packages/
    emulator/                          MOVED from src/ + test/ (Codex JSON-RPC core, zero-dep)
      package.json  src/*.js  src/transports/*.js  test/*.mjs
    bridge/                            MOVED from src/bridge.js + bin/ + test/bridge.test.mjs
      package.json  src/bridge.js  src/channel-ws.js  bin/bridge.js  test/*.mjs
    lighting/                          NEW — pure planner (colour-vs-brightness coalescing)
      package.json  src/plan.js  test/plan.test.mjs
    protocol/                          VENDORED from claudedeck (name: @claudedeck/protocol)
    driver/                            VENDORED from claudedeck (name: @claudedeck/driver)
  apps/
    web/                               NEW — Vite page that owns the deck
      package.json  index.html  vite.config.ts  tsconfig.json
      src/main.ts  src/channel-ws.ts  src/tiles.ts
  shim/  scripts/  captures/  docs/    unchanged
```

---

### Task 1: pnpm workspace + move the Node code (B0)

Mechanical. **No behaviour change** — the existing 15 tests are the gate.

**Files:**
- Create: `pnpm-workspace.yaml`, `packages/emulator/package.json`, `packages/bridge/package.json`
- Move: `src/{framing,protocol,emulator,link}.js` + `src/transports/*` → `packages/emulator/src/`
- Move: `test/{framing.test.mjs,selftest.mjs,pipe.test.mjs}` → `packages/emulator/test/`
- Move: `src/bridge.js` → `packages/bridge/src/`; `bin/bridge.js` → `packages/bridge/bin/`; `test/bridge.test.mjs` → `packages/bridge/test/`
- Modify: root `package.json`

**Interfaces:** unchanged — `packages/emulator` exports `CodexMicroEmulator`, `Link`, `SocketServerTransport`, `LoopbackTransport`, `encode`, `Reassembler`, `Channel` (framing), `REPORT_SIZE`, `Method`, `Notify`, `Keys`, `Act`. `packages/bridge` exports `startBridge`.

- [ ] **Step 1: Create the workspace file**

`pnpm-workspace.yaml`:
```yaml
packages:
  - packages/*
  - apps/*
```

- [ ] **Step 2: Move files with `git mv` (preserves history)**

```bash
cd /e/GIT/codexdeck
mkdir -p packages/emulator/src/transports packages/emulator/test packages/bridge/src packages/bridge/bin packages/bridge/test
git mv src/framing.js src/protocol.js src/emulator.js src/link.js packages/emulator/src/
git mv src/transports/loopback.js src/transports/socket.js src/transports/socket-server.js packages/emulator/src/transports/
git mv test/framing.test.mjs test/selftest.mjs test/pipe.test.mjs packages/emulator/test/
git mv src/bridge.js packages/bridge/src/
git mv bin/bridge.js packages/bridge/bin/
git mv test/bridge.test.mjs packages/bridge/test/
rmdir src/transports src test bin 2>/dev/null || true
git status --short
```

- [ ] **Step 3: Add the two package manifests**

`packages/emulator/package.json`:
```json
{
  "name": "@codexdeck/emulator",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    "./framing.js": "./src/framing.js",
    "./protocol.js": "./src/protocol.js",
    "./emulator.js": "./src/emulator.js",
    "./link.js": "./src/link.js",
    "./transports/socket-server.js": "./src/transports/socket-server.js",
    "./transports/socket.js": "./src/transports/socket.js",
    "./transports/loopback.js": "./src/transports/loopback.js"
  },
  "scripts": { "test": "node --test test/" },
  "license": "MIT"
}
```

`packages/bridge/package.json`:
```json
{
  "name": "@codexdeck/bridge",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/bridge.js" },
  "bin": { "codexdeck-bridge": "./bin/bridge.js" },
  "dependencies": { "@codexdeck/emulator": "workspace:*", "ws": "^8.18.0" },
  "scripts": { "test": "node --test test/" },
  "license": "MIT"
}
```

- [ ] **Step 4: Fix the import paths in the moved files**

Only two files reference across the new package boundary. In `packages/bridge/src/bridge.js`, change the four relative imports to package imports:

```js
import { CodexMicroEmulator } from '@codexdeck/emulator/emulator.js';
import { Link } from '@codexdeck/emulator/link.js';
import { SocketServerTransport } from '@codexdeck/emulator/transports/socket-server.js';
import { Reassembler, Channel } from '@codexdeck/emulator/framing.js';
```

In `packages/bridge/bin/bridge.js`, change `from '../src/bridge.js'` → `from '../src/bridge.js'` (unchanged — same package).
In `packages/bridge/test/bridge.test.mjs`, change the `../src/*` and `../src/...` emulator imports the same way (`@codexdeck/emulator/framing.js`, `@codexdeck/emulator/protocol.js`, and `../src/bridge.js` stays relative).

**Do not edit any file under `packages/emulator/src/`** — those are byte-identical vendors and their internal relative imports still resolve.

- [ ] **Step 5: Update the root manifest**

`package.json`:
```json
{
  "name": "codexdeck",
  "private": true,
  "type": "module",
  "description": "Present an Ajazz AKP03E to the OpenAI Codex app as a Codex Micro (Windows).",
  "engines": { "node": ">=18" },
  "scripts": {
    "test": "pnpm -r test",
    "bridge": "node packages/bridge/bin/bridge.js"
  },
  "license": "MIT"
}
```

- [ ] **Step 6: Install and verify nothing broke**

```bash
pnpm install
pnpm test
```
Expected: **15/15 passing, 0 failing**, same tests as before the move.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "refactor(M-B0): pnpm workspace; split emulator and bridge packages"
```

---

### Task 2: Vendor claudedeck's AKP03E device stack

**Files:**
- Create: `packages/protocol/**` (copied from `e:\GIT\claudedeck\packages\protocol`)
- Create: `packages/driver/**` (copied from `e:\GIT\claudedeck\packages\driver`)
- Modify: `NOTICE`

**Interfaces produced:**
- `@claudedeck/protocol`: `KEY_IMAGE_PX=60`, `KEY_COUNT=6`, `REPORT_ID=0`, `buildBrightness(level)`, `buildWake()`, `buildClearKey(i)`, `buildClearAll()`, `buildFlush()`, `encodeKeyImagePackets(keyIndex, jpeg)`, `parseInputReport(data): DeckInput|null`, `type DeckInput = {kind:'key'|'button'|'knobPress', index, pressed} | {kind:'knobTurn', index, delta:-1|1}`.
- `@claudedeck/driver`: `class Deck { setBrightness(level:number); wake(); setKeyImage(keyIndex:number, jpeg:Uint8Array); clearKey(i); clearAll(); onInput(cb:(e:DeckInput)=>void) }`, `class WebHidTransport { static open(): Promise<WebHidTransport> }`, `class MockTransport`, `interface Transport`, `pickVendorInterface(devices)`.

- [ ] **Step 1: Copy both packages verbatim**

```bash
cd /e/GIT/codexdeck
cp -r /e/GIT/claudedeck/packages/protocol packages/protocol
cp -r /e/GIT/claudedeck/packages/driver   packages/driver
rm -rf packages/protocol/node_modules packages/driver/node_modules
rm -rf packages/protocol/dist packages/driver/dist
find packages/protocol packages/driver -name '*.tsbuildinfo' -delete
ls packages/protocol/src packages/driver/src
```
Expected: `protocol/src` has `commands.ts image.ts index.ts input.ts constants.ts`; `driver/src` has `driver.ts transport.ts mock-transport.ts webhid-transport.ts index.ts`.

Keep their `@claudedeck/protocol` / `@claudedeck/driver` package names exactly — the driver imports the protocol by that name, so **no source edits are needed**.

- [ ] **Step 2: Ensure each has a `test` script so `pnpm -r test` covers them**

Check `packages/protocol/package.json` and `packages/driver/package.json`. If either lacks a `"test"` script, add `"test": "vitest run"` and add `vitest` to that package's `devDependencies` (claudedeck's own choice — keep it local to these two packages).

- [ ] **Step 3: Install and run the vendored tests**

```bash
pnpm install
pnpm -r test
```
Expected: the M-A suite (15) still green **plus** claudedeck's protocol/driver tests (golden byte fixtures, input parsing, mock-transport, driver) all passing.

- [ ] **Step 4: Record the vendoring in `NOTICE`**

Under the existing "AKP03E device stack" section, state that `packages/protocol` and `packages/driver` are copied verbatim from claudedeck (retaining their `@claudedeck/*` names), and that their CRT protocol was learned clean-room from the documented byte sequences in mirajazz / opendeck-akp03 / mirabox-streamdock-node.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(M-B1): vendor claudedeck AKP03E protocol + WebHID driver"
```

---

### Task 3: The lighting planner (pure, TDD)

The piece that makes the app's frame-stream survivable. **Write the tests first.**

**Files:**
- Create: `packages/lighting/package.json`, `packages/lighting/src/plan.js`
- Test: `packages/lighting/test/plan.test.mjs`

**Interfaces produced:**
- `planLighting(prevSlots, nextSlots) -> { renders: {index:number, color:number}[], brightness: number|null, diverged: boolean }`
- `OFF = -1` sentinel for an unlit key.

- [ ] **Step 1: Write the failing tests**

`packages/lighting/test/plan.test.mjs`:
```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { planLighting, OFF } from "../src/plan.js";

const slot = (id, c, b = 1, e = 1) => ({ id, c, b, e, s: 0, sk: 0, sa: 0 });
const six = (c, b = 1, e = 1) => Array.from({ length: 6 }, (_, i) => slot(i, c, b, e));

test("first frame renders every slot and sets brightness", () => {
  const p = planLighting(null, six(0xffffff, 1));
  assert.equal(p.renders.length, 6);
  assert.equal(p.renders[0].color, 0xffffff);
  assert.equal(p.brightness, 100);
  assert.equal(p.diverged, false);
});

test("brightness-only change issues NO renders", () => {
  const prev = six(0xffffff, 1);
  const p = planLighting(prev, six(0xffffff, 0.5));
  assert.deepEqual(p.renders, [], "brightness-only must not re-render keys");
  assert.equal(p.brightness, 50);
});

test("colour change on one slot renders only that slot", () => {
  const prev = six(0xffffff, 1);
  const next = six(0xffffff, 1);
  next[2] = slot(2, 0x304ffe, 1);
  const p = planLighting(prev, next);
  assert.equal(p.renders.length, 1);
  assert.deepEqual(p.renders[0], { index: 2, color: 0x304ffe });
  assert.equal(p.brightness, null, "unchanged brightness must not be re-sent");
});

test("identical frame produces no work at all", () => {
  const prev = six(0x00ff4c, 0.8);
  const p = planLighting(prev, six(0x00ff4c, 0.8));
  assert.deepEqual(p.renders, []);
  assert.equal(p.brightness, null);
});

test("c=0 or e=0 means OFF, and OFF is distinct from black", () => {
  const prev = six(0xffffff, 1);
  const next = six(0, 1, 0); // zeroed frame, as the app sends before real state
  const p = planLighting(prev, next);
  assert.equal(p.renders.length, 6);
  assert.equal(p.renders[0].color, OFF);
  assert.notEqual(OFF, 0x000000, "OFF must not collide with a real black colour");
});

test("null slots are treated as OFF", () => {
  const p = planLighting(null, [null, null, null, null, null, null]);
  assert.equal(p.renders.length, 6);
  assert.ok(p.renders.every((r) => r.color === OFF));
  assert.equal(p.brightness, null, "no slot carries brightness");
});

test("divergent per-slot brightness is flagged, not silently averaged", () => {
  const next = six(0xffffff, 1);
  next[3] = slot(3, 0xffffff, 0.2);
  const p = planLighting(null, next);
  assert.equal(p.diverged, true);
});

test("brightness is clamped and rounded to 0..100", () => {
  assert.equal(planLighting(null, six(0xffffff, 0.375)).brightness, 38);
  assert.equal(planLighting(null, six(0xffffff, 2)).brightness, 100);
  assert.equal(planLighting(null, six(0xffffff, -1)).brightness, 0);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test packages/lighting/test/plan.test.mjs`
Expected: FAIL — `Cannot find module '../src/plan.js'`.

- [ ] **Step 3: Implement the planner**

`packages/lighting/package.json`:
```json
{
  "name": "@codexdeck/lighting",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/plan.js" },
  "scripts": { "test": "node --test test/" },
  "license": "MIT"
}
```

`packages/lighting/src/plan.js`:
```js
// Turns the Codex app's lighting frames into the MINIMUM set of deck operations.
//
// The app animates auto-dim host-side, pushing one v.oai.thstatus RPC per frame
// (captures/2026-07-20-M-A-verify.jsonl shows b ramping 1 -> 0 -> 1 in 0.1 steps).
// Re-encoding six 60x60 JPEGs per frame would swamp the deck, whose writes must be
// serialised. So: colour changes re-render a key; brightness-only changes become a
// single global LIG write; unchanged frames do nothing.

/** Sentinel for an unlit key. Deliberately not 0x000000, which is a legal colour. */
export const OFF = -1;

/** A slot is off when it has no entry, no effect, or no colour. */
function effectiveColor(slot) {
  if (!slot) return OFF;
  if (slot.e === 0) return OFF;
  if (!slot.c) return OFF;
  return slot.c;
}

function clampBrightness(b) {
  const pct = Math.round(Number(b) * 100);
  if (!Number.isFinite(pct)) return 0;
  return Math.min(100, Math.max(0, pct));
}

/**
 * @param {Array|null} prevSlots  previous frame (null on first frame)
 * @param {Array} nextSlots       incoming frame (entries may be null)
 * @returns {{renders: {index:number,color:number}[], brightness: number|null, diverged: boolean}}
 */
export function planLighting(prevSlots, nextSlots) {
  const renders = [];
  for (let i = 0; i < nextSlots.length; i++) {
    const next = effectiveColor(nextSlots[i]);
    const prev = prevSlots ? effectiveColor(prevSlots[i]) : undefined;
    if (next !== prev) renders.push({ index: i, color: next });
  }

  // Brightness: only meaningful from slots that actually carry one.
  const live = nextSlots.filter((s) => s && typeof s.b === "number");
  const values = [...new Set(live.map((s) => s.b))];
  const diverged = values.length > 1;

  let brightness = null;
  if (live.length > 0) {
    const nextB = clampBrightness(live[0].b);
    const prevLive = (prevSlots ?? []).filter((s) => s && typeof s.b === "number");
    const prevB = prevLive.length > 0 ? clampBrightness(prevLive[0].b) : null;
    if (nextB !== prevB) brightness = nextB;
  }

  return { renders, brightness, diverged };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test packages/lighting/test/plan.test.mjs`
Expected: PASS — 8 tests, `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add packages/lighting
git commit -m "feat(M-B1): lighting planner - coalesce colour renders vs global brightness"
```

---

### Task 4: Channel — bridge side

**Files:**
- Create: `packages/bridge/src/channel-ws.js`
- Modify: `packages/bridge/src/bridge.js` (broadcast lighting; accept input)
- Modify: `packages/bridge/bin/bridge.js` (start the Channel server)
- Test: `packages/bridge/test/channel.test.mjs`

**Interfaces produced:**
- `createWsChannelServer({ port }) -> { broadcast(msg), onMessage(cb), onClientCount(cb), close() }`
- `startBridge` gains options `{ channel }`; when present it broadcasts `{type:'lighting', slots, keys, ambient}` on every emulator `lighting` event and `{type:'codex', connected}` on transport open/close.

- [ ] **Step 1: Write the failing Channel test**

`packages/bridge/test/channel.test.mjs`:
```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { createWsChannelServer } from "../src/channel-ws.js";

function connect(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

test("channel broadcasts to clients and delivers inbound messages", async () => {
  const server = createWsChannelServer({ port: 0 });
  const port = await server.listen();

  const client = await connect(port);
  const got = new Promise((r) => client.once("message", (d) => r(JSON.parse(d.toString()))));

  server.broadcast({ type: "lighting", slots: [], keys: null, ambient: null });
  const msg = await got;
  assert.equal(msg.type, "lighting");

  const inbound = new Promise((r) => server.onMessage((m) => r(m)));
  client.send(JSON.stringify({ type: "input", control: "key", index: 3, pressed: true }));
  const got2 = await inbound;
  assert.deepEqual(got2, { type: "input", control: "key", index: 3, pressed: true });

  client.close();
  await server.close();
});

test("malformed client frames are ignored, not fatal", async () => {
  const server = createWsChannelServer({ port: 0 });
  const port = await server.listen();
  const client = await connect(port);

  client.send("not json at all");
  // Server must still work afterwards.
  const inbound = new Promise((r) => server.onMessage((m) => r(m)));
  client.send(JSON.stringify({ type: "input", control: "button", index: 0, pressed: true }));
  const msg = await inbound;
  assert.equal(msg.control, "button");

  client.close();
  await server.close();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test packages/bridge/test/channel.test.mjs`
Expected: FAIL — `Cannot find module '../src/channel-ws.js'`.

- [ ] **Step 3: Implement the Channel server**

`packages/bridge/src/channel-ws.js`:
```js
// WebSocket implementation of the Channel (spec §4). This file and its browser
// counterpart are the ONLY places that may mention WebSocket — everything else
// talks through the Channel shape, so M-F can swap in Electron IPC without
// touching call sites.
import { WebSocketServer } from "ws";

/**
 * @param {{port:number, host?:string}} opts  port 0 = ephemeral (tests)
 */
export function createWsChannelServer({ port, host = "127.0.0.1" }) {
  const wss = new WebSocketServer({ port, host });
  /** @type {((msg:object)=>void)[]} */ const messageCbs = [];
  /** @type {((n:number)=>void)[]} */ const countCbs = [];

  wss.on("connection", (ws) => {
    countCbs.forEach((cb) => cb(wss.clients.size));
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return; // malformed frames are ignored, never fatal
      }
      if (msg && typeof msg === "object") messageCbs.forEach((cb) => cb(msg));
    });
    ws.on("close", () => countCbs.forEach((cb) => cb(wss.clients.size)));
    ws.on("error", () => {}); // per-socket errors must not crash the bridge
  });
  wss.on("error", (err) => console.error("[codexdeck] channel error:", err.message));

  return {
    listen() {
      return new Promise((resolve) => {
        if (wss.address()) return resolve(wss.address().port);
        wss.once("listening", () => resolve(wss.address().port));
      });
    },
    broadcast(msg) {
      const data = JSON.stringify(msg);
      for (const ws of wss.clients) {
        if (ws.readyState === 1) {
          try { ws.send(data); } catch { /* dropped client */ }
        }
      }
    },
    onMessage(cb) { messageCbs.push(cb); },
    onClientCount(cb) { countCbs.push(cb); },
    get clientCount() { return wss.clients.size; },
    close() { return new Promise((r) => wss.close(() => r())); },
  };
}
```

- [ ] **Step 4: Wire the Channel into `startBridge`**

In `packages/bridge/src/bridge.js`, extend the options and forward events. Add `channel` to the destructured options, and immediately after the existing `emulator.on("lighting", ...)` capture line, add:

```js
  // Broadcast every lighting frame to the deck page (Channel, spec §4).
  if (channel) {
    emulator.on("lighting", (model) =>
      channel.broadcast({
        type: "lighting",
        slots: model.slots,
        keys: model.keys,
        ambient: model.ambient,
      }),
    );
    transport.on("open", () => channel.broadcast({ type: "codex", connected: true }));
    transport.on("client-close", () => channel.broadcast({ type: "codex", connected: false }));
  }
```

Update the JSDoc to include `@param {object} [opts.channel]`.

- [ ] **Step 5: Start the Channel from the CLI**

In `packages/bridge/bin/bridge.js`, before `startBridge`, create and listen the channel, then pass it in:

```js
import { createWsChannelServer } from "../src/channel-ws.js";

const channelPort = Number(process.env.CODEXDECK_CHANNEL_PORT || 7833);
const channel = createWsChannelServer({ port: channelPort });
await channel.listen();

const bridge = await startBridge({ socketPath, channel, onRecord: /* unchanged */ });
```
and extend the SIGINT handler to `channel.close()` before the stream drain. Print `channel on ws://127.0.0.1:<port>` alongside the existing startup lines.

- [ ] **Step 6: Run the tests**

Run: `node --test packages/bridge/test/`
Expected: PASS — the 2 new Channel tests plus the existing bridge tests, `# fail 0`.

- [ ] **Step 7: Commit**

```bash
git add packages/bridge
git commit -m "feat(M-B1): Channel WS server; bridge broadcasts lighting"
```

---

### Task 5: The browser page — owns the deck, renders the tiles

**Files:**
- Create: `apps/web/package.json`, `apps/web/index.html`, `apps/web/vite.config.ts`, `apps/web/tsconfig.json`
- Create: `apps/web/src/channel-ws.ts`, `apps/web/src/tiles.ts`, `apps/web/src/main.ts`

**Interfaces consumed:** `@claudedeck/driver` (`Deck`, `WebHidTransport`), `@claudedeck/protocol` (`KEY_IMAGE_PX`, `KEY_COUNT`), `@codexdeck/lighting` (`planLighting`, `OFF`).

- [ ] **Step 1: Scaffold the app**

`apps/web/package.json`:
```json
{
  "name": "@codexdeck/web",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": { "dev": "vite", "build": "vite build", "preview": "vite preview" },
  "dependencies": {
    "@claudedeck/driver": "workspace:*",
    "@claudedeck/protocol": "workspace:*",
    "@codexdeck/lighting": "workspace:*"
  },
  "devDependencies": {
    "@types/w3c-web-hid": "^1.0.7",
    "typescript": "^5.6.0",
    "vite": "^6.0.0"
  }
}
```

`apps/web/vite.config.ts`:
```ts
import { defineConfig } from 'vite';
export default defineConfig({ server: { port: 5183 } });
```

`apps/web/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "allowJs": true,
    "skipLibCheck": true,
    "types": ["w3c-web-hid"],
    "noEmit": true
  },
  "include": ["src"]
}
```

`apps/web/index.html`:
```html
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>codexdeck</title></head>
  <body style="font-family:system-ui;background:#0d0d0f;color:#eee;padding:24px">
    <h1 style="font-size:18px">codexdeck</h1>
    <p>
      <button id="connect-deck">Connect deck</button>
      <span id="deck-state">deck: disconnected</span>
      &nbsp;|&nbsp;
      <span id="bridge-state">bridge: disconnected</span>
      &nbsp;|&nbsp;
      <span id="codex-state">codex: unknown</span>
    </p>
    <pre id="log" style="font-size:12px;line-height:1.4;max-height:60vh;overflow:auto"></pre>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

- [ ] **Step 2: The Channel client (the only browser file allowed to say `WebSocket`)**

`apps/web/src/channel-ws.ts`:
```ts
// Browser half of the Channel (spec §4). Mirrors packages/bridge/src/channel-ws.js.
// This is the ONLY file in apps/web permitted to reference WebSocket — at M-F it is
// replaced by an IPC implementation and nothing else changes.
export type ChannelMessage =
  | { type: 'lighting'; slots: (SlotState | null)[]; keys: unknown; ambient: unknown }
  | { type: 'codex'; connected: boolean }
  | { type: 'input'; control: 'key' | 'button' | 'knobPress' | 'knobTurn'; index: number; pressed?: boolean; delta?: 1 | -1 };

export interface SlotState { id: number; c: number; b: number; e: number; s: number; sk?: number; sa?: number }

export interface Channel {
  send(msg: ChannelMessage): void;
  onMessage(cb: (msg: ChannelMessage) => void): void;
  onOpen(cb: () => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

export function connectWsChannel(url: string): Channel {
  let ws = new WebSocket(url);
  const msgCbs: ((m: ChannelMessage) => void)[] = [];
  const openCbs: (() => void)[] = [];
  const closeCbs: (() => void)[] = [];

  const wire = () => {
    ws.onopen = () => openCbs.forEach((cb) => cb());
    ws.onclose = () => { closeCbs.forEach((cb) => cb()); setTimeout(reconnect, 1000); };
    ws.onerror = () => { /* close follows */ };
    ws.onmessage = (ev) => {
      let msg: ChannelMessage;
      try { msg = JSON.parse(ev.data as string); } catch { return; }
      msgCbs.forEach((cb) => cb(msg));
    };
  };
  const reconnect = () => { ws = new WebSocket(url); wire(); };
  wire();

  return {
    send(msg) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); },
    onMessage(cb) { msgCbs.push(cb); },
    onOpen(cb) { openCbs.push(cb); },
    onClose(cb) { closeCbs.push(cb); },
    close() { ws.close(); },
  };
}
```

- [ ] **Step 3: Tile rendering**

`apps/web/src/tiles.ts`:
```ts
import { KEY_IMAGE_PX } from '@claudedeck/protocol';
import { OFF } from '@codexdeck/lighting';

// The physical Codex Micro distinguishes lit from unlit optically (a white LED behind a
// cream cap). An LCD cannot: idle is #FFFFFF, so an unlit key drawn cream would be
// indistinguishable from idle. So OFF renders as a dark neutral with a dim centre dot —
// clearly "present but unassigned", and clearly not a dead screen.
const OFF_BG = '#141414';
const OFF_DOT = '#3a3a44';

/** Draw into a 60×60 canvas, rotate 90° CW (protocol v3), return JPEG bytes. */
export async function encodeKeyJpeg(draw: (ctx: CanvasRenderingContext2D) => void): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = KEY_IMAGE_PX;
  const ctx = canvas.getContext('2d')!;
  ctx.save();
  ctx.translate(KEY_IMAGE_PX, 0);
  ctx.rotate(Math.PI / 2);
  draw(ctx);
  ctx.restore();
  const blob: Blob = await new Promise((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9));
  return new Uint8Array(await blob.arrayBuffer());
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** An agent key: solid state colour — exactly what the real device's frosted cap does. */
export function renderAgentTile(color: number): Promise<Uint8Array> {
  return encodeKeyJpeg((ctx) => {
    if (color === OFF) {
      ctx.fillStyle = OFF_BG;
      ctx.fillRect(0, 0, KEY_IMAGE_PX, KEY_IMAGE_PX);
      ctx.fillStyle = OFF_DOT;
      ctx.beginPath();
      ctx.arc(KEY_IMAGE_PX / 2, KEY_IMAGE_PX / 2, 4, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.fillStyle = hex(color);
    ctx.fillRect(0, 0, KEY_IMAGE_PX, KEY_IMAGE_PX);
  });
}
```

- [ ] **Step 4: Main — connect the deck, consume the Channel, drive the keys**

`apps/web/src/main.ts`:
```ts
import { Deck, WebHidTransport } from '@claudedeck/driver';
import { KEY_COUNT } from '@claudedeck/protocol';
import { planLighting } from '@codexdeck/lighting';
import { connectWsChannel, type SlotState } from './channel-ws.js';
import { renderAgentTile } from './tiles.js';

const $ = (id: string) => document.getElementById(id)!;
const log = (line: string) => {
  const el = $('log');
  el.textContent = `${new Date().toLocaleTimeString()}  ${line}\n${el.textContent}`.slice(0, 8000);
};

let deck: Deck | null = null;
let prevSlots: (SlotState | null)[] | null = null;
let pending: (SlotState | null)[] | null = null;
let flushing = false;

// Coalesce to at most one deck update per animation frame: the app streams a frame per
// auto-dim step, and deck writes must be serialised.
function schedule(slots: (SlotState | null)[]) {
  pending = slots;
  if (flushing) return;
  flushing = true;
  requestAnimationFrame(async () => {
    const next = pending!;
    pending = null;
    flushing = false;
    await apply(next);
  });
}

async function apply(next: (SlotState | null)[]) {
  if (!deck) return;
  const plan = planLighting(prevSlots, next);
  prevSlots = next;
  if (plan.diverged) log('WARN: per-slot brightness diverged — using the first slot');
  try {
    for (const r of plan.renders) {
      await deck.setKeyImage(r.index, await renderAgentTile(r.color));
    }
    if (plan.brightness !== null) await deck.setBrightness(plan.brightness);
    if (plan.renders.length) log(`rendered ${plan.renders.length} key(s)`);
  } catch (err) {
    log(`deck write failed: ${(err as Error).message}`);
  }
}

$('connect-deck').addEventListener('click', async () => {
  try {
    const transport = await WebHidTransport.open(); // requires a user gesture
    deck = new Deck(transport);
    await deck.wake();
    await deck.setBrightness(100);
    await deck.clearAll();
    $('deck-state').textContent = `deck: connected (${KEY_COUNT} keys)`;
    log('deck connected');
    if (prevSlots) { const s = prevSlots; prevSlots = null; await apply(s); }
  } catch (err) {
    log(`deck connect failed: ${(err as Error).message}`);
  }
});

const channel = connectWsChannel(`ws://127.0.0.1:${import.meta.env.VITE_CHANNEL_PORT ?? 7833}`);
channel.onOpen(() => { $('bridge-state').textContent = 'bridge: connected'; log('bridge connected'); });
channel.onClose(() => { $('bridge-state').textContent = 'bridge: disconnected'; });
channel.onMessage((msg) => {
  if (msg.type === 'lighting') schedule(msg.slots);
  else if (msg.type === 'codex') {
    $('codex-state').textContent = `codex: ${msg.connected ? 'attached' : 'detached'}`;
    log(`codex ${msg.connected ? 'attached' : 'detached'}`);
  }
});
```

- [ ] **Step 5: Install, typecheck, build**

```bash
pnpm install
pnpm --filter @codexdeck/web exec tsc --noEmit
pnpm --filter @codexdeck/web build
```
Expected: typecheck clean; Vite build succeeds.

- [ ] **Step 6: Verify the Channel end-to-end without hardware**

```bash
node packages/bridge/bin/bridge.js &
node -e "
const { WebSocket } = require('ws');
const ws = new WebSocket('ws://127.0.0.1:7833');
ws.on('open', () => console.log('channel reachable'));
ws.on('message', (d) => { console.log('got', d.toString().slice(0,80)); process.exit(0); });
setTimeout(() => { console.log('no message (expected until Codex attaches)'); process.exit(0); }, 3000);
"
kill %1
```
Expected: `channel reachable`.

- [ ] **Step 7: Commit**

```bash
git add apps/web
git commit -m "feat(M-B1): browser page - WebHID deck, Channel client, agent tiles"
```

---

### Task 6: End-to-end — make the deck light up

Real hardware + real Codex. **This is the payoff.** It closes the user's Codex, so run it with them present.

**Files:** none (verification); then `captures/README.md` gets the B1 result.

- [ ] **Step 1: Start the bridge (terminal A)**

```powershell
cd e:\GIT\codexdeck
$env:CODEX_MICRO_CAPTURE = "captures\2026-07-20-M-B1-e2e.jsonl"
node packages\bridge\bin\bridge.js
```
Expected: `listening on \\.\pipe\codex-micro-vhid` **and** `channel on ws://127.0.0.1:7833`.

- [ ] **Step 2: Start the page (terminal B) and connect the deck**

```powershell
cd e:\GIT\codexdeck
pnpm --filter @codexdeck/web dev
```
Open `http://localhost:5183`, click **Connect deck**, pick the AKP03E in the WebHID prompt.
Expected: `deck: connected (6 keys)`, `bridge: connected`, and the deck wakes with all keys cleared.

- [ ] **Step 3: Attach Codex (terminal C)**

```powershell
cd e:\GIT\codexdeck
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\launch-codex.ps1
```

- [ ] **Step 4: Observe — the acceptance gates**

- **G1:** page shows `codex: attached`.
- **G2:** **the six LCD keys light up** in the app's colours (white idle / blue thinking / green complete / amber needs-input), tracking your live Codex tasks.
- **G3:** leave it idle ~3 min — auto-dim ramps the deck's brightness smoothly, and the log shows **no** re-render storm (brightness-only frames must produce `rendered 0 key(s)`, i.e. no render lines at all).
- **G4:** kill the bridge (Ctrl+C in terminal A) — the page reports `bridge: disconnected`, the deck stops updating, and Codex keeps running normally.

If G3 fails (renders on every dim frame), the planner is mis-detecting change — fix `planLighting` before proceeding, do not paper over it in `main.ts`.

- [ ] **Step 5: Restore Codex to a clean state**

```powershell
Get-Process ChatGPT -ErrorAction SilentlyContinue | ForEach-Object { $null = $_.CloseMainWindow() }
Start-Sleep 4
Get-Process ChatGPT -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$pkg = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
Start-Process (Join-Path $pkg.InstallLocation "app\ChatGPT.exe")
```
Confirm `[Environment]::GetEnvironmentVariable('NODE_OPTIONS','User')` and `'Machine'` are both empty.

- [ ] **Step 6: Record the result and commit**

Append a `## M-B1 — the deck lights up` section to `captures/README.md`: which gates passed, observed render counts during a dim cycle (the throughput evidence), and anything surprising. Commit with the E2E capture:

```bash
git add captures/
git commit -m "spike(M-B1): deck lights up end-to-end with live Codex task colours"
```

---

## Self-Review

**Spec coverage (M-B §8 checkpoints B0 + B1):** workspace migration → Task 1 ✓; vendor deck stack → Task 2 ✓; Channel both ends → Tasks 4–5 ✓; lighting → tiles with the colour/brightness split (§5) → Task 3 + Task 5 ✓; real-hardware verification → Task 6 ✓. B2 (input + pipe gating) and B3 (knobs/buttons) are deliberately **not** in this plan.

**Constraint checks:** `WebSocket`/`ws` appear only in `packages/bridge/src/channel-ws.js` and `apps/web/src/channel-ws.ts` (spec §4 acceptance criterion). No vendored file is edited — Task 1 moves files but changes only the two first-party bridge files' import paths. The one added Node dep (`ws`) is called out in Global Constraints with its justification.

**Placeholder scan:** every code step carries complete code; every verification step names the exact command and expected output. No TBD.

**Type consistency:** `planLighting(prev, next) -> {renders, brightness, diverged}` and the `OFF` sentinel are used identically in `plan.js`, its tests, `tiles.ts`, and `main.ts`. `SlotState` matches the captured wire shape `{id,c,b,e,s,sk,sa}`. Deck calls match the vendored driver exactly: `setKeyImage(index, Uint8Array)`, `setBrightness(0..100)`, `wake()`, `clearAll()`.

**Known risk carried into Task 6:** G3 is the first real measurement of render throughput; if the coalescing is wrong, the deck will visibly lag during auto-dim. That is precisely why B1 stops before input.
