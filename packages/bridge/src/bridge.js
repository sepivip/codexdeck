import { CodexMicroEmulator } from "@codexdeck/emulator/emulator.js";
import { Link } from "@codexdeck/emulator/link.js";
import { SocketServerTransport } from "@codexdeck/emulator/transports/socket-server.js";
import { Reassembler, Channel } from "@codexdeck/emulator/framing.js";

/**
 * @typedef {{ dir: "in"|"out", kind: "rpc"|"lighting"|"error", data: string|object, at: number }} CaptureRecord
 */

/**
 * Wire an emulator to a named-pipe server transport and record every RPC line in
 * both directions plus lighting frames, so the real Codex app's handshake and
 * lighting can be captured. Transport-agnostic beyond the pipe path.
 *
 * @param {object} opts
 * @param {string} [opts.socketPath]            pipe path (win32: \\.\pipe\name) or .sock (shim/tests)
 * @param {{port:number, host?:string}} [opts.listen]  loopback TCP spec the virtual HID driver connects to
 * @param {(rec: CaptureRecord) => void} [opts.onRecord]
 * @param {object} [opts.emulatorOptions]       forwarded to CodexMicroEmulator
 * @param {object} [opts.channel]               Channel (spec §4) to broadcast lighting/codex state on; additive, no-op if omitted
 * @returns {Promise<{emulator: CodexMicroEmulator, transport: SocketServerTransport, link: Link, records: CaptureRecord[], port: number, close: () => void}>}
 */
export async function startBridge({ socketPath, listen, onRecord, emulatorOptions, channel } = {}) {
  if (!socketPath && !listen) throw new Error("startBridge: socketPath or listen is required");

  const emulator = new CodexMicroEmulator(emulatorOptions);
  const transport = new SocketServerTransport(listen ?? socketPath);
  /** @type {CaptureRecord[]} */
  const records = [];

  const record = (dir, kind, data) => {
    const rec = { dir, kind, data, at: Date.now() };
    records.push(rec);
    if (onRecord) onRecord(rec);
  };

  // Capture inbound RPC lines (host -> device): the real handshake shapes.
  // Reassignable (not const): reset to a fresh instance on every new
  // connection (see the "open" handler below), so a partial frame left by a
  // dropped client can't poison later requests.
  let reasm = new Reassembler();
  transport.on("report", (buf) => {
    for (const { channel, message } of reasm.push(buf)) {
      if (channel === Channel.RPC) record("in", "rpc", message);
    }
  });
  // Capture transport-level errors (e.g. ECONNRESET/EPIPE on abrupt disconnects)
  // instead of leaving them unhandled: EventEmitter throws on an "error" event
  // with no listener, which would otherwise crash the bridge mid-capture.
  transport.on("error", (err) => record("in", "error", err.message));
  // Capture outbound RPC lines (device -> host).
  emulator.on("send", (line) => record("out", "rpc", line.replace(/\n$/, "")));
  // Capture lighting model changes the host pushes.
  emulator.on("lighting", (model) => record("out", "lighting", model));

  // Broadcast lighting + Codex-attached state to the deck page(s) (Channel, spec §4),
  // AND remember the latest so a page that connects mid-session (e.g. after a reload)
  // is synced immediately rather than sitting on stale/"unknown" state until the next
  // transition — which may never come while Codex is idle.
  if (channel) {
    let codexConnected = false;
    /** @type {object|null} */ let lastLighting = null;

    emulator.on("lighting", (model) => {
      lastLighting = { type: "lighting", slots: model.slots, keys: model.keys, ambient: model.ambient };
      channel.broadcast(lastLighting);
    });
    transport.on("open", () => {
      codexConnected = true;
      channel.broadcast({ type: "codex", connected: true });
    });
    transport.on("client-close", () => {
      // "Newest connection wins": when Codex crashes and reconnects, the transport
      // destroys the old socket and emits "open" synchronously, but the OLD socket's
      // "close" (this event) fires a tick later. Treat it as a real disconnect only
      // when no client is currently active — otherwise a fast crash+reconnect would
      // wrongly mark Codex detached for the rest of the process, and every page that
      // later connects via onConnect would be told "detached" while the deck is live.
      if (transport.client !== null) return;
      codexConnected = false;
      lastLighting = null; // don't replay pre-disconnect colours to a page that connects later
      channel.broadcast({ type: "codex", connected: false });
    });

    // Sync current state to each newly-connected page.
    channel.onConnect?.((send) => {
      send({ type: "codex", connected: codexConnected });
      if (lastLighting) send(lastLighting);
    });
  }

  const link = new Link(emulator, transport);

  // SocketServerTransport is built for reconnects (newest connection evicts
  // the previous) and resets its own byte buffer per connection, but the
  // character-level Reassemblers above and inside Link are otherwise created
  // once and persist. If the app disconnects mid-message (a `thstatus` frame
  // spans 5+ reports, so this is the common case), the leftover partial JSON
  // poisons the buffer: brace depth never returns to 0, every later request
  // is swallowed, and the emulator answers nothing. Reset both reassemblers
  // on every new connection ("open" fires once per client, including the
  // first).
  transport.on("open", () => {
    reasm = new Reassembler();
    link.reassembler = new Reassembler();
  });

  const port = await transport.listen();

  return { emulator, transport, link, records, port, close: () => transport.close() };
}
