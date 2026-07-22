// The capture bridge records the inbound handshake and answers over a real pipe.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";

import { startBridge } from "../src/bridge.js";
import { createWsChannelServer } from "../src/channel-ws.js";
import { encode, Reassembler, Channel, REPORT_SIZE } from "@codexdeck/emulator/framing.js";
import { Method } from "@codexdeck/emulator/protocol.js";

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

test("bridge answers over loopback TCP (the virtual HID driver's channel)", async (t) => {
  // The virtual HID driver connects over 127.0.0.1 TCP, not a pipe. Prove the
  // same 64-byte-frame handshake works on a TCP listener bound to an ephemeral
  // port, and that the bound port is surfaced for the driver to reach.
  const bridge = await startBridge({ listen: { port: 0, host: "127.0.0.1" }, emulatorOptions: { battery: 55 } });
  assert.ok(bridge.port > 0, "startBridge should surface the bound TCP port");

  const client = net.createConnection(bridge.port, "127.0.0.1");
  t.after(() => { client.destroy(); bridge.close(); });
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });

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

  for (const report of encode(JSON.stringify({ method: Method.DEVICE_STATUS, id: 5 }), Channel.RPC)) {
    client.write(report);
  }

  const res = await Promise.race([
    responded,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out: no TCP answer")), 1000)),
  ]);
  assert.equal(res.id, 5);
  assert.equal(res.result.battery, 55);
});

test("bridge resets framing state across reconnects (a partial frame must not poison later requests)", async (t) => {
  const socketPath = tmpPipe();
  const bridge = await startBridge({ socketPath, emulatorOptions: { battery: 7 } });
  let client2;
  // Register cleanup up front (via t.after) rather than at the end of the
  // function body: if the assertion below fails/times out, the server and
  // sockets must still be torn down, or they keep the event loop alive and
  // hang `node --test` instead of just failing this one test.
  t.after(() => {
    client2?.destroy();
    bridge.close();
  });

  // First connection: send a PARTIAL JSON object (unterminated string, so brace
  // depth never returns to 0), then disconnect mid-message. This mirrors the
  // common real-world case: a multi-report `thstatus` frame cut short by the
  // app restarting.
  const client1 = net.createConnection(socketPath);
  await new Promise((resolve, reject) => {
    client1.once("connect", resolve);
    client1.once("error", reject);
  });

  const full = JSON.stringify({ method: Method.DEVICE_STATUS, id: 1, params: { note: "x".repeat(120) } });
  const truncated = full.slice(0, full.length - 10); // cuts into the string body; never closes
  for (const report of encode(truncated, Channel.RPC)) {
    client1.write(report);
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  client1.destroy();
  await new Promise((resolve) => setTimeout(resolve, 50));

  // Reconnect. SocketServerTransport treats this as a brand-new client and
  // emits "open" — the bridge must reset its Reassemblers here, or the
  // leftover partial JSON from client1 leaves brace-depth > 0 forever and
  // every subsequent request is silently swallowed.
  client2 = net.createConnection(socketPath);
  await new Promise((resolve, reject) => {
    client2.once("connect", resolve);
    client2.once("error", reject);
  });

  const reasm = new Reassembler();
  let rx = Buffer.alloc(0);
  const responded = new Promise((resolve) => {
    client2.on("data", (chunk) => {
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

  for (const report of encode(JSON.stringify({ method: Method.DEVICE_STATUS, id: 42 }), Channel.RPC)) {
    client2.write(report);
  }

  const res = await Promise.race([
    responded,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("timed out: device.status after reconnect was not answered")), 1000),
    ),
  ]);
  assert.equal(res.id, 42);
  assert.equal(res.result.battery, 7);
});

test("bridge records transport errors instead of crashing", async () => {
  const socketPath = tmpPipe();
  const bridge = await startBridge({ socketPath });

  // Node's EventEmitter throws on an "error" event with zero listeners, so if
  // startBridge failed to attach one this emit would crash the test process
  // instead of merely failing an assertion.
  bridge.transport.emit("error", new Error("boom"));

  const errors = bridge.records.filter((r) => r.kind === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].dir, "in");
  assert.equal(errors[0].data, "boom");

  bridge.close();
});

test("a page connecting mid-session is synced to current codex + lighting state", async (t) => {
  // Reproduces the real bug: the deck page reloaded WHILE Codex was already
  // attached showed "codex: unknown" and a dark deck forever, because the bridge
  // only announced state on transitions. A newly-connected client must get the
  // current state immediately.
  const socketPath = tmpPipe();
  const channel = createWsChannelServer({ port: 0 });
  const port = await channel.listen();
  const bridge = await startBridge({ socketPath, channel });
  let ws;
  t.after(() => {
    ws?.close();
    bridge.close();
    return channel.close();
  });

  // Codex attaches and pushes one lighting frame BEFORE any page is connected.
  bridge.transport.emit("open");
  bridge.emulator.emit("lighting", {
    slots: [{ id: 0, c: 0x00ff4c, b: 1, e: 1, s: 0, sk: 0, sa: 0 }],
    keys: null,
    ambient: null,
  });

  // Now a fresh deck page connects — it must be told the current state with no
  // new transition. Attach the message listener synchronously at construction (the
  // way the browser Channel client does): the server sends on connect, so a listener
  // attached only after awaiting "open" would miss those messages.
  ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const msgs = [];
  const gotBoth = new Promise((resolve, reject) => {
    ws.on("message", (d) => {
      msgs.push(JSON.parse(d.toString()));
      if (msgs.some((m) => m.type === "codex") && msgs.some((m) => m.type === "lighting")) resolve();
    });
    ws.on("error", reject);
  });
  await Promise.race([
    gotBoth,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("timed out: new client never received current state")), 2000),
    ),
  ]);

  const codex = msgs.find((m) => m.type === "codex");
  const lighting = msgs.find((m) => m.type === "lighting");
  assert.equal(codex.connected, true, "new client should learn Codex is attached");
  assert.equal(lighting.slots[0].c, 0x00ff4c, "new client should receive the last lighting frame");
});

