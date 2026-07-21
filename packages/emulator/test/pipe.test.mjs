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
const shim = require("../../../shim/patch.cjs");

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
