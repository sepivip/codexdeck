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
