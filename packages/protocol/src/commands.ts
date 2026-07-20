import { PACKET_SIZE, CRT, OP_BRIGHTNESS, KEY_COUNT, OP_CLEAR, OP_FLUSH, OP_IMAGE, OP_WAKE } from './constants.js';

/** Allocate a zero-padded packet and write the CRT header + opcode at offset 0. */
function packet(opcode: number[], ...tail: number[]): Uint8Array {
  const pkt = new Uint8Array(PACKET_SIZE);
  pkt.set([...CRT, 0x00, 0x00, ...opcode, ...tail], 0);
  return pkt;
}

function assertKey(i: number): void {
  if (!Number.isInteger(i) || i < 0 || i >= KEY_COUNT) {
    throw new RangeError(`keyIndex must be 0..${KEY_COUNT - 1}, got ${i}`);
  }
}

export function buildBrightness(level: number): Uint8Array {
  if (!Number.isInteger(level) || level < 0 || level > 100) {
    throw new RangeError(`brightness must be 0..100, got ${level}`);
  }
  return packet(OP_BRIGHTNESS, 0x00, 0x00, level); // CRT 00 00 LIG 00 00 <level> (level at index 10)
}

export function buildClearKey(keyIndex: number): Uint8Array {
  assertKey(keyIndex);
  return packet(OP_CLEAR, 0x00, 0x00, 0x00, keyIndex + 1); // CLE 00 00 00 <key+1> (key at index 11, 1-based)
}

export function buildClearAll(): Uint8Array {
  return packet(OP_CLEAR, 0x00, 0x00, 0x00, 0xff); // 0xFF = all keys
}

export function buildFlush(): Uint8Array {
  return packet(OP_FLUSH);
}

export function buildWake(): Uint8Array {
  return packet(OP_WAKE);
}

export function buildImageHeader(keyIndex: number, jpegLength: number): Uint8Array {
  assertKey(keyIndex);
  if (jpegLength < 0 || jpegLength > 0xffff) {
    throw new RangeError(`jpegLength must fit in 2 bytes, got ${jpegLength}`);
  }
  const hi = (jpegLength >> 8) & 0xff;
  const lo = jpegLength & 0xff;
  // CRT 00 00 BAT 00 00 <len_hi> <len_lo> <key+1>
  return packet(OP_IMAGE, 0x00, 0x00, hi, lo, keyIndex + 1);
}
