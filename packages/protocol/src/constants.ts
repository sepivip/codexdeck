export const REPORT_ID = 0;
export const PACKET_SIZE = 1024;        // protocol v3 payload size
export const KEY_IMAGE_PX = 60;         // 60x60 per key
export const KEY_COUNT = 6;
export const CRT = [0x43, 0x52, 0x54];   // "CRT"
export const OP_BRIGHTNESS = [0x4c, 0x49, 0x47]; // "LIG"
export const OP_CLEAR = [0x43, 0x4c, 0x45];      // "CLE"
export const OP_FLUSH = [0x53, 0x54, 0x50];      // "STP"
export const OP_IMAGE = [0x42, 0x41, 0x54];      // "BAT"
export const OP_WAKE = [0x44, 0x49, 0x53];       // "DIS"

// Input-report ids (byte 9), index 0..2 left->right. Confirmed on-device (docs/protocol.md).
export const ID_BUTTON = [0x25, 0x30, 0x31];     // 3 plain buttons (37/48/49) — confirmed
export const ID_KNOB_PRESS = [0x33, 0x35, 0x34]; // 3 knob clicks (51/53/52) — confirmed
// [CW (+1), CCW (-1)] byte-9 id per knob — confirmed on-device (CW = odd code):
export const ID_KNOB_TURN: ReadonlyArray<readonly [number, number]> = [
  [0x91, 0x90], [0x51, 0x50], [0x61, 0x60],
];
