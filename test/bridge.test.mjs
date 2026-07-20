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
