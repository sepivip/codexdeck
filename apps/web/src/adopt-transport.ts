// Silent WebHID reconnect.
//
// WebHID permission is persistent PER ORIGIN: once the user grants the AKP03E to
// this page, Chrome remembers it across reloads and reboots, and
// navigator.hid.getDevices() returns the already-granted device WITHOUT a prompt
// and WITHOUT a user gesture. So on page load we can silently re-adopt the deck the
// user picked last time -- no "Connect deck" click needed ever again.
//
// The vendored WebHidTransport only exposes requestDevice() (gesture-required) and
// has a private constructor, so we build a Transport from an already-open device
// here rather than editing the vendored file. The report path mirrors the vendored
// transport exactly (sendReport(REPORT_ID, ...), inputreport events).
import type { Transport } from '@claudedeck/driver';
import { pickVendorInterface } from '@claudedeck/driver';
import { REPORT_ID } from '@claudedeck/protocol';

const AKP03E = { vendorId: 0x0300, productId: 0x3002 };

/** Wrap an already-selected HIDDevice as a Transport (no requestDevice prompt). */
function transportFor(device: HIDDevice): Transport {
  return {
    async sendReport(packet: Uint8Array): Promise<void> {
      await device.sendReport(REPORT_ID, packet as unknown as ArrayBuffer);
    },
    onInputReport(cb: (data: Uint8Array) => void): void {
      device.addEventListener('inputreport', (e) =>
        cb(new Uint8Array((e as HIDInputReportEvent).data.buffer)));
    },
    async close(): Promise<void> {
      await device.close();
    },
  };
}

/**
 * Reconnect to a previously-granted AKP03E without any prompt or gesture. Returns a
 * ready Transport, or null when the deck was never granted (first run) or isn't
 * currently plugged in -- in which case the "Connect deck" button is the fallback.
 */
export async function adoptGrantedDeck(): Promise<Transport | null> {
  if (!('hid' in navigator)) return null;
  const granted = await navigator.hid.getDevices();
  const matches = granted.filter(
    (d) => d.vendorId === AKP03E.vendorId && d.productId === AKP03E.productId,
  );
  if (matches.length === 0) return null;
  const device = pickVendorInterface(matches);
  if (!device) return null;
  if (!device.opened) await device.open();
  return transportFor(device);
}
