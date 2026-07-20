# codexdeck M-A — Detection Spike Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove the real Windows Codex desktop app detects our emulator as a Codex Micro over a Windows named pipe, completes the JSON-RPC handshake, and pushes lighting — and capture the real frame shapes as the design input for later milestones.

**Architecture:** Vendor the tested Codex Micro emulator core (framing + JSON-RPC state machine + link + transports) byte-identical from upstream `mpociot/codex-micro-stream-deck-emulator`, plus its `node-hid` injection shim. Add a thin **capture bridge** that listens on the pipe and records every RPC line and lighting frame, and a **PowerShell launcher** that injects the shim into the Codex app (process-scoped `NODE_OPTIONS`). No AKP03E deck in M-A. The deliverable is a working bridge **and** a committed capture of the real handshake/lighting frames.

**Tech Stack:** Node.js ≥18, ESM, `node:test` (zero dependencies — stdlib only), `node:net` (named pipes), PowerShell 5+ (launcher). No build step.

## Global Constraints

- **Node ≥ 18**, ESM (`"type": "module"`) throughout.
- **Zero runtime/dev dependencies in M-A** — `node:test`, `node:net`, `node:fs` only (stdlib-first; do not add deps). pnpm workspace is introduced later (M-B) when a second package appears.
- **Vendored files are byte-identical** copies from the pinned upstream commit `7093bd48f0bcb953f623b40c727470e545b48df3` (MIT). Verify each by running its own vendored test — do not hand-edit vendored code.
- **Local-only:** the bridge listens on a Windows named pipe (`\\.\pipe\codex-micro-vhid`) — no network sockets, no external hosts.
- **`NODE_OPTIONS` is set process-scoped only** (never User/Machine scope) — a global value would make every `node`/`npm` on the machine load the preload.
- **Credit:** vendored code is already credited in the repo's `NOTICE`; do not remove it.
- **Fixed device identity (from `src/protocol.js`):** VID `0x303A`, PID `0x8360`, usagePage `0xFF00`, manufacturer `"Work Louder"`, product `"Codex Micro"`, report ID `6`, report size `64`.
- **Vendoring source (pinned):** `https://raw.githubusercontent.com/mpociot/codex-micro-stream-deck-emulator/7093bd48f0bcb953f623b40c727470e545b48df3/<path>`

---

## File Structure

M-A uses a **flat layout mirroring upstream 1:1** (makes the byte-identical vendoring trivially verifiable). The pnpm workspace split arrives at M-B.

```
codexdeck/
  package.json                     NEW — root manifest (ESM, node --test, zero deps)
  src/
    framing.js                     VENDORED — 64-byte HID framing + Reassembler (the tricky part)
    protocol.js                    VENDORED — JSON-RPC methods, keycodes, USB identity, response/notification/parse
    emulator.js                    VENDORED — CodexMicroEmulator JSON-RPC state machine
    link.js                        VENDORED — binds emulator <-> transport (framing)
    bridge.js                      NEW — startBridge(): wires emulator+Link+pipe transport, records all traffic
    transports/
      loopback.js                  VENDORED — in-memory pair (for selftest)
      socket.js                    VENDORED — client transport (shim-side reference; connects)
      socket-server.js             VENDORED — server transport (bridge listens; works with named pipes)
  shim/
    patch.cjs                      VENDORED — node-hid monkeypatch (fake Codex Micro over the pipe)
    preload.cjs                    VENDORED — installs the hook; injected via NODE_OPTIONS
  bin/
    bridge.js                      NEW — runnable capture bridge (console + capture.jsonl)
  scripts/
    launch-codex.ps1               NEW — resolves the Codex exe, injects the shim, relaunches
  test/
    framing.test.mjs               VENDORED — framing/reassembly (the no-newline case)
    selftest.mjs                   VENDORED — full JSON-RPC handshake over loopback
    pipe.test.mjs                  NEW — shim <-> emulator round-trip over a REAL named pipe (kill-signal 1)
    bridge.test.mjs                NEW — startBridge captures the inbound handshake over a real pipe
  captures/                        NEW (Task 6) — committed real-frame artifacts (M-A output)
```

**Vendoring method (used in Tasks 1–3):** fetch each file with `curl` from the pinned SHA to its exact destination path, then run its vendored test to prove the copy is intact. Never transcribe vendored code by hand.

---

### Task 1: Root manifest + vendor the framing layer

