#!/usr/bin/env node
// Runnable capture bridge for the M-A detection spike. Listens on the Codex Micro
// named pipe and logs every RPC line + lighting frame to the console and to a
// JSONL capture file, so the real Codex app's handshake/lighting can be recorded.
import { createWriteStream } from "node:fs";
import { startBridge } from "../src/bridge.js";
import { createWsChannelServer } from "../src/channel-ws.js";

const socketPath = process.env.CODEX_MICRO_SOCKET || "\\\\.\\pipe\\codex-micro-vhid";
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
  socketPath,
  channel,
  onRecord: (rec) => {
    const shown = typeof rec.data === "string" ? rec.data : JSON.stringify(rec.data);
    process.stdout.write(`[${rec.dir}/${rec.kind}] ${shown}\n`);
    captureStream.write(JSON.stringify(rec) + "\n");
  },
});

process.stdout.write(`codexdeck bridge listening on ${socketPath}\n`);
process.stdout.write(`channel on ws://127.0.0.1:${boundChannelPort}\n`);
process.stdout.write(`capturing to ${captureFile}\n`);
process.stdout.write("Now run scripts/launch-codex.ps1 in another terminal.\n");

process.on("SIGINT", () => {
  bridge.close();
  channel.close();
  // Flush any buffered writes before exiting so the tail of the capture isn't
  // silently lost.
  captureStream.end(() => process.exit(0));
});