test("a fast Codex reconnect does not get marked detached by the stale client-close", async (t) => {
  // "Newest connection wins": the transport destroys the old socket and emits "open"
  // synchronously, but the old socket's "close" (client-close) fires a tick later,
  // WHILE a new connection is already active (transport.client != null). That stale
  // close must NOT flip codexConnected to false.
  const socketPath = tmpPipe();
  const channel = createWsChannelServer({ port: 0 });
  const port = await channel.listen();
  const bridge = await startBridge({ socketPath, channel });
  let ws;
  t.after(() => { ws?.close(); bridge.close(); return channel.close(); });

  bridge.transport.emit("open"); // Codex attaches
  bridge.emulator.emit("lighting", {
    slots: [{ id: 0, c: 0x304ffe, b: 1, e: 1, s: 0, sk: 0, sa: 0 }], keys: null, ambient: null,
  });
  bridge.transport.client = { destroy() {} }; // a NEW connection is active (newest-wins)
  bridge.transport.emit("client-close");      // stale close from the evicted old socket

  ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: "http://localhost:5183" });
  const codex = await Promise.race([
    new Promise((resolve) => {
      ws.on("message", (d) => {
        const m = JSON.parse(d.toString());
        if (m.type === "codex") resolve(m);
      });
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("no codex state")), 1000)),
  ]);
  assert.equal(codex.connected, true, "stale client-close must not mark a live Codex detached");
});

test("a genuine Codex disconnect clears codexConnected and stale lighting", async (t) => {
  const socketPath = tmpPipe();
  const channel = createWsChannelServer({ port: 0 });
  const port = await channel.listen();
  const bridge = await startBridge({ socketPath, channel });
  let ws;
  t.after(() => { ws?.close(); bridge.close(); return channel.close(); });

  bridge.transport.emit("open");
  bridge.emulator.emit("lighting", {
    slots: [{ id: 0, c: 0x00ff4c, b: 1, e: 1, s: 0, sk: 0, sa: 0 }], keys: null, ambient: null,
  });
  bridge.transport.client = null;        // no active connection — a real disconnect
  bridge.transport.emit("client-close");

  ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: "http://localhost:5183" });
  const msgs = [];
  await new Promise((resolve, reject) => {
    ws.on("message", (d) => {
      msgs.push(JSON.parse(d.toString()));
      if (msgs.some((m) => m.type === "codex")) resolve();
    });
    ws.on("error", reject);
  });
  const codex = msgs.find((m) => m.type === "codex");
  assert.equal(codex.connected, false, "a real disconnect must report detached");
  assert.equal(
    msgs.some((m) => m.type === "lighting"), false,
    "stale pre-disconnect lighting must not be replayed to a later page",
  );
});
