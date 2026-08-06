// USB/IP server that fabricates a virtual Codex Micro USB HID device and wires
// its interrupt endpoints to a per-attach codexdeck emulator. Codex (Windows,
// v8383+) needs a real USB `VID_303A&PID_8360` HID path to detect the device;
// the usbip-win2 VHCI attaches this fabricated device so the addon's path filter
// (`vid_303a` + `pid_8360`) accepts it. Version-independent — survives Codex
// auto-updates because it satisfies the addon's criterion, not a specific build.
//
//   host->device (Codex requests): interrupt-OUT / SET_REPORT -> emulator.handleLine
//   device->host (emulator replies): emulator 'send' -> interrupt-IN reports
//   lighting/input: exposed to the caller via onAttach(emulator)
import net from "node:net";
import { EventEmitter } from "node:events";
import { CodexMicroEmulator } from "@codexdeck/emulator/emulator.js";
import { Link } from "@codexdeck/emulator/link.js";

// Loopback only: matches `usbip attach -r 127.0.0.1`, keeps the fabricated device
// off the LAN, and avoids a boot-time Windows Firewall prompt that would stall an
// unattended attach.
const HOST = "127.0.0.1";
const PORT = 3240;
const BUSID = "1-1";
const VID = 0x303a;
const PID = 0x8360;
const BCD_DEV = 0x0100;

const DEBUG = process.env.CODEXDECK_USBIP_DEBUG === "1";

// HID report descriptor: one vendor collection, report ID 6, 63-byte in/out.
const REPORT_DESCRIPTOR = Buffer.from([
  0x06, 0x00, 0xff, 0x09, 0x01, 0xa1, 0x01, 0x85, 0x06, 0x09, 0x01,
  0x15, 0x00, 0x26, 0xff, 0x00, 0x75, 0x08, 0x95, 0x3f, 0x81, 0x02,
  0x09, 0x01, 0x91, 0x02, 0xc0,
]);
const DEVICE_DESC = Buffer.from([
  0x12, 0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x40,
  VID & 0xff, VID >> 8, PID & 0xff, PID >> 8, BCD_DEV & 0xff, BCD_DEV >> 8,
  0x01, 0x02, 0x03, 0x01,
]);
const CONFIG_DESC = (() => {
  const cfg = Buffer.from([0x09, 0x02, 0x00, 0x00, 0x01, 0x01, 0x00, 0x80, 0x32]);
  const iface = Buffer.from([0x09, 0x04, 0x00, 0x00, 0x02, 0x03, 0x00, 0x00, 0x00]);
  const hid = Buffer.from([0x09, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, REPORT_DESCRIPTOR.length & 0xff, REPORT_DESCRIPTOR.length >> 8]);
  const epIn = Buffer.from([0x07, 0x05, 0x81, 0x03, 0x40, 0x00, 0x01]);
  const epOut = Buffer.from([0x07, 0x05, 0x01, 0x03, 0x40, 0x00, 0x01]);
  const c = Buffer.concat([cfg, iface, hid, epIn, epOut]);
  c.writeUInt16LE(c.length, 2);
  return c;
})();
const strD = (s: string) => {
  const b = Buffer.from(s, "utf16le");
  return Buffer.concat([Buffer.from([b.length + 2, 0x03]), b]);
};
const STRINGS: Record<number, Buffer> = {
  0: Buffer.from([0x04, 0x03, 0x09, 0x04]),
  1: strD("Work Louder"),
  2: strD("Codex Micro"),
  3: strD("codexdeck-usbip"),
};

function usbDeviceStruct() {
  const b = Buffer.alloc(0x138);
  b.write("/sys/devices/codexdeck/" + BUSID, 0, "ascii");
  b.write(BUSID, 256, "ascii");
  b.writeUInt32BE(1, 288);
  b.writeUInt32BE(1, 292);
  b.writeUInt32BE(3, 296);
  b.writeUInt16BE(VID, 300);
  b.writeUInt16BE(PID, 302);
  b.writeUInt16BE(BCD_DEV, 304);
  b.writeUInt8(1, 309);
  b.writeUInt8(1, 310);
  b.writeUInt8(1, 311);
  return b;
}

const ts = () => new Date().toISOString().slice(11, 23);
const log = (...a: unknown[]) => console.log(ts(), ...a);
const dbg = (...a: unknown[]) => { if (DEBUG) console.log(ts(), ...a); };

