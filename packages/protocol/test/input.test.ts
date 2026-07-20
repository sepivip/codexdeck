import { describe, it, expect } from 'vitest';
import { parseInputReport } from '../src/index.js';
import key3 from './fixtures/input-key3-press.json' with { type: 'json' };
import btn0 from './fixtures/input-button0-press.json' with { type: 'json' };
import btn2 from './fixtures/input-button2-press.json' with { type: 'json' };
import knob1 from './fixtures/input-knobpress1-press.json' with { type: 'json' };
import turn0cw from './fixtures/input-knobturn0-cw.json' with { type: 'json' };
import turn0ccw from './fixtures/input-knobturn0-ccw.json' with { type: 'json' };

const u8 = (a: number[]) => Uint8Array.from(a);

describe('parseInputReport -> DeckInput', () => {
  it('LCD key', () => expect(parseInputReport(u8(key3))).toEqual({ kind: 'key', index: 3, pressed: true }));
  it('plain button 0', () => expect(parseInputReport(u8(btn0))).toEqual({ kind: 'button', index: 0, pressed: true }));
  it('plain button 2', () => expect(parseInputReport(u8(btn2))).toEqual({ kind: 'button', index: 2, pressed: true }));
  it('knob press 1', () => expect(parseInputReport(u8(knob1))).toEqual({ kind: 'knobPress', index: 1, pressed: true }));
  it('knob 0 turn cw', () => expect(parseInputReport(u8(turn0cw))).toEqual({ kind: 'knobTurn', index: 0, delta: 1 }));
  it('knob 0 turn ccw', () => expect(parseInputReport(u8(turn0ccw))).toEqual({ kind: 'knobTurn', index: 0, delta: -1 }));
  it('null without ACK', () => expect(parseInputReport(new Uint8Array(16))).toBeNull());
  it('null on unknown id', () => {
    const r = new Uint8Array(16); r.set([0x41, 0x43, 0x4b], 0); r[9] = 0x77;
    expect(parseInputReport(r)).toBeNull();
  });
});
