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

test("onConnect fires per new client with a client-scoped send", async () => {
  const server = createWsChannelServer({ port: 0 });
  const port = await server.listen();

  server.onConnect((send) => send({ type: "codex", connected: true }));

  // Attach the message listener synchronously at construction (before "open"), the
  // same way the browser Channel client does — the server sends on connect, so a
  // listener attached only after awaiting "open" would miss it.
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  const first = await new Promise((resolve, reject) => {
    client.on("message", (d) => resolve(JSON.parse(d.toString())));
    client.on("error", reject);
  });
  assert.deepEqual(first, { type: "codex", connected: true });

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