export interface UsbIpDeviceOptions {
  /** Called once per USB/IP IMPORT with that connection's fresh emulator. */
  onAttach: (emulator: CodexMicroEmulator) => void;
  /** Called when an imported attach drops. The emulator identifies the connection. */
  onDetach?: (emulator: CodexMicroEmulator) => void;
  /** Fired on the first host<->device activity of an attach, and on disconnect. */
  onConnected?: (connected: boolean) => void;
  /** Fired once the server is accepting connections — the moment an attach can succeed. */
  onListening?: () => void;
}

/** Start the USB/IP server. Returns a handle with close(). */
export function startUsbIpDevice(opts: UsbIpDeviceOptions): { close: () => void } {
  // At most one live attach drives the single physical deck; a new IMPORT evicts
  // the previous one (newest wins) so two Codex instances / a stale attach can't
  // fight over `current`, and an unclean reconnect never stalls behind a zombie.
  let activeSock: net.Socket | null = null;

  const server = net.createServer((sock) => {
    log("client connected", sock.remoteAddress);
    let imported = false;
    let rx = Buffer.alloc(0);
    let connected = false;

    // Per-attach emulator + a tiny transport bridging emulator frames <-> the
    // interrupt endpoints. Created eagerly (needed to answer control transfers);
    // onAttach only fires once the client actually IMPORTs (a DEVLIST-only probe
    // like `usbip list` must NOT be treated as an attach).
    const emulator = new CodexMicroEmulator({ battery: 100 });
    const pendingIn: number[] = []; // held interrupt-IN seqnums waiting for a frame

    // Device->host reports waiting for an interrupt-IN, grouped by MESSAGE.
    //
    // Codex closes and reopens its HID handle freely (its log: "Disconnecting HID
    // device" ... "Connecting with HID"), which cancels its read URBs while our
    // USB/IP attach — and therefore this emulator — stays alive. Anything the
    // device emits in that window (notably key/knob notifications from the
    // physical deck) has no reader.
    //
    // Buffering those indefinitely is what wedged the device: on reopen, Codex's
    // first read returned a STALE backlog instead of the reply to the RPC it had
    // just sent, so every call timed out, and each retry queued more junk — a
    // permanent wedge only a restart cleared. Real HID hardware doesn't hold
    // reports for a host that isn't reading, so neither do we: stale groups are
    // dropped. Dropping is MESSAGE-GRANULAR (never mid-message) because one RPC
    // reply can span several 64-byte reports.
    const STALE_MS = 2000;
    const MAX_QUEUED_FRAMES = 128;
    interface OutGroup { frames: Buffer[]; t: number; started: boolean }
    const outQueue: OutGroup[] = [];
    let building: OutGroup | null = null;

    const queuedFrames = () => outQueue.reduce((n, g) => n + g.frames.length, 0);

    /** Discard whole un-started message groups older than STALE_MS. */
    function dropStale() {
      let dropped = 0;
      while (outQueue.length && !outQueue[0].started && Date.now() - outQueue[0].t > STALE_MS) {
        dropped += outQueue.shift()!.frames.length;
      }
      if (dropped) log(`dropped ${dropped} stale device->host report(s) — host was not reading`);
    }

    /** Next report to hand to an interrupt-IN, or null if nothing deliverable. */
    function nextFrame(): Buffer | undefined {
      dropStale();
      const g = outQueue[0];
      if (!g) return undefined;
      g.started = true; // never drop a partially delivered message
      const f = g.frames.shift();
      if (!g.frames.length) outQueue.shift();
      return f;
    }

    const transport = new EventEmitter() as EventEmitter & { write: (buf: Buffer) => void };
    transport.write = (buf: Buffer) => {
      if (!building) building = { frames: [], t: Date.now(), started: false };
      building.frames.push(buf);
      // Every emulator message is newline-terminated, so a report whose payload
      // ends in "\n" closes the group.
      const len = buf[2];
      if (len > 0 && buf[3 + len - 1] === 0x0a) {
        outQueue.push(building);
        building = null;
      }
      dbg(`  OUT frame ${buf.length}b ch=${buf[1]} len=${len} (queued=${queuedFrames()}, pendingIn=${pendingIn.length})`);

      while (pendingIn.length) {
        const f = nextFrame();
        if (!f) break;
        retSubmit(pendingIn.shift()!, 0, f);
      }

      // Backstop so a pathological burst can't grow without bound.
      while (queuedFrames() > MAX_QUEUED_FRAMES && outQueue.length > 1 && !outQueue[0].started) {
        const g = outQueue.shift()!;
        log(`dropped ${g.frames.length} report(s) — device->host queue over ${MAX_QUEUED_FRAMES}`);
      }
    };
    const link = new Link(emulator, transport);

    // Always-on RPC trace: when Codex reports "Request timed out", this line is
    // the difference between knowing and guessing.
    //
    // It also gives us a wedge detector. A healthy Codex polls `device.status`
    // every 60s. A wedged one never gets that far: it retries `v.oai.rgbcfg`,
    // times out after 10s, logs "Codex Micro control-plane initialization
    // failed", closes the HID handle and starts over — forever, until something
    // resets the link. So "Codex is clearly talking to us, but we have not seen a
    // device.status heartbeat in minutes" is an unambiguous stuck control plane.
    // Dropping the socket makes the VHCI reconnect with a fresh emulator, which
    // is exactly the manual restart that has cleared this every time.
    const HEARTBEAT_GRACE_MS = 240_000; // heartbeat is 60s; allow 4 missed
    let lastInboundAt = 0;
    let lastHeartbeatAt = 0;
    emulator.on("request", (r: { id?: number | string; method?: string }) => {
      log(`RPC <- ${r.method} id=${r.id}`);
      if (r.method === "device.status") lastHeartbeatAt = Date.now();
    });
    const wedgeTimer = setInterval(() => {
      if (!imported) return;
      const now = Date.now();
      const talking = now - lastInboundAt < HEARTBEAT_GRACE_MS;
      const beating = now - lastHeartbeatAt < HEARTBEAT_GRACE_MS;
      // Codex closed / idle => not talking at all => nothing to heal.
      if (talking && !beating) {
        log(
          `control plane stuck: Codex is sending RPCs but no device.status for ` +
            `${Math.round((now - lastHeartbeatAt) / 1000)}s — resetting the link`,
        );
        sock.destroy(); // VHCI reconnects; a fresh emulator clears the state
      }
    }, 60_000);

    const markConnected = (v: boolean) => {
      if (connected !== v) {
        connected = v;
        opts.onConnected?.(v);
        log("codex", v ? "CONNECTED" : "disconnected");
      }
    };

    function retSubmit(seqnum: number, status: number, data?: Buffer) {
      const h = Buffer.alloc(48);
      h.writeUInt32BE(0x00000003, 0);
      h.writeUInt32BE(seqnum, 4);
      h.writeInt32BE(status, 20);
      h.writeUInt32BE(data ? data.length : 0, 24);
      sock.write(data && data.length ? Buffer.concat([h, data]) : h);
    }
    const inbound = (frame: Buffer) => {
      lastInboundAt = Date.now();
      markConnected(true);
      transport.emit("report", frame);
    };

    sock.on("data", (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      for (;;) {
        if (!imported) {
          if (rx.length < 8) return;
          const code = rx.readUInt16BE(2);
          if (code === 0x8005) {
            rx = rx.subarray(8);
            const h = Buffer.alloc(8);
            h.writeUInt16BE(0x0111, 0);
            h.writeUInt16BE(0x0005, 2);
            const nd = Buffer.alloc(4);
            nd.writeUInt32BE(1, 0);
            sock.write(Buffer.concat([h, nd, usbDeviceStruct(), Buffer.from([0x03, 0x00, 0x00, 0x00])]));
            log("-> DEVLIST");
            continue;
          } else if (code === 0x8003) {
            if (rx.length < 40) return;
            const busid = rx.subarray(8, 40).toString("ascii").replace(/\0.*$/, "");
            rx = rx.subarray(40);
            const h = Buffer.alloc(8);
            h.writeUInt16BE(0x0111, 0);
            h.writeUInt16BE(0x0003, 2);
            h.writeUInt32BE(busid === BUSID ? 0 : 1, 4);
            if (busid === BUSID) {
              // Newest attach wins: evict any prior live attach.
              if (activeSock && activeSock !== sock && !activeSock.destroyed) {
                log("evicting previous attach (newest wins)");
                activeSock.destroy();
              }
              activeSock = sock;
              sock.write(Buffer.concat([h, usbDeviceStruct()]));
              imported = true;
              lastHeartbeatAt = Date.now(); // grace period for a fresh attach
              opts.onAttach(emulator);
              log("-> IMPORT ok — URB mode");
            } else sock.write(h);
            continue;
          } else {
            log("unknown op 0x" + code.toString(16));
            sock.destroy();
            return;
          }
        } else {
          if (rx.length < 48) return;
          const command = rx.readUInt32BE(0);
          const seqnum = rx.readUInt32BE(4);
          const direction = rx.readUInt32BE(12);
          const ep = rx.readUInt32BE(16);
          if (command === 0x00000001) {
            const bufLen = rx.readUInt32BE(0x18);
            const setup = rx.subarray(0x28, 0x30);
            const outLen = direction === 0 ? bufLen : 0;
            if (rx.length < 48 + outLen) return;
            const payload = rx.subarray(48, 48 + outLen);
            rx = rx.subarray(48 + outLen);
            onSubmit(seqnum, direction, ep, setup, Buffer.from(payload));
            continue;
          } else if (command === 0x00000002) {
            // CMD_UNLINK: cancel a previously-submitted URB. The victim seqnum is
            // at offset 20 (right after the 20-byte base header). If it's a held
            // interrupt-IN, drop it so a later frame isn't delivered to a dead URB
            // (which the client discards -> silently lost input) and so stale
            // seqnums don't accumulate over a long attach.
            const victim = rx.readUInt32BE(20);
            rx = rx.subarray(48);
            const idx = pendingIn.indexOf(victim);
            if (idx >= 0) pendingIn.splice(idx, 1);
            const r = Buffer.alloc(48);
            r.writeUInt32BE(0x00000004, 0); // RET_UNLINK
            r.writeUInt32BE(seqnum, 4);
            r.writeInt32BE(idx >= 0 ? -104 : 0, 20); // -ECONNRESET if we cancelled a held URB
            sock.write(r);
            continue;
          } else {
            rx = rx.subarray(48);
            continue;
          }
        }
      }
    });

    function onSubmit(seqnum: number, direction: number, ep: number, setup: Buffer, payload: Buffer) {
      if (ep === 0) {
        const bmReq = setup[0];
        const bReq = setup[1];
        const wValue = setup.readUInt16LE(2);
        const wLength = setup.readUInt16LE(6);
        if (bmReq === 0x80 && bReq === 0x06) {
          const t = wValue >> 8;
          const i = wValue & 0xff;
          const d = t === 1 ? DEVICE_DESC : t === 2 ? CONFIG_DESC : t === 3 ? STRINGS[i] : null;
          return retSubmit(seqnum, 0, d ? d.subarray(0, Math.min(d.length, wLength)) : Buffer.alloc(0));
        }
        if (bmReq === 0x81 && bReq === 0x06 && (wValue >> 8) === 0x22)
          return retSubmit(seqnum, 0, REPORT_DESCRIPTOR.subarray(0, Math.min(REPORT_DESCRIPTOR.length, wLength)));
        // HID SET_REPORT (host->device output report over control): feed emulator.
        if (bmReq === 0x21 && bReq === 0x09) {
          if (payload.length) inbound(payload);
          return retSubmit(seqnum, 0, Buffer.alloc(0));
        }
        return retSubmit(seqnum, 0, Buffer.alloc(0)); // ack SET_CONFIGURATION/SET_IDLE/etc
      }
      if (direction === 1) {
        // interrupt IN: give a queued frame or hold the seqnum.
        const f = nextFrame();
        if (f) {
          dbg(`  IN seq=${seqnum} deliver queued (queued=${queuedFrames()})`);
          retSubmit(seqnum, 0, f);
        } else {
          pendingIn.push(seqnum);
          dbg(`  IN seq=${seqnum} held (pending=${pendingIn.length})`);
        }
      } else {
        // interrupt OUT: a Codex request frame.
        if (payload.length) inbound(payload);
        retSubmit(seqnum, 0, Buffer.alloc(0));
      }
    }

    sock.on("close", () => {
      clearInterval(wedgeTimer);
      markConnected(false);
      link.dispose();
      if (activeSock === sock) activeSock = null;
      if (imported) opts.onDetach?.(emulator);
      log("client closed");
    });
    sock.on("error", (e) => log("sock error", e.message));
  });

  // A stale/second instance already owns 3240: exit cleanly so the launcher's
  // single-instance mutex + backoff win instead of an unhandled crash at boot.
  server.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EADDRINUSE") {
      log(`port ${PORT} busy — another host instance is running; exiting cleanly`);
      process.exit(0);
    }
    log("server error", e.message);
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    log(`USB/IP server listening ${HOST}:${PORT}, busid ${BUSID} (VID_303A/PID_8360) + emulator`);
    opts.onListening?.();
  });
  return { close: () => server.close() };
}
