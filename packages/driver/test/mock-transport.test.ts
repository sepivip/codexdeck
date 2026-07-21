import { describe, it, expect } from 'vitest';
import { MockTransport } from '../src/mock-transport.js';

describe('MockTransport', () => {
  it('records sent packets', async () => {
    const t = new MockTransport();
    await t.sendReport(Uint8Array.from([1, 2, 3]));
    expect(t.sent).toHaveLength(1);
    expect([...t.sent[0]]).toEqual([1, 2, 3]);
  });

  it('delivers emitted input to the listener', () => {
    const t = new MockTransport();
    const got: number[][] = [];
    t.onInputReport((d) => got.push([...d]));
    t.emit(Uint8Array.from([4, 1]));
    expect(got).toEqual([[4, 1]]);
  });
});
