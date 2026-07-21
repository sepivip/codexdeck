import { describe, it, expect } from 'vitest';
import { pickVendorInterface } from '../src/webhid-transport.js';

/** Minimal HIDDevice stand-in: only `.collections[].usagePage` matters here. */
const iface = (...usagePages: number[]) =>
  ({ collections: usagePages.map((usagePage) => ({ usagePage })) } as unknown as HIDDevice);

describe('pickVendorInterface', () => {
  it('selects the vendor collection (usagePage >= 0xFF00) over a keyboard decoy', () => {
    const decoy = iface(0x01);
    const vendor = iface(0xffa0);
    expect(pickVendorInterface([decoy, vendor])).toBe(vendor);
  });

  it('is order-independent (the bug was depending on enumeration order)', () => {
    const decoy = iface(0x01);
    const vendor = iface(0xffa0);
    expect(pickVendorInterface([vendor, decoy])).toBe(vendor);
  });

  it('returns the vendor interface when it is the only one', () => {
    const vendor = iface(0xffa0);
    expect(pickVendorInterface([vendor])).toBe(vendor);
  });

  it('falls back to the first device when no vendor collection is present', () => {
    const a = iface(0x01);
    const b = iface(0x0c);
    expect(pickVendorInterface([a, b])).toBe(a);
  });

  it('tolerates a device with no collections and still finds the vendor one', () => {
    const noCollections = {} as unknown as HIDDevice;
    const vendor = iface(0xffa0);
    expect(pickVendorInterface([noCollections, vendor])).toBe(vendor);
  });

  it('returns undefined for an empty list', () => {
    expect(pickVendorInterface([])).toBeUndefined();
  });
});
