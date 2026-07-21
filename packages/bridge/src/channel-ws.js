// WebSocket implementation of the Channel (spec §4). This file and its browser
// counterpart are the ONLY places that may mention WebSocket — everything else
// talks through the Channel shape, so M-F can swap in Electron IPC without
// touching call sites.
import { WebSocketServer } from "ws";

/** Returns true for http(s)://localhost or http(s)://127.0.0.1 origins (optional port). */
function isLocalhostOrigin(origin) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/**
 * @param {{port:number, host?:string}} opts  port 0 = ephemeral (tests)
 */
export function createWsChannelServer({ port, host = "127.0.0.1" }) {
  const wss = new WebSocketServer({
    port,
    host,
    // Block cross-origin WS upgrades. The server binds to 127.0.0.1, but browsers do
    // NOT apply CORS to WebSocket connections, so without this any web page the user
    // has open could connect and read live Codex lighting/state (and, once input is
    // wired in a later milestone, inject synthetic keystrokes). Browsers always send
    // Origin; non-browser clients (node ws, our tests) send none — allow those so
    // existing tooling is unaffected. Same guard as claudedeck's bridge (c671417).
    verifyClient: ({ origin }) => !origin || isLocalhostOrigin(origin),
  });
  /** @type {((msg:object)=>void)[]} */ const messageCbs = [];
  /** @type {((n:number)=>void)[]} */ const countCbs = [];
  /** @type {((send:(msg:object)=>void)=>void)[]} */ const connectCbs = [];

  wss.on("connection", (ws) => {
    // A send bound to THIS client only, so onConnect handlers can sync current
    // state to a freshly-connected page without re-broadcasting to everyone.
    const sendToThis = (msg) => {
      if (ws.readyState === 1) {
        try { ws.send(JSON.stringify(msg)); } catch { /* dropped client */ }
      }
    };
    connectCbs.forEach((cb) => cb(sendToThis));
    countCbs.forEach((cb) => cb(wss.clients.size));
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return; // malformed frames are ignored, never fatal
      }
      if (msg && typeof msg === "object") messageCbs.forEach((cb) => cb(msg));
    });
    ws.on("close", () => countCbs.forEach((cb) => cb(wss.clients.size)));
    ws.on("error", () => {}); // per-socket errors must not crash the bridge
  });
  wss.on("error", (err) => console.error("[codexdeck] channel error:", err.message));

  return {
    listen() {
      return new Promise((resolve) => {
        if (wss.address()) return resolve(wss.address().port);
        wss.once("listening", () => resolve(wss.address().port));
      });
    },
    broadcast(msg) {
      const data = JSON.stringify(msg);
      for (const ws of wss.clients) {
        if (ws.readyState === 1) {
          try { ws.send(data); } catch { /* dropped client */ }
        }
      }
    },
    onMessage(cb) { messageCbs.push(cb); },
    onClientCount(cb) { countCbs.push(cb); },
    /** Called per new client with a send() scoped to that client only. */
    onConnect(cb) { connectCbs.push(cb); },
    get clientCount() { return wss.clients.size; },
    close() { return new Promise((r) => wss.close(() => r())); },
  };
}
