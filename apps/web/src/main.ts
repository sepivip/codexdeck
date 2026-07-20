import { Deck, WebHidTransport } from '@claudedeck/driver';
import { KEY_COUNT } from '@claudedeck/protocol';
import { planLighting } from '@codexdeck/lighting';
import { connectWsChannel, type SlotState } from './channel-ws.js';
import { renderAgentTile } from './tiles.js';

// import.meta.env types require pulling in vite/client, which this tsconfig
// deliberately doesn't reference (see plan Task 5 review notes) — a plain
// constant is simpler than fighting Vite's env typing for one port number.
const CHANNEL_PORT = 7833;

const $ = (id: string) => document.getElementById(id)!;
const log = (line: string) => {
  const el = $('log');
  el.textContent = `${new Date().toLocaleTimeString()}  ${line}\n${el.textContent}`.slice(0, 8000);
};

let deck: Deck | null = null;

// `deckSlots` is what the physical deck was last painted to reflect (null means
// "unknown" -- forces every key to be treated as changed on the next apply, which is
// exactly right immediately after clearAll()). `lastSlots` is simply the most recent
// frame received from the Channel, regardless of whether a deck is attached, so a
// deck that connects *after* frames have already arrived has something to replay.
let deckSlots: (SlotState | null)[] | null = null;
let lastSlots: (SlotState | null)[] | null = null;

// --- Deck-write serialisation --------------------------------------------------
// requestAnimationFrame coalesces *scheduling* -- it collapses a burst of Channel
// messages into "apply at most once per animation frame" -- but rAF fires on its own
// ~60Hz clock regardless of whether the previous frame's apply() has resolved. apply()
// awaits a sequence of deck.setKeyImage/setBrightness calls, so without a guard a
// slow-to-resolve apply() and a freshly-scheduled one could both be mid-flight at once,
// interleaving writes to the same HID device. The spec is explicit that the AKP03E
// requires serialised writes, so `applyChain` chains every apply() onto the settlement
// of the previous one. Only the latest `pending` frame survives a coalescing window, so
// the chain never grows faster than one link per animation frame.
let applyChain: Promise<void> = Promise.resolve();
let pending: (SlotState | null)[] | null = null;
let rafScheduled = false;

function enqueueApply(slots: (SlotState | null)[]): void {
  applyChain = applyChain.then(() => apply(slots));
}

function schedule(slots: (SlotState | null)[]) {
  pending = slots;
  if (rafScheduled) return;
  rafScheduled = true;
  requestAnimationFrame(() => {
    rafScheduled = false;
    const next = pending;
    pending = null;
    if (next) enqueueApply(next);
  });
}

async function apply(next: (SlotState | null)[]) {
  lastSlots = next;
  if (!deck) return;
  const plan = planLighting(deckSlots, next);
  deckSlots = next;
  if (plan.diverged) log('WARN: per-slot brightness diverged — using the first slot');
  try {
    for (const r of plan.renders) {
      await deck.setKeyImage(r.index, await renderAgentTile(r.color));
    }
    if (plan.brightness !== null) await deck.setBrightness(plan.brightness);
    if (plan.renders.length) log(`rendered ${plan.renders.length} key(s)`);
  } catch (err) {
    log(`deck write failed: ${(err as Error).message}`);
  }
}

$('connect-deck').addEventListener('click', async () => {
  try {
    const transport = await WebHidTransport.open(); // requires a user gesture
    deck = new Deck(transport);
    await deck.wake();
    await deck.setBrightness(100);
    await deck.clearAll();
    $('deck-state').textContent = `deck: connected (${KEY_COUNT} keys)`;
    log('deck connected');
    // The deck was just physically wiped, so our bookkeeping of what it shows must be
    // wiped too -- otherwise a replay frame identical to the pre-connect state would
    // diff to "no changes" and leave the freshly-cleared keys blank. Route the replay
    // through the same serialised path as live frames rather than calling apply()
    // directly, so it can't race a Channel message that arrives in the same tick.
    deckSlots = null;
    if (lastSlots) enqueueApply(lastSlots);
  } catch (err) {
    log(`deck connect failed: ${(err as Error).message}`);
  }
});

const channel = connectWsChannel(`ws://127.0.0.1:${CHANNEL_PORT}`);
channel.onOpen(() => { $('bridge-state').textContent = 'bridge: connected'; log('bridge connected'); });
channel.onClose(() => { $('bridge-state').textContent = 'bridge: disconnected'; });
channel.onMessage((msg) => {
  if (msg.type === 'lighting') schedule(msg.slots);
  else if (msg.type === 'codex') {
    $('codex-state').textContent = `codex: ${msg.connected ? 'attached' : 'detached'}`;
    log(`codex ${msg.connected ? 'attached' : 'detached'}`);
  }
});