**Files:**
- Create: `package.json`
- Create: `src/framing.js` (vendored)
- Test: `test/framing.test.mjs` (vendored)

**Interfaces:**
- Produces (from `src/framing.js`): `REPORT_ID=0x06`, `REPORT_SIZE=64`, `MAX_PAYLOAD=61`, `Channel={DEBUG:1,RPC:2}`, `encode(message: string, channel=Channel.RPC): Buffer[]`, `class Reassembler { push(report: Buffer): {channel:number, message:string}[] }`, `extractJsonObjects(buf: string): {objects: string[], rest: string}`.

- [ ] **Step 1: Create the root manifest**

Create `package.json`:

```json
{
  "name": "codexdeck",
  "private": true,
  "type": "module",
  "description": "Present an Ajazz AKP03E to the OpenAI Codex app as a Codex Micro (Windows).",
  "engines": { "node": ">=18" },
  "scripts": {
    "test": "node --test",
    "bridge": "node bin/bridge.js"
  },
  "license": "MIT"
}
```

- [ ] **Step 2: Vendor `src/framing.js` and its test from the pinned SHA**

Run:

```bash
RAW="https://raw.githubusercontent.com/mpociot/codex-micro-stream-deck-emulator/7093bd48f0bcb953f623b40c727470e545b48df3"
mkdir -p src test
curl --fail -sL "$RAW/src/framing.js"        -o src/framing.js
curl --fail -sL "$RAW/test/framing.test.mjs" -o test/framing.test.mjs
wc -l src/framing.js test/framing.test.mjs
```

Expected: `src/framing.js` = 156 lines, `test/framing.test.mjs` = 57 lines.

- [ ] **Step 3: Run the vendored framing test to verify the copy is intact**

Run: `node --test test/framing.test.mjs`
Expected: PASS — 3 tests (`extractJsonObjects…`, `reassembler completes a single-report request with no newline`, `…multi-report…`, `…back-to-back`). `# fail 0`.

- [ ] **Step 4: Commit**

```bash
git add package.json src/framing.js test/framing.test.mjs
git commit -m "feat(M-A): root manifest + vendored HID framing layer"
```

---

### Task 2: Vendor the emulator core (protocol + emulator + link + loopback)

**Files:**
- Create: `src/protocol.js` (vendored)
- Create: `src/emulator.js` (vendored)
- Create: `src/link.js` (vendored)
- Create: `src/transports/loopback.js` (vendored)
- Test: `test/selftest.mjs` (vendored)

**Interfaces:**
- Produces (from `src/protocol.js`): `USB`, `Method={DEVICE_STATUS:"device.status", SYS_VERSION:"sys.version", LIGHTS_PREVIEW:"lights.preview", OAI_RGB_CONFIG:"v.oai.rgbcfg", OAI_THREADS_LIGHTING:"v.oai.thstatus"}`, `Notify={HID:"v.oai.hid", JOYSTICK:"v.oai.rad"}`, `Keys` (`AGENT[0..5]`, `ACTION[...]`, `ENCODER_CW/CCW/CLICK`), `Act={RELEASE:0,PRESS:1,HOLD:2,ROTATE:2}`, `response(id,result)`, `notification(method,params)`, `parse(line)`, `DEVICE_PROPERTIES`, `REPORT_DESCRIPTOR`.
- Produces (from `src/emulator.js`): `SLOT_COUNT=6`, `class CodexMicroEmulator extends EventEmitter` — `handleLine(line: string)`, `sendKey(key, act?, agent?)`, `tapAgent(i)`, `tapAction(key)`, `sendJoystick(angle, distance)`; events `send(line)`, `lighting(model)`, `request({id,method,params})`.
- Produces (from `src/link.js`): `class Link { constructor(emulator, transport); dispose() }` — transport contract: `transport.on("report", cb)`, `transport.write(buf)`.
- Produces (from `src/transports/loopback.js`): `class LoopbackTransport` with static `LoopbackTransport.pair(): [deviceSide, hostSide]`.

- [ ] **Step 1: Vendor the four source files + the selftest**

Run:

```bash
RAW="https://raw.githubusercontent.com/mpociot/codex-micro-stream-deck-emulator/7093bd48f0bcb953f623b40c727470e545b48df3"
mkdir -p src/transports test
curl --fail -sL "$RAW/src/protocol.js"            -o src/protocol.js
curl --fail -sL "$RAW/src/emulator.js"            -o src/emulator.js
curl --fail -sL "$RAW/src/link.js"                -o src/link.js
curl --fail -sL "$RAW/src/transports/loopback.js" -o src/transports/loopback.js
curl --fail -sL "$RAW/test/selftest.mjs"          -o test/selftest.mjs
wc -l src/protocol.js src/emulator.js src/link.js src/transports/loopback.js test/selftest.mjs
```

