import HID from "node-hid";
import type { Transport } from "@claudedeck/driver";
import { REPORT_ID } from "@claudedeck/protocol";

const VENDOR_ID = 0x0300;
const PRODUCT_ID = 0x3002;

/**
 * node-hid implementation of the driver Transport — the headless twin of
 * WebHidTransport. The AKP03E enumerates several HID interfaces; only the
 * vendor collection (usagePage >= 0xFF00, it's 0xFFA0) accepts our output
 * reports, so we select it explicitly (the array order isn't stable).
 */
export class NodeHidTransport implements Transport {
  private errorHandler: (() => void) | null = null;

  private constructor(private device: HID.HID) {}

  static open(): NodeHidTransport {
    const matches = HID.devices().filter(
      (d) => d.vendorId === VENDOR_ID && d.productId === PRODUCT_ID,
    );
    const pick = matches.find((d) => (d.usagePage ?? 0) >= 0xff00) ?? matches[0];
    if (!pick?.path) throw new Error("AKP03E not found (is it plugged in? is a browser tab holding it?)");
    return new NodeHidTransport(new HID.HID(pick.path));
  }

  async sendReport(packet: Uint8Array): Promise<void> {
    // node-hid's write() takes the report ID as the FIRST array byte (unlike
    // WebHID's separate reportId arg). REPORT_ID is 0 (unnumbered reports).
    const out = Buffer.allocUnsafe(packet.length + 1);
    out[0] = REPORT_ID;
    Buffer.from(packet.buffer, packet.byteOffset, packet.byteLength).copy(out, 1);
    this.device.write(out);
  }

  onInputReport(cb: (data: Uint8Array) => void): void {
    this.device.on("data", (buf: Buffer) => cb(new Uint8Array(buf)));
    // A device 'error' (unplug / re-enumerate) means this handle is dead. Surface
    // it so the host can drop and re-acquire the deck instead of going silently
    // dark — node-hid never reopens a handle on its own.
    this.device.on("error", () => this.errorHandler?.());
  }

  /** Register a callback fired when the HID handle dies (unplug/re-enumerate). */
  onError(cb: () => void): void {
    this.errorHandler = cb;
  }

  async close(): Promise<void> {
    try {
      this.device.close();
    } catch {
      /* handle already closed / dead */
    }
  }
}
