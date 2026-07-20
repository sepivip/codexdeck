import type { Transport } from './transport.js';

export class MockTransport implements Transport {
  sent: Uint8Array[] = [];
  private listener: ((d: Uint8Array) => void) | null = null;

  async sendReport(packet: Uint8Array): Promise<void> { this.sent.push(packet); }
  onInputReport(cb: (d: Uint8Array) => void): void { this.listener = cb; }
  emit(data: Uint8Array): void { this.listener?.(data); }
  async close(): Promise<void> {}
}