Expected line counts: `protocol.js` 148, `emulator.js` 185, `link.js` 48, `loopback.js` 32, `selftest.mjs` 136.

- [ ] **Step 2: Run the vendored selftest to verify the emulator core**

Run: `node --test test/selftest.mjs`
Expected: PASS — 7 tests: `device.status returns a well-formed status`, `sys.version returns the firmware version string`, `lighting RPCs are acked and surface a lighting event`, `unknown methods are still acked (so the host never hangs)`, `key presses are emitted as v.oai.hid notifications`, `joystick movement is emitted as a v.oai.rad notification`, `messages longer than one report survive reassembly`. `# fail 0`.

- [ ] **Step 3: Commit**

```bash
git add src/protocol.js src/emulator.js src/link.js src/transports/loopback.js test/selftest.mjs
git commit -m "feat(M-A): vendored Codex Micro emulator core (protocol, emulator, link, loopback)"
```

---

### Task 3: Vendor the socket transports + shim; prove the round-trip over a REAL named pipe (kill-signal 1)

**Files:**
- Create: `src/transports/socket-server.js` (vendored)
- Create: `src/transports/socket.js` (vendored)
- Create: `shim/patch.cjs` (vendored)
- Create: `shim/preload.cjs` (vendored)
- Test: `test/pipe.test.mjs` (new)

**Interfaces:**
- Produces (from `src/transports/socket-server.js`): `class SocketServerTransport extends EventEmitter { constructor(socketPath: string); listen(): Promise<void>; write(buf: Buffer): void; close(): void }` — events `report(buf)`, `open`, `client-close`, `error`. Splits the inbound byte stream into 64-byte frames before emitting `report`.
- Produces (from `shim/patch.cjs`): `module.exports = { patchModule(realNodeHid, {socketPath}), installHook({socketPath}), FAKE_DESCRIPTOR, FAKE_PATH, defaultSocketPath() }`. `patchModule` returns a node-hid whose `devices()` includes the fake Codex Micro (VID `0x303A`, PID `0x8360`, usagePage `0xFF00`) and whose `HIDAsync.open(fakePath)` returns a socket-backed fake device.
- Consumes: `SocketServerTransport`, `CodexMicroEmulator`, `Link`, `encode`, `Reassembler`, `Channel`, `Method` (Tasks 1–2).

- [ ] **Step 1: Vendor the two transports and the shim**

Run:

```bash
RAW="https://raw.githubusercontent.com/mpociot/codex-micro-stream-deck-emulator/7093bd48f0bcb953f623b40c727470e545b48df3"
mkdir -p src/transports shim
curl --fail -sL "$RAW/src/transports/socket-server.js" -o src/transports/socket-server.js
curl --fail -sL "$RAW/src/transports/socket.js"        -o src/transports/socket.js
curl --fail -sL "$RAW/shim/patch.cjs"                  -o shim/patch.cjs
curl --fail -sL "$RAW/shim/preload.cjs"                -o shim/preload.cjs
wc -l src/transports/socket-server.js src/transports/socket.js shim/patch.cjs shim/preload.cjs
```

Expected line counts: `socket-server.js` 86, `socket.js` 70, `patch.cjs` ~205, `preload.cjs` ~24.

- [ ] **Step 2: Write the failing real-pipe round-trip test**

This is kill-signal 1: the real shim (`patch.cjs`), driven exactly as the app drives it, must round-trip a `device.status` request through the emulator over a **real Windows named pipe** (a tmp `.sock` on non-Windows so the test is cross-platform).

Create `test/pipe.test.mjs`:

