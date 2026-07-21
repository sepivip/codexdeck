import { describe, it, expect } from 'vitest';
import { buildBrightness, buildClearKey, buildClearAll, buildFlush, buildImageHeader, buildWake, PACKET_SIZE } from '../src/index.js';
import fixture from './fixtures/brightness-50.json' with { type: 'json' };
import clearKey0 from './fixtures/clear-key-0.json' with { type: 'json' };
import clearAll from './fixtures/clear-all.json' with { type: 'json' };
import flush from './fixtures/flush.json' with { type: 'json' };
import imgHeader from './fixtures/image-header-key0-len1000.json' with { type: 'json' };
import wake from './fixtures/wake.json' with { type: 'json' };

describe('buildBrightness', () => {
  it('produces a full-size packet matching the golden fixture', () => {
    const pkt = buildBrightness(50);
    expect(pkt).toBeInstanceOf(Uint8Array);
    expect(pkt.length).toBe(PACKET_SIZE);
    // compare the meaningful prefix against the fixture
    expect([...pkt.slice(0, fixture.length)]).toEqual(fixture);
  });

  it('rejects out-of-range levels', () => {
    expect(() => buildBrightness(-1)).toThrow();
    expect(() => buildBrightness(101)).toThrow();
  });
});

describe('clear/flush/image-header', () => {
  it('clears one key (0-based -> device 1-based)', () =>
    expect([...buildClearKey(0).slice(0, clearKey0.length)]).toEqual(clearKey0));
  it('clears all keys', () =>
    expect([...buildClearAll().slice(0, clearAll.length)]).toEqual(clearAll));
  it('builds a flush', () =>
    expect([...buildFlush().slice(0, flush.length)]).toEqual(flush));
  it('builds an image header (key 0, jpeg length 1000, big-endian)', () =>
    expect([...buildImageHeader(0, 1000).slice(0, imgHeader.length)]).toEqual(imgHeader));
  it('builds a wake command', () =>
    expect([...buildWake().slice(0, wake.length)]).toEqual(wake));
  it('rejects bad key index', () => {
    expect(() => buildClearKey(-1)).toThrow();
    expect(() => buildClearKey(6)).toThrow();
  });
});
