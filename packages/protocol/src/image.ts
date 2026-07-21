import { PACKET_SIZE } from './constants.js';
import { buildImageHeader, buildFlush } from './commands.js';

export function encodeKeyImagePackets(keyIndex: number, jpeg: Uint8Array): Uint8Array[] {
  const packets: Uint8Array[] = [];

  // 1. Header report: the BAT header only (zero-padded). JPEG data starts in the next report.
  packets.push(buildImageHeader(keyIndex, jpeg.length));

  // 2. Data reports: up to PACKET_SIZE raw JPEG bytes each, zero-padded.
  let offset = 0;
  while (offset < jpeg.length) {
    const chunk = jpeg.subarray(offset, offset + PACKET_SIZE);
    const pkt = new Uint8Array(PACKET_SIZE);
    pkt.set(chunk, 0);
    packets.push(pkt);
    offset += chunk.length;
  }

  // 3. Flush/commit.
  packets.push(buildFlush());
  return packets;
}