```js
// Kill-signal 1: the real node-hid shim round-trips device.status through the
// emulator over a REAL named pipe (Windows) / unix socket (posix), no ChatGPT app.
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

import { CodexMicroEmulator } from "../src/emulator.js";
import { Link } from "../src/link.js";
import { SocketServerTransport } from "../src/transports/socket-server.js";
import { encode, Reassembler, Channel } from "../src/framing.js";
import { Method } from "../src/protocol.js";

const require = createRequire(import.meta.url);
const shim = require("../shim/patch.cjs");

function tmpPipe() {
  const rnd = Math.abs(Number(process.hrtime.bigint() % 1000000n));
  return process.platform === "win32"
    ? `\\\\.\\pipe\\codexdeck-test-${rnd}`
    : path.join(os.tmpdir(), `cmx-${rnd}.sock`);
}

function waitConnected(dev) {
  return new Promise((resolve) => {
    if (dev.connected) return resolve();
    const t = setInterval(() => {
      if (dev.connected) { clearInterval(t); resolve(); }
    }, 5);
  });
}

test("shim round-trips device.status over a real named pipe", async () => {
  const socketPath = tmpPipe();

  // Bridge side.
  const emulator = new CodexMicroEmulator({ battery: 55, charging: false });
  const server = new SocketServerTransport(socketPath);
  await server.listen();
  new Link(emulator, server);

  // App side: the real shim patched over a stub node-hid.
  const stubRealNodeHid = {
    devices: () => [{ vendorId: 0x1234, productId: 0x1, path: "real-device" }],
    HIDAsync: { open: async () => ({ isReal: true }) },
  };
  const patched = shim.patchModule(stubRealNodeHid, { socketPath });

  // Discovery includes the fake Codex Micro with the exact descriptor.
  const codex = patched.devices().find((d) => d.vendorId === 0x303a && d.productId === 0x8360);
  assert.ok(codex, "fake Codex Micro should appear in devices()");
  assert.equal(codex.usagePage, 0xff00);
  assert.equal(codex.manufacturer, "Work Louder");
  assert.equal(codex.release & 0x0003, 0, "release low bits clear => USB");

  // Open the fake device and exchange a framed device.status (bare JSON, no newline).
  const dev = await patched.HIDAsync.open(codex.path);
  await waitConnected(dev);

  const reasm = new Reassembler();
  const responded = new Promise((resolve) => {
    dev.on("data", (buf) => {
      for (const { channel, message } of reasm.push(buf)) {
        if (channel === Channel.RPC) resolve(JSON.parse(message));
      }
    });
  });

  for (const report of encode(JSON.stringify({ method: Method.DEVICE_STATUS, id: 77 }), Channel.RPC)) {
    await dev.write(report);
  }

  const res = await responded;
  assert.equal(res.id, 77);
  assert.equal(res.result.battery, 55);
  assert.equal(res.result.is_charging, false);

  await dev.close();
  server.close();
});
```

- [ ] **Step 3: Run the test to verify it passes (kill-signal 1)**

