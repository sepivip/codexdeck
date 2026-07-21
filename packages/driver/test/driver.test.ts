import { describe, it, expect } from 'vitest';
import { Deck } from '../src/driver.js';
import { MockTransport } from '../src/mock-transport.js';
import { buildBrightness, buildWake, buildClearKey, buildClearAll, buildFlush, encodeKeyImagePackets, type DeckInput } from '@claudedeck/protocol';
import btn0 from '../../protocol/test/fixtures/input-button0-press.json' with { type: 'json' };
import turn0cw from '../../protocol/test/fixtures/input-knobturn0-cw.json' with { type: 'json' };

describe('Deck', () => {
  it('setBrightness sends the brightness packet', async () => {
    const t = new MockTransport();
    await new Deck(t).setBrightness(50);
    expect([...t.sent[0]]).toEqual([...buildBrightness(50)]);
  });

  it('wake sends the wake packet', async () => {
    const t = new MockTransport();
    await new Deck(t).wake();
    expect([...t.sent[0]]).toEqual([...buildWake()]);
  });

  it('setKeyImage sends header + continuations + flush in order', async () => {
    const t = new MockTransport();
    const jpeg = new Uint8Array(2500).fill(7);
    await new Deck(t).setKeyImage(0, jpeg);
    const expected = encodeKeyImagePackets(0, jpeg);
    expect(t.sent).toHaveLength(expected.length);
    t.sent.forEach((p, i) => expect([...p]).toEqual([...expected[i]]));
  });

  it('clearKey sends CLE then STP (self-flush)', async () => {
    const t = new MockTransport();
    await new Deck(t).clearKey(2);
    expect(t.sent).toHaveLength(2);
    expect([...t.sent[0]]).toEqual([...buildClearKey(2)]);
    expect([...t.sent[1]]).toEqual([...buildFlush()]);
  });

  it('clearAll sends CLE(0xFF) then STP (self-flush)', async () => {
    const t = new MockTransport();
    await new Deck(t).clearAll();
    expect(t.sent).toHaveLength(2);
    expect([...t.sent[0]]).toEqual([...buildClearAll()]);
    expect([...t.sent[1]]).toEqual([...buildFlush()]);
  });

  it('onInput forwards parsed DeckInput events', () => {
    const t = new MockTransport();
    const events: DeckInput[] = [];
    new Deck(t).onInput((e) => events.push(e));
    t.emit(Uint8Array.from(btn0));
    t.emit(Uint8Array.from(turn0cw));
    expect(events).toEqual([
      { kind: 'button', index: 0, pressed: true },
      { kind: 'knobTurn', index: 0, delta: 1 },
    ]);
  });

  it('onInput drops null (non-input) reports', () => {
    const t = new MockTransport();
    const events: DeckInput[] = [];
    new Deck(t).onInput((e) => events.push(e));
    t.emit(new Uint8Array(16)); // no ACK
    expect(events).toEqual([]);
  });
});
