export interface Transport {
  sendReport(packet: Uint8Array): Promise<void>;
  onInputReport(cb: (data: Uint8Array) => void): void;
  close(): Promise<void>;
}
