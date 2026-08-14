// WebHID types travel with the file, not with the consumer's tsconfig: this
// module is re-exported from the package barrel, so the Node host compiles it
// too even though it only ever uses NodeHidTransport. Without this the host's
// program has no HIDDevice and every reference here cascades into implicit any.
/// <reference types="w3c-web-hid" />
import type { Transport } from './transport.js';
import { REPORT_ID } from '@claudedeck/protocol';

/**
 * Pick the writable VENDOR interface from the set `requestDevice` returned.
 *
 * The AKP03E enumerates as several HID interfaces. Only the vendor collection
 * (usagePage >= 0xFF00 — it's 0xFFA0 here) accepts our output reports. The
 * keyboard "decoy" interface (MI_01, usagePage 0x01) opens fine but REJECTS
 * `sendReport` with "NotAllowedError: Failed to write the report". The array's
 * order is NOT stable across re-plug, so we must select the vendor interface
 * explicitly rather than trusting `devices[0]`. Falls back to the first device
 * if none advertises a vendor collection (so a single-interface device still
 * connects).
 */
export function pickVendorInterface(devices: HIDDevice[]): HIDDevice | undefined {
  return (
    devices.find((d) => d.collections?.some((c) => (c.usagePage ?? 0) >= 0xff00)) ??
    devices[0]
  );
}

export class WebHidTransport implements Transport {
  private constructor(private device: HIDDevice) {}

  static async open(): Promise<WebHidTransport> {
    const devices = await navigator.hid.requestDevice({
      filters: [{ vendorId: 0x0300, productId: 0x3002 }],
    });
    const device = pickVendorInterface(devices);
    if (!device) throw new Error('no AKP03E selected');
    // Visibility into which interface we picked — the decoy-vs-vendor choice is
    // the whole ballgame for "Failed to write the report".
    try {
      const pages = device.collections
        ?.map((c) => `0x${(c.usagePage ?? 0).toString(16)}`)
        .join(', ');
      console.info(
        `[claudedeck] AKP03E: ${devices.length} interface(s); using usagePage(s) ${pages}`,
      );
    } catch {
      /* logging is best-effort */
    }
    if (!device.opened) await device.open();
    return new WebHidTransport(device);
  }

  async sendReport(packet: Uint8Array): Promise<void> {
    await this.device.sendReport(REPORT_ID, packet as unknown as ArrayBuffer);
  }

  onInputReport(cb: (data: Uint8Array) => void): void {
    this.device.addEventListener('inputreport', (e) =>
      cb(new Uint8Array((e as HIDInputReportEvent).data.buffer)));
  }

  async close(): Promise<void> { await this.device.close(); }
}
