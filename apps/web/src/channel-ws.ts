// Browser half of the Channel (spec §4). Mirrors packages/bridge/src/channel-ws.js.
// This is the ONLY file in apps/web permitted to reference WebSocket — at M-F it is
// replaced by an IPC implementation and nothing else changes.
export type ChannelMessage =
  | { type: 'lighting'; slots: (SlotState | null)[]; keys: unknown; ambient: unknown }
  | { type: 'codex'; connected: boolean }
  | { type: 'input'; control: 'key' | 'button' | 'knobPress' | 'knobTurn'; index: number; pressed?: boolean; delta?: 1 | -1 };

export interface SlotState { id: number; c: number; b: number; e: number; s: number; sk?: number; sa?: number }

export interface Channel {
  send(msg: ChannelMessage): void;
  onMessage(cb: (msg: ChannelMessage) => void): void;
  onOpen(cb: () => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

export function connectWsChannel(url: string): Channel {
  let ws = new WebSocket(url);
  const msgCbs: ((m: ChannelMessage) => void)[] = [];
  const openCbs: (() => void)[] = [];
  const closeCbs: (() => void)[] = [];

  const wire = () => {
    ws.onopen = () => openCbs.forEach((cb) => cb());
    ws.onclose = () => { closeCbs.forEach((cb) => cb()); setTimeout(reconnect, 1000); };
    ws.onerror = () => { /* close follows */ };
    ws.onmessage = (ev) => {
      let msg: ChannelMessage;
      try { msg = JSON.parse(ev.data as string); } catch { return; }
      msgCbs.forEach((cb) => cb(msg));
    };
  };
  const reconnect = () => { ws = new WebSocket(url); wire(); };
  wire();

  return {
    send(msg) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); },
    onMessage(cb) { msgCbs.push(cb); },
    onOpen(cb) { openCbs.push(cb); },
    onClose(cb) { closeCbs.push(cb); },
    close() { ws.close(); },
  };
}
