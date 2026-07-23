import type { DeckInput } from "@claudedeck/protocol";
import { Keys, Act } from "@codexdeck/emulator/protocol.js";

// Physical AKP03E -> Codex Micro keycodes.
//
// Physical layout (this unit), with the firmware index each control reports —
// the knob indices were measured empirically (a turn test), not assumed:
//
//   6 LCD keys (agent keys)          -> AG00..AG05
//   Button ✓ / ✗ / 🎤  (idx 0/1/2)   -> Approve / Reject / Push-to-talk (hold)
//   🔵 BIG knob   (top-middle, idx 1) -> the app's encoder: turn = navigate
//                                        composer controls, click = select
//   ⚪ LEFT small  (idx 0)            -> click = Send Message (Codex / submit)
//   ⚪ RIGHT small (idx 2)            -> click = Fast
//
// Codex Micro action keycodes: ACT06=FAST ACT07=APPROVE ACT08=REJECT
// ACT10=MIC(push-to-talk) ACT12=CODEX(send message). Edit the tables to rebind.

const ACT06_FAST = Keys.ACTION[0];
const ACT07_APPROVE = Keys.ACTION[1];
const ACT08_REJECT = Keys.ACTION[2];
const ACT10_MIC = Keys.ACTION[4];
const ACT12_SEND = Keys.ACTION[6];

/** Action fired by each of the 3 physical buttons (index 0..2 = ✓ / ✗ / 🎤). */
const BUTTON_ACTIONS = [ACT07_APPROVE, ACT08_REJECT, ACT10_MIC];

/** The BIG knob (idx 1) is the app's encoder: turn = navigate, click = select. */
const ENCODER_KNOB = 1;

/**
 * Action fired by pressing each knob (index 0..2). The encoder knob's slot is
 * null — its press emits ENC_CLK (handled separately), not an action key.
 */
const KNOB_PRESS_ACTIONS: (string | null)[] = [
  ACT12_SEND, // idx 0 — LEFT small ⬡  -> Send Message (Codex)
  null, //        idx 1 — BIG knob      -> encoder click (ENC_CLK)
  ACT06_FAST, // idx 2 — RIGHT small ⚡ -> Fast
];

interface Emulator {
  sendKey(key: string, act?: number, agent?: number | null): void;
}

/** Translate one deck input into the matching Codex Micro key notification. */
export function mapInput(emulator: Emulator, e: DeckInput): void {
  switch (e.kind) {
    case "key":
      // LCD key -> agent key. The `agent` arg carries the slot index.
      emulator.sendKey(Keys.AGENT[e.index], e.pressed ? Act.PRESS : Act.RELEASE, e.index);
      return;

    case "button": {
      const action = BUTTON_ACTIONS[e.index];
      // PRESS on key-down / RELEASE on key-up: correct for MIC push-to-talk (hold)
      // and faithful for the reflexive taps (the app acts on the edge it wants).
      if (action) emulator.sendKey(action, e.pressed ? Act.PRESS : Act.RELEASE);
      return;
    }

    case "knobPress": {
      if (e.index === ENCODER_KNOB) {
        emulator.sendKey(Keys.ENCODER_CLICK, e.pressed ? Act.PRESS : Act.RELEASE);
        return;
      }
      const action = KNOB_PRESS_ACTIONS[e.index];
      if (action) emulator.sendKey(action, e.pressed ? Act.PRESS : Act.RELEASE);
      return;
    }

    case "knobTurn":
      if (e.index !== ENCODER_KNOB) return;
      // The app consumes encoder rotation only when act === ROTATE (2); one tick
      // per detent, no separate release.
      emulator.sendKey(e.delta > 0 ? Keys.ENCODER_CW : Keys.ENCODER_CCW, Act.ROTATE);
      return;
  }
}