Run: `node --test test/pipe.test.mjs`
Expected: PASS — 1 test `shim round-trips device.status over a real named pipe`. `# fail 0`.
(If this FAILS on Windows with a pipe error, that is a genuine kill-signal — named pipes don't carry our framing — stop and report before proceeding.)

- [ ] **Step 4: Commit**

```bash
git add src/transports/socket-server.js src/transports/socket.js shim/patch.cjs shim/preload.cjs test/pipe.test.mjs
git commit -m "feat(M-A): vendored socket transports + node-hid shim; real-pipe round-trip test"
```

---

### Task 4: The capture bridge (records the real handshake + lighting)

**Files:**
- Create: `src/bridge.js` (new — testable factory)
- Create: `bin/bridge.js` (new — runnable CLI)
- Test: `test/bridge.test.mjs` (new)

**Interfaces:**
- Produces (from `src/bridge.js`): `async function startBridge({ socketPath: string, onRecord?: (rec) => void, emulatorOptions?: object }): Promise<{ emulator, transport, link, records: CaptureRecord[], close(): void }>` where `CaptureRecord = { dir: "in"|"out", kind: "rpc"|"lighting", data: string|object, at: number }`.
- Consumes: `CodexMicroEmulator`, `Link`, `SocketServerTransport`, `Reassembler`, `Channel` (Tasks 1–3).

- [ ] **Step 1: Write the failing bridge-capture test**

Create `test/bridge.test.mjs`:

```js
// The capture bridge records the inbound handshake and answers over a real pipe.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { startBridge } from "../src/bridge.js";
import { encode, Reassembler, Channel, REPORT_SIZE } from "../src/framing.js";
import { Method } from "../src/protocol.js";

function tmpPipe() {
  const rnd = Math.abs(Number(process.hrtime.bigint() % 1000000n));
  return process.platform === "win32"
    ? `\\\\.\\pipe\\codexdeck-test-${rnd}`
    : path.join(os.tmpdir(), `cmxb-${rnd}.sock`);
}

test("bridge captures the inbound handshake and answers", async () => {
  const socketPath = tmpPipe();
  const bridge = await startBridge({ socketPath, emulatorOptions: { battery: 42 } });

  const client = net.createConnection(socketPath);
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

  // Reassemble the 64-byte frame stream the bridge sends back.
  const reasm = new Reassembler();
  let rx = Buffer.alloc(0);
  const responded = new Promise((resolve) => {
    client.on("data", (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= REPORT_SIZE) {
        const frame = Buffer.from(rx.subarray(0, REPORT_SIZE));
        rx = rx.subarray(REPORT_SIZE);
        for (const { channel, message } of reasm.push(frame)) {
          if (channel === Channel.RPC) resolve(JSON.parse(message));
        }
      }
    });
  });

  for (const report of encode(JSON.stringify({ method: Method.DEVICE_STATUS, id: 9 }), Channel.RPC)) {
    client.write(report);
  }

  const res = await responded;
  assert.equal(res.id, 9);
  assert.equal(res.result.battery, 42);

  // The inbound handshake line was captured.
  const inbound = bridge.records.filter((r) => r.dir === "in" && r.kind === "rpc");
  assert.ok(inbound.some((r) => r.data.includes("device.status")), "captured the device.status request");

  client.destroy();
  bridge.close();
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/bridge.test.mjs`
Expected: FAIL — `Cannot find module '../src/bridge.js'`.

- [ ] **Step 3: Implement `src/bridge.js`**

Create `src/bridge.js`:

```js
import { CodexMicroEmulator } from "./emulator.js";
import { Link } from "./link.js";
import { SocketServerTransport } from "./transports/socket-server.js";
import { Reassembler, Channel } from "./framing.js";

/**
 * @typedef {{ dir: "in"|"out", kind: "rpc"|"lighting", data: string|object, at: number }} CaptureRecord
 */

/**
 * Wire an emulator to a named-pipe server transport and record every RPC line in
 * both directions plus lighting frames, so the real Codex app's handshake and
 * lighting can be captured. Transport-agnostic beyond the pipe path.
 *
 * @param {object} opts
 * @param {string} opts.socketPath              pipe path (win32: \\.\pipe\name) or .sock
 * @param {(rec: CaptureRecord) => void} [opts.onRecord]
 * @param {object} [opts.emulatorOptions]       forwarded to CodexMicroEmulator
 * @returns {Promise<{emulator: CodexMicroEmulator, transport: SocketServerTransport, link: Link, records: CaptureRecord[], close: () => void}>}
 */
export async function startBridge({ socketPath, onRecord, emulatorOptions } = {}) {
  if (!socketPath) throw new Error("startBridge: socketPath is required");

  const emulator = new CodexMicroEmulator(emulatorOptions);
  const transport = new SocketServerTransport(socketPath);
  /** @type {CaptureRecord[]} */
  const records = [];

  const record = (dir, kind, data) => {
    const rec = { dir, kind, data, at: Date.now() };
    records.push(rec);
    if (onRecord) onRecord(rec);
  };

  // Capture inbound RPC lines (host -> device): the real handshake shapes.
  const reasm = new Reassembler();
  transport.on("report", (buf) => {
    for (const { channel, message } of reasm.push(buf)) {
      if (channel === Channel.RPC) record("in", "rpc", message);
    }
  });
  // Capture outbound RPC lines (device -> host).
  emulator.on("send", (line) => record("out", "rpc", line.replace(/\n$/, "")));
  // Capture lighting model changes the host pushes.
  emulator.on("lighting", (model) => record("out", "lighting", model));

  const link = new Link(emulator, transport);
  await transport.listen();

  return { emulator, transport, link, records, close: () => transport.close() };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/bridge.test.mjs`
Expected: PASS — 1 test `bridge captures the inbound handshake and answers`. `# fail 0`.

- [ ] **Step 5: Add the runnable capture CLI `bin/bridge.js`**

Create `bin/bridge.js`:

```js
#!/usr/bin/env node
// Runnable capture bridge for the M-A detection spike. Listens on the Codex Micro
// named pipe and logs every RPC line + lighting frame to the console and to a
// JSONL capture file, so the real Codex app's handshake/lighting can be recorded.
import { appendFile } from "node:fs/promises";
import { startBridge } from "../src/bridge.js";

const socketPath = process.env.CODEX_MICRO_SOCKET || "\\\\.\\pipe\\codex-micro-vhid";
const captureFile = process.env.CODEX_MICRO_CAPTURE || "capture.jsonl";

const bridge = await startBridge({
  socketPath,
  onRecord: (rec) => {
    const shown = typeof rec.data === "string" ? rec.data : JSON.stringify(rec.data);
    process.stdout.write(`[${rec.dir}/${rec.kind}] ${shown}\n`);
    appendFile(captureFile, JSON.stringify(rec) + "\n").catch((e) =>
      process.stderr.write(`capture write failed: ${e.message}\n`),
    );
  },
});

process.stdout.write(`codexdeck bridge listening on ${socketPath}\n`);
process.stdout.write(`capturing to ${captureFile}\n`);
process.stdout.write("Now run scripts/launch-codex.ps1 in another terminal.\n");

process.on("SIGINT", () => {
  bridge.close();
  process.exit(0);
});
```

- [ ] **Step 6: Smoke-check the CLI starts and binds the pipe**

Run (Bash): `CODEX_MICRO_SOCKET='\\.\pipe\codexdeck-smoke' CODEX_MICRO_CAPTURE="$TEMP/smoke.jsonl" node bin/bridge.js & sleep 1; kill %1`
Expected: prints `codexdeck bridge listening on \\.\pipe\codexdeck-smoke` and `capturing to …` with no error, then exits on kill.
(On PowerShell: `$env:CODEX_MICRO_SOCKET='\\.\pipe\codexdeck-smoke'; $p = Start-Process node 'bin/bridge.js' -PassThru; Start-Sleep 1; Stop-Process $p` — confirm no crash.)

- [ ] **Step 7: Commit**

```bash
git add src/bridge.js bin/bridge.js test/bridge.test.mjs
git commit -m "feat(M-A): capture bridge factory + runnable CLI + test"
```

---

### Task 5: PowerShell launcher (`scripts/launch-codex.ps1`)

**Files:**
- Create: `scripts/launch-codex.ps1` (new)

**Interfaces:**
- Produces: a launcher that resolves the Codex exe from the `OpenAI.Codex` MSIX package, sets **process-scoped** `NODE_OPTIONS="--require <repo>\shim\preload.cjs"`, `CODEX_MICRO_SOCKET=\\.\pipe\codex-micro-vhid`, and `CODEX_MICRO_SHIM_LOG=<repo>\shim.log`, closes any running Codex, and `Start-Process`es it. A `-DryRun` switch resolves + prints without launching (used for automated verification).
- Consumes: `shim/preload.cjs` (Task 3).

- [ ] **Step 1: Write the launcher**

Create `scripts/launch-codex.ps1`:

```powershell
#requires -version 5
[CmdletBinding()]
param(
  [switch]$DryRun,
  [string]$PipeName = "codex-micro-vhid"
)
$ErrorActionPreference = "Stop"

# This script lives in <repo>\scripts.
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Preload  = Join-Path $RepoRoot "shim\preload.cjs"
if (-not (Test-Path $Preload)) { throw "preload not found at $Preload (run from the codexdeck repo)" }

# Resolve the Codex app exe via its MSIX package (survives version bumps).
$pkg = Get-AppxPackage -Name "OpenAI.Codex" | Select-Object -First 1
if (-not $pkg) { throw "OpenAI.Codex package not found. Is the Codex desktop app installed?" }
$Exe = Join-Path $pkg.InstallLocation "app\ChatGPT.exe"
if (-not (Test-Path $Exe)) { throw "ChatGPT.exe not found at $Exe" }

$Pipe    = "\\.\pipe\$PipeName"
$ShimLog = Join-Path $RepoRoot "shim.log"

# NODE_OPTIONS quoting footgun — this cost us a failed spike run. Node treats "\"
# as an ESCAPE character inside a quoted value, so --require "C:\a\b.cjs" resolves
# to "C:ab.cjs" -> MODULE_NOT_FOUND -> Node exits 1 -> the Electron app dies at
# startup with no log and no window. Dropping the quotes fixes backslashes but
# breaks any path containing a space. Forward slashes satisfy both (Node accepts
# them on Windows), so: keep the quotes, convert the separators.
$PreloadArg  = $Preload.Replace([char]92, [char]47)
$NodeOptions = "--require `"$PreloadArg`""

Write-Host "Codex exe    : $Exe"
Write-Host "preload      : $Preload"
Write-Host "NODE_OPTIONS : $NodeOptions"
Write-Host "pipe         : $Pipe"
Write-Host "shim log     : $ShimLog"

# Prove the constructed NODE_OPTIONS actually loads the shim BEFORE using it to
# launch anything. A malformed value makes Node exit non-zero at startup, which
# silently kills the app — printing the value is not evidence that it works.
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  $prevNodeOptions = $env:NODE_OPTIONS
  $env:NODE_OPTIONS = $NodeOptions
  & node -e "0" 2>&1 | Out-Null
  $injectionOk = ($LASTEXITCODE -eq 0)
  [Environment]::SetEnvironmentVariable('NODE_OPTIONS', $prevNodeOptions, 'Process')
  if (-not $injectionOk) {
    throw "preload check FAILED: node could not load the shim via NODE_OPTIONS ($NodeOptions). Refusing to launch."
  }
  Write-Host "preload check: OK (node loads the shim via NODE_OPTIONS)"
} else {
  Write-Host "preload check: SKIPPED (node not on PATH)"
}

