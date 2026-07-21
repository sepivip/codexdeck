import { KEY_COUNT, ID_BUTTON, ID_KNOB_PRESS, ID_KNOB_TURN } from './constants.js';

export type DeckInput =
  | { kind: 'key';       index: number; pressed: boolean }
  | { kind: 'button';    index: number; pressed: boolean }
  | { kind: 'knobPress'; index: number; pressed: boolean }
  | { kind: 'knobTurn';  index: number; delta: -1 | 1 };

const ACK = [0x41, 0x43, 0x4b];
const ID_OFFSET = 9;
const STATE_OFFSET = 10;

export function parseInputReport(data: Uint8Array): DeckInput | null {
  if (data[0] !== ACK[0] || data[1] !== ACK[1] || data[2] !== ACK[2]) return null;
  const id = data[ID_OFFSET];
  if (id === undefined) return null;
  const pressed = data[STATE_OFFSET] !== 0;

  if (id >= 1 && id <= KEY_COUNT) return { kind: 'key', index: id - 1, pressed };

  const b = ID_BUTTON.indexOf(id);
  if (b !== -1) return { kind: 'button', index: b, pressed };

  const kp = ID_KNOB_PRESS.indexOf(id);
  if (kp !== -1) return { kind: 'knobPress', index: kp, pressed };

  for (let i = 0; i < ID_KNOB_TURN.length; i++) {
    if (id === ID_KNOB_TURN[i][0]) return { kind: 'knobTurn', index: i, delta: 1 };
    if (id === ID_KNOB_TURN[i][1]) return { kind: 'knobTurn', index: i, delta: -1 };
  }
  return null;
}
