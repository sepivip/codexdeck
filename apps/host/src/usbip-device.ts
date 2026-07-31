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
    const outQueue: Buffer[] = []; // device->host frames waiting for an interrupt-IN
    const pendingIn: number[] = []; // held interrupt-IN seqnums waiting for a frame
    const transport = new EventEmitter() as EventEmitter & { write: (buf: Buffer) => void };
    transport.write = (buf: Buffer) => {
      dbg(`  OUT frame ${buf.length}b ch=${buf[1]} len=${buf[2]} -> ${pendingIn.length ? "deliver" : "queue"} (q=${outQueue.length})`);
      if (pendingIn.length) retSubmit(pendingIn.shift()!, 0, buf);
      else outQueue.push(buf);
    };
    const link = new Link(emulator, transport);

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
        if (outQueue.length) {
          dbg(`  IN seq=${seqnum} deliver queued (q=${outQueue.length - 1})`);
          retSubmit(seqnum, 0, outQueue.shift());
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
