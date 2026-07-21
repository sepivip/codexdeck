import { Deck, WebHidTransport, type Transport } from '@claudedeck/driver';
import { KEY_COUNT } from '@claudedeck/protocol';
import { planLighting } from '@codexdeck/lighting';
import { connectWsChannel, type SlotState } from './channel-ws.js';
import { renderAgentTile } from './tiles.js';
import { adoptGrantedDeck } from './adopt-transport.js';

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
let deckPending = false; // a connect/init sequence is queued or in flight

// `deckSlots` is what the physical deck was last painted to reflect (null means
// "unknown" -- forces every key to be treated as changed on the next apply, which is
// exactly right immediately after clearAll()). `lastSlots` is simply the most recent
// frame received from the Channel, regardless of whether a deck is attached, so a
// deck that connects *after* frames have already arrived has something to replay.
let deckSlots: (SlotState | null)[] | null = null;
let lastSlots: (SlotState | null)[] | null = null;

// --- Deck-write serialisation --------------------------------------------------
// Two separate jobs here.
//
// 1. COALESCING. The app streams one lighting frame per auto-dim animation step, so we
//    collapse a burst into "apply at most once per window" and keep only the newest.
//    This deliberately uses setTimeout, NOT requestAnimationFrame: Chrome *pauses rAF
//    entirely in a hidden tab*, which froze the deck permanently the moment the page was
//    backgrounded (the scheduled flag stayed set and no callback ever ran). claudedeck's
//    design spec called this out -- "rendering is event-driven (render on state change,
//    not a render loop) so background-tab throttling is a non-issue" -- and reaching for
//    rAF reintroduced exactly the problem that principle avoids. Timers are still
//    throttled when hidden (~1Hz, less after long hiding), so the deck degrades to slow
//    updates rather than freezing. A visible page is the supported configuration; the
//    real fix is the M-F Electron shell, where `backgroundThrottling: false` removes the
//    limitation outright.
//
// 2. SERIALISATION. apply() awaits a sequence of deck writes, and the AKP03E requires
//    serialised writes, so `applyChain` chains each apply() onto the settlement of the
//    previous one. `.catch()` is essential: a single rejected link would otherwise
//    poison the chain and silently kill every future update.
const COALESCE_MS = 16;
let applyChain: Promise<void> = Promise.resolve();
let pending: (SlotState | null)[] | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function enqueueApply(slots: (SlotState | null)[]): void {
  applyChain = applyChain
    .then(() => apply(slots))
    .catch((err) => log(`apply failed: ${(err as Error).message}`));
}

function flushPending(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const next = pending;
  pending = null;
  if (next) enqueueApply(next);
}

function schedule(slots: (SlotState | null)[]) {
  pending = slots;
  if (flushTimer !== null) return;
  flushTimer = setTimeout(flushPending, COALESCE_MS);
}

// Returning to the tab must resync immediately rather than waiting for the next frame:
// while hidden, timer throttling means the deck may be showing stale state.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (pending) flushPending();
    else if (lastSlots) {
      deckSlots = null; // force a full repaint -- we can't trust what the deck shows
      enqueueApply(lastSlots);
    }
  }
});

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
    // `deckSlots = next` above optimistically assumed the writes would land. A
    // failed/partial write means we no longer know the deck's real state, so drop
    // the bookkeeping to force a full repaint on the next frame — otherwise the
    // next diff would see "no change" for a slot that was never actually written
    // and leave it stale forever.
    deckSlots = null;
    log(`deck write failed: ${(err as Error).message}`);
  }
}

// Shared connect path for both entry points (the button and silent adoption).
function useDeck(transport: Transport): void {
  if (deck || deckPending) return; // one connect at a time
  deckPending = true;
  const d = new Deck(transport);
  // Run the connect/init writes (wake/brightness/clearAll) on the SAME serialisation
  // chain as live lighting frames. Otherwise, because `deck` being non-null is exactly
  // the guard apply() uses, a Channel frame arriving mid-connect would run apply()'s
  // writes concurrently with these init writes and interleave them on the wire — and
  // the AKP03E requires strictly serialised writes. `deck` is published only AFTER
  // init succeeds, so until then apply() sees null and merely records state.
  applyChain = applyChain
    .then(async () => {
      await d.wake();
      await d.setBrightness(100);
      await d.clearAll();
      deck = d;
      // The deck was just physically wiped, so our record of what it shows must be
      // wiped too — else a replay frame identical to the pre-connect state would diff
      // to "no change" and leave the freshly-cleared keys blank.
      deckSlots = null;
      $('deck-state').textContent = `deck: connected (${KEY_COUNT} keys)`;
      log('deck connected');
    })
    .catch((err) => {
      deck = null; // a failed init must not leave a zombie deck blocking auto-reconnect
      log(`deck connect failed: ${(err as Error).message}`);
    })
    .finally(() => {
      deckPending = false;
    });
  // Replay the last known frame; queued behind the init step on the same chain.
  if (lastSlots) enqueueApply(lastSlots);
}

// First-run / re-grant path: requestDevice() needs a user gesture, so it stays on
// the button. After the first grant, the load-time adopt below makes this unnecessary.
$('connect-deck').addEventListener('click', async () => {
  try {
    const transport = await WebHidTransport.open(); // may throw if the user cancels
    useDeck(transport);
  } catch (err) {
    log(`deck connect failed: ${(err as Error).message}`);
  }
});

// Silent reconnect on load: if the deck was granted before, adopt it with no prompt.
async function tryAdopt(reason: string): Promise<void> {
  if (deck || deckPending) return; // already connected or connecting
  try {
    const granted = 'hid' in navigator ? await navigator.hid.getDevices() : [];
    const transport = await adoptGrantedDeck();
    if (transport) {
      log(`deck auto-reconnected (${reason})`);
      useDeck(transport);
    } else if (granted.length === 0) {
      // No granted device found. Either never granted (first run — click Connect), or
      // another tab/window still holds the deck (WebHID allows only one context per
      // device). The latter is the common gotcha, so name it.
      $('deck-state').textContent = 'deck: not found — click Connect, or close any other codexdeck tab';
    }
  } catch (err) {
    // A DOMException here (e.g. "Failed to open the device") most often means another
    // context already has it open.
    log(`auto-reconnect failed (${(err as Error).message}) — is codexdeck open in another tab?`);
  }
}

// Re-adopt when the granted deck is plugged back in (unplug clears `deck` via onclose).
if ('hid' in navigator) {
  navigator.hid.addEventListener('connect', () => void tryAdopt('device plugged in'));
  navigator.hid.addEventListener('disconnect', () => {
    deck = null;
    deckSlots = null;
    $('deck-state').textContent = 'deck: disconnected';
    log('deck unplugged');
  });
}
void tryAdopt('page load');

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