if ($DryRun) {
  Write-Host "DryRun: resolved and verified only. Not closing or launching Codex."
  exit 0
}

# Process-scoped env ONLY — never User/Machine scope (a global NODE_OPTIONS would
# make every node/npm on this machine load the preload).
$env:NODE_OPTIONS         = $NodeOptions
$env:CODEX_MICRO_SOCKET   = $Pipe
$env:CODEX_MICRO_SHIM_LOG = $ShimLog

Write-Host ""
Write-Host "Make sure the bridge is running first:  node bin/bridge.js"
Write-Host "Closing any running Codex..."
Get-Process ChatGPT -ErrorAction SilentlyContinue | ForEach-Object { $null = $_.CloseMainWindow() }
Start-Sleep -Seconds 4
$left = Get-Process ChatGPT -ErrorAction SilentlyContinue
if ($left) { $left | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 }

Write-Host "Launching Codex with the shim injected..."
Start-Process -FilePath $Exe
Write-Host "Launched. Watch the bridge's capture output for the handshake."
```

- [ ] **Step 2: Verify the launcher resolves everything without launching (`-DryRun`)**

Run (PowerShell): `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/launch-codex.ps1 -DryRun`
Expected: exit code 0; output contains `Codex exe : ` with a real path ending `app\ChatGPT.exe`, and `pipe      : \\.\pipe\codex-micro-vhid`, and the `DryRun:` line. No Codex process is started (`Get-Process ChatGPT` count is unchanged).

- [ ] **Step 3: Commit**

```bash
git add scripts/launch-codex.ps1
git commit -m "feat(M-A): PowerShell launcher that injects the shim into the Codex app"
```

---

### Task 6: The spike run — detection + lighting, and commit the captured frames (kill-signals 2 & 3)

This task is the actual M-A verification against the **real Codex app**. It requires closing the user's running Codex, so run it with the user present/aware. Its deliverable is the committed capture artifact that becomes spec input for M-B onward.

**Files:**
- Create: `captures/2026-07-17-M-A-handshake.jsonl` (the recorded real frames)
- Create: `captures/README.md` (what the capture is + the observed gates)

**Interfaces:**
- Consumes: `bin/bridge.js` (Task 4), `scripts/launch-codex.ps1` (Task 5).
- Produces: the captured real `device.status` / `sys.version` handshake and `v.oai.thstatus` / `v.oai.rgbcfg` lighting frames — the design input for later milestones (M-B backend contract, M-C input path).

- [ ] **Step 1: Start the capture bridge (terminal A)**

Run (PowerShell, from repo root):

```powershell
$env:CODEX_MICRO_SOCKET = "\\.\pipe\codex-micro-vhid"
$env:CODEX_MICRO_CAPTURE = "captures\2026-07-17-M-A-handshake.jsonl"
node bin/bridge.js
```

Expected: `codexdeck bridge listening on \\.\pipe\codex-micro-vhid`.

- [ ] **Step 2: Launch Codex with the shim (terminal B)**

Run (PowerShell, from repo root): `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/launch-codex.ps1`
Expected: prints the resolved exe/pipe, closes any running Codex, relaunches it.

- [ ] **Step 3: Observe GATE 1 — detection + handshake**

Within ~10 s, terminal A must show inbound RPC lines. **PASS requires:**
- an `[in/rpc] {…"method":"device.status"…}` (or compact `"m":"device.status"`) line, and
- `shim.log` (repo root) containing `node-hid patched` and `connected to bridge` — evidence
  the app opened the device.

Note: `sys.version` may not be requested. In the actual M-A run the app never sent it (only
`device.status`, ×2), yet the app went on to open the device and repeatedly push lighting —
decisive evidence the handshake succeeded. Treat `sys.version` as corroborating, not required.
If **no** inbound lines appear, that is the M-A failure signal — the app did not detect/handshake with our emulator. Stop and report; capture `shim.log` for diagnosis.

- [ ] **Step 4: Observe GATE 2 — lighting push**

Terminal A must also show at least one of:
- `[in/rpc] {…"v.oai.thstatus"…}` (per-thread lighting), and/or
- `[in/rpc] {…"v.oai.rgbcfg"…}` (keys/ambient lighting),
- accompanied by `[out/lighting] {…}` records (the emulator surfacing the model).

(Assigning agent keys to active Codex tasks in the app's Codex Micro settings makes `v.oai.thstatus` fire; note in the capture README if none were assigned.)

- [ ] **Step 5: Stop the bridge and restore the user's Codex to a clean state**

In terminal A press Ctrl+C. Then relaunch Codex normally so the user's app is no longer running with the injected shim:

```powershell
Get-Process ChatGPT -ErrorAction SilentlyContinue | ForEach-Object { $null = $_.CloseMainWindow() }
Start-Sleep 4
Get-Process ChatGPT -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$pkg = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
Start-Process (Join-Path $pkg.InstallLocation "app\ChatGPT.exe")
```

Confirm no `NODE_OPTIONS` persisted: `[Environment]::GetEnvironmentVariable('NODE_OPTIONS','User')` and `…'Machine'` must both be empty.

- [ ] **Step 6: Write the capture README and commit the artifact**

Create `captures/README.md`:

```markdown
# M-A capture — 2026-07-17

