import type { Transport } from './transport.js';
import {
  buildBrightness,
  buildClearKey,
  buildClearAll,
  buildFlush,
  buildWake,
  encodeKeyImagePackets,
  parseInputReport,
  type DeckInput,
} from '@claudedeck/protocol';

export class Deck {
  constructor(private transport: Transport) {}

  async setBrightness(level: number): Promise<void> {
    await this.transport.sendReport(buildBrightness(level));
  }

  async wake(): Promise<void> {
    await this.transport.sendReport(buildWake());
  }

  async setKeyImage(keyIndex: number, jpeg: Uint8Array): Promise<void> {
    for (const pkt of encodeKeyImagePackets(keyIndex, jpeg)) {
      await this.transport.sendReport(pkt);
    }
  }

  async clearKey(keyIndex: number): Promise<void> {
    await this.transport.sendReport(buildClearKey(keyIndex));
    await this.transport.sendReport(buildFlush());
  }

  async clearAll(): Promise<void> {
    await this.transport.sendReport(buildClearAll());
    await this.transport.sendReport(buildFlush());
  }

  onInput(cb: (e: DeckInput) => void): void {
    this.transport.onInputReport((data) => {
      const evt = parseInputReport(data);
      if (evt) cb(evt);
    });
  }
}
