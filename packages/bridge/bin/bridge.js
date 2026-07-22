#!/usr/bin/env node
// Runnable capture bridge for the M-A detection spike. Listens on the Codex Micro
// named pipe and logs every RPC line + lighting frame to the console and to a
// JSONL capture file, so the real Codex app's handshake/lighting can be recorded.
import { createWriteStream } from "node:fs";
import { startBridge } from "../src/bridge.js";
import { createWsChannelServer } from "../src/channel-ws.js";

// The virtual HID driver connects over loopback TCP (its host process runs under
// a restricted service account, so a named pipe's DACL/session isolation would
// fight us — loopback TCP does not). Set CODEX_MICRO_SOCKET to fall back to the
// old named-pipe shim transport instead.
const socketPath = process.env.CODEX_MICRO_SOCKET || null;
const driverPort = Number(process.env.CODEX_MICRO_PORT || 8360);
const captureFile = process.env.CODEX_MICRO_CAPTURE || "capture.jsonl";
const channelPort = Number(process.env.CODEXDECK_CHANNEL_PORT || 7833);

// A single append-mode stream, opened once, gives ordered writes for free (the
// OS serialises writes against one fd) and lets us flush on shutdown — unlike
// the previous per-record fire-and-forget appendFile, which raced with itself
// (on-disk order could diverge from emission order) and dropped in-flight
// writes on SIGINT.
const captureStream = createWriteStream(captureFile, { flags: "a" });
captureStream.on("error", (e) => process.stderr.write(`capture stream error: ${e.message}\n`));

const channel = createWsChannelServer({ port: channelPort });
const boundChannelPort = await channel.listen();

const bridge = await startBridge({
  ...(socketPath ? { socketPath } : { listen: { port: driverPort, host: "127.0.0.1" } }),
  channel,
  onRecord: (rec) => {
    const shown = typeof rec.data === "string" ? rec.data : JSON.stringify(rec.data);
    process.stdout.write(`[${rec.dir}/${rec.kind}] ${shown}\n`);
    captureStream.write(JSON.stringify(rec) + "\n");
  },
});

const where = socketPath ? socketPath : `127.0.0.1:${bridge.port} (tcp — virtual HID driver)`;
process.stdout.write(`codexdeck bridge listening on ${where}\n`);
process.stdout.write(`channel on ws://127.0.0.1:${boundChannelPort}\n`);
process.stdout.write(`capturing to ${captureFile}\n`);
process.stdout.write("Start (or restart) Codex; the driver connects here automatically.\n");

process.on("SIGINT", () => {
  bridge.close();
  channel.close();
  // Flush any buffered writes before exiting so the tail of the capture isn't
  // silently lost.
  captureStream.end(() => process.exit(0));
});