Real-frame capture from the OpenAI Codex desktop app (Windows, package
`OpenAI.Codex`) talking to the codexdeck emulator over `\\.\pipe\codex-micro-vhid`.

- `2026-07-17-M-A-handshake.jsonl` — one JSON record per line:
  `{ dir: "in"|"out", kind: "rpc"|"lighting", data, at }`.

## Gates observed
- GATE 1 (detection + handshake): device.status + sys.version — PASS/FAIL: <fill>
- GATE 2 (lighting push): v.oai.thstatus / v.oai.rgbcfg — PASS/FAIL: <fill>
- Agent keys assigned to tasks during capture: <yes/no>

These captured request/lighting shapes are the design input for M-B (backend
lighting contract) and M-C (input path).
```

Fill the PASS/FAIL and notes from Steps 3–4, then commit:

```bash
git add captures/
git commit -m "spike(M-A): captured real Codex handshake + lighting frames"
```

---

## Self-Review

**Spec coverage (M-A scope, spec §11):**
- vendored Node emulator + framing → Tasks 1–2 ✓
- named-pipe transport → Task 3 (`socket-server.js` over a pipe path; proven by `pipe.test.mjs`) ✓
- node-hid injection shim → Task 3 (`patch.cjs`/`preload.cjs`) ✓
- `launch-codex.ps1` → Task 5 ✓
- sequence: (1) shim↔emulator over a real pipe → Task 3; (2) detection + handshake → Task 6 Gate 1; (3) lighting push → Task 6 Gate 2 ✓
- output = captured real frame shapes → Task 6 artifact ✓
- no AKP03E deck in M-A ✓ (no driver/protocol-package work here)

**Placeholder scan:** No "TBD/TODO" in code steps. The only fill-in-the-blanks are in the Task 6 capture README (`<fill>` PASS/FAIL), which is empirical data the run produces — correct by design, not a plan placeholder.

**Type/name consistency:** `startBridge({socketPath,onRecord,emulatorOptions})` returns `{emulator,transport,link,records,close}` — consumed consistently in `bin/bridge.js` (`bridge.close`, `onRecord`) and `test/bridge.test.mjs` (`bridge.records`, `bridge.close`). `CaptureRecord` fields (`dir/kind/data/at`) match between `src/bridge.js`, `bin/bridge.js`, and the test's filter. Vendored names (`CodexMicroEmulator`, `Link`, `SocketServerTransport`, `Reassembler`, `Channel`, `encode`, `Method`, `REPORT_SIZE`) are used exactly as defined in the pinned upstream files.

**Environment coupling:** the pure tests (Tasks 1–4) run on any OS (pipe→`.sock` fallback); only Tasks 5–6 are Windows + real-app specific (unavoidable — that's the spike).
