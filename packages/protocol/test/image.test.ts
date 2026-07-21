import { describe, it, expect } from 'vitest';
import { encodeKeyImagePackets, PACKET_SIZE, buildFlush } from '../src/index.js';

describe('encodeKeyImagePackets', () => {
  it('every packet is exactly PACKET_SIZE bytes', () => {
    const jpeg = new Uint8Array(3000).fill(0xab);
    for (const p of encodeKeyImagePackets(0, jpeg)) expect(p.length).toBe(PACKET_SIZE);
  });

  it('ends with a flush packet', () => {
    const jpeg = new Uint8Array(10).fill(1);
    const packets = encodeKeyImagePackets(0, jpeg);
    expect([...packets.at(-1)!]).toEqual([...buildFlush()]);
  });

  it('header packet carries no JPEG; data packets reassemble to the original jpeg', () => {
    const jpeg = Uint8Array.from({ length: 2500 }, (_, i) => i % 256);
    const packets = encodeKeyImagePackets(0, jpeg);
    const data = packets.slice(1, -1); // drop header packet and flush packet
    const out: number[] = [];
    data.forEach((p) => out.push(...p));
    expect(out.slice(0, jpeg.length)).toEqual([...jpeg]);
  });

  it('header packet contains only the BAT header (no JPEG bytes)', () => {
    const jpeg = new Uint8Array(2500).fill(0xab);
    const [header] = encodeKeyImagePackets(0, jpeg);
    expect([...header.slice(13)].every((b) => b === 0)).toBe(true);
  });
});
