// Headless codexdeck host — drives the physical AKP03E from Node, no browser.
//
//   Codex  --USB/IP-->  usbip-device (virtual Codex Micro)  -->  emulator
//   emulator 'lighting' --> planLighting --> Deck.setKeyImage --> AKP03E
//   AKP03E input --> Deck.onInput --> mapInput --> emulator.sendKey --> Codex
//
// Durability: the USB/IP server starts FIRST and unconditionally so Codex can
// always attach even with no physical deck present; the AKP03E is acquired in a
// non-fatal retry loop (absent/late at boot is a wait, not a crash) with
// hot-plug recovery. Run alongside the persistent `usbip attach` (stash).
import { Deck } from "@claudedeck/driver";
import { planLighting } from "@codexdeck/lighting";
import { NodeHidTransport } from "./node-hid-transport.js";
import { renderAgentTile } from "./tiles-node.js";
import { mapInput } from "./input-map.js";
import { startUsbIpDevice } from "./usbip-device.js";
import { ensureAttached } from "./ensure-attached.js";

const BRIGHTNESS = Number(process.env.CODEXDECK_BRIGHTNESS ?? 100);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Timestamp every line: these logs are the primary forensics when Codex reports
// a timeout, and untimestamped lines made an earlier incident much harder to read.
const ts = () => new Date().toISOString().slice(11, 23);
const hlog = (...a: unknown[]) => console.log(ts(), "[host]", ...a);
const herr = (...a: unknown[]) => console.error(ts(), "[host]", ...a);

interface Emulator {
  sendKey(key: string, act?: number, agent?: number | null): void;
  on(event: "lighting", cb: (model: { slots: unknown[] }) => void): void;
}

async function main() {
  // ---- Shared state (survives deck reconnects and Codex re-attaches) ----
  let deck: Deck | null = null;
  let transport: NodeHidTransport | null = null;
  let current: Emulator | null = null; // the attached Codex's emulator (identity)
  let deckSlots: unknown[] | null = null; // last slots actually rendered to the deck
  let latestSlots: unknown[] | null = null; // last slots Codex asked for
  let chain: Promise<void> = Promise.resolve();
  let opening = false;

  // Deck writes must be serialised; chain them and coalesce via planLighting.
  // While the deck is absent we just remember the target (no write).
  const applyLighting = (slots: unknown[]) => {
    latestSlots = slots;
    const d = deck;
    if (!d) {
      deckSlots = null; // force a full re-render once a deck (re)appears
      return;
    }
    chain = chain
      .then(async () => {
        const plan = planLighting(deckSlots as never, slots as never);
        deckSlots = slots;
        if (plan.renders.length || plan.brightness !== null) {
          hlog(`lighting: ${plan.renders.length} key(s) re-rendered` +
              (plan.brightness !== null ? `, brightness=${plan.brightness}` : ""),
          );
        }
        for (const r of plan.renders) await d.setKeyImage(r.index, renderAgentTile(r.color));
        if (plan.brightness !== null) await d.setBrightness(plan.brightness);
      })
      .catch((err) => {
        herr("deck write failed:", (err as Error).message);
        loseDeck(); // hot-plug recovery: drop the handle and re-acquire on replug
      });
  };

  // Drop the current deck handle and re-enter the open loop (unplug / write fail).
  const loseDeck = () => {
    const t = transport;
    deck = null;
    transport = null;
    deckSlots = null;
    if (t) void t.close();
    void openDeckWithRetry();
  };

  // Acquire the AKP03E on a backoff; never fatal. Registers input routing, error
  // surfacing, and a full re-render on every (re)connect.
  async function openDeckWithRetry() {
    if (opening || deck) return;
    opening = true;
    let delay = 1000;
    for (;;) {
      try {
        const t = NodeHidTransport.open();
        const dk = new Deck(t);
        await dk.wake();
        await dk.setBrightness(BRIGHTNESS);
        await dk.clearAll();
        t.onError(() => loseDeck()); // unplug/re-enumerate -> re-acquire
        dk.onInput((e) => {
          const detail =
            "delta" in e ? `delta=${e.delta}` : "pressed" in e ? (e.pressed ? "down" : "up") : "";
          hlog(`input: ${e.kind} #${e.index} ${detail}${current ? "" : " (no codex — dropped)"}`,
          );
          if (current) mapInput(current, e);
        });
        transport = t;
        deck = dk;
        deckSlots = null; // new handle: re-render every key from scratch
        opening = false;
        hlog("AKP03E open — bridging lighting + input");
        if (latestSlots) applyLighting(latestSlots); // restore the current picture
        return;
      } catch (e) {
        hlog(`waiting for AKP03E: ${(e as Error).message}`);
        await sleep(delay);
        delay = Math.min(delay * 2, 5000);
      }
    }
  }

  // ---- USB/IP server FIRST, unconditionally: Codex can always attach ----
  startUsbIpDevice({
    onAttach: (emulator: Emulator) => {
      current = emulator;
      deckSlots = null; // new connection: re-render every key from scratch
      emulator.on("lighting", (model) => {
        if (current === emulator) applyLighting(model.slots);
      });
    },
    // Identity-guarded: only react if the DETACHING connection is the current one.
    // A newest-wins eviction detaches the OLD emulator after `current` already
    // moved to the new one, so this must not blank the live connection's deck.
    onDetach: (emulator: Emulator) => {
      if (current !== emulator) return;
      current = null;
      deckSlots = null;
      latestSlots = null;
      const d = deck;
      if (d) chain = chain.then(() => d.clearAll()).catch(() => {});
    },
    onConnected: (connected) =>
      hlog(`Codex ${connected ? "connected" : "disconnected"}`),
    // The server is up — this is the exact moment an attach can succeed, so do it
    // now instead of polling. Idempotent; no elevation required.
    onListening: () => void ensureAttached(),
  });
  hlog("USB/IP server up — waiting for Codex to attach…");

  // ---- Acquire the physical deck in the background (non-fatal if absent) ----
  void openDeckWithRetry();

  const shutdown = () => {
    const d = deck;
    chain = chain
      .then(() => d?.clearAll())
      .finally(() => {
        if (transport) void transport.close();
      })
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// Process-level safety nets: keep the USB/IP server alive through transient
// faults rather than exiting into a supervisor restart flap.
process.on("uncaughtException", (e) => herr("uncaught exception (kept alive):", e));
process.on("unhandledRejection", (e) => herr("unhandled rejection (kept alive):", e));

main().catch((e) => {
  // Do NOT process.exit here — the USB/IP server may still be serving Codex.
  herr("fatal in main():", e);
});
