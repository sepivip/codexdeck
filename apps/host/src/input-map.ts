import type { DeckInput } from "@claudedeck/protocol";
import { Keys, Act } from "@codexdeck/emulator/protocol.js";

// Physical AKP03E -> Codex Micro keycodes, per the approved control mapping in
// docs/superpowers/specs/2026-07-17-codexdeck-design.md §6.
//
// Codex Micro action keycodes (spec §6):
//   ACT06=FAST  ACT07=APPROVE  ACT08=REJECT  ACT09=SPLIT  ACT10=MIC(push-to-talk)  ACT12=CODEX(submit)
// (ENC_CLK — encoder click — is NOT bound by the app, so we never emit it.)
//
//   6 LCD keys           -> AG00..AG05  (agent/thread keys; also the lit slots)
//   Button 0 / 1 / 2     -> Approve / Reject / Push-to-talk (MIC, hold)
//   Knob 0 rotate/press  -> reasoning depth (ENC_CW/ENC_CC) / Submit (CODEX)
//   Knob 1 press         -> Fast mode
//   Knob 2 press         -> Split
//
// Deviations from the full §6 design (which is the deferred "M-D full faithful"
// tier): the app models ONE encoder, and only ENC_CW/ENC_CC at act=2 actually
// drive it, so the reasoning-depth encoder lives on Knob 0 (the headline knob)
// rather than Knob 1, and Knob 1/2 *rotation* is left unbound (their intended
// discrete keycaps — MIND±, nav — aren't keycodes the emulator emits). Edit the
// tables below to rebind.

const ACT06_FAST = Keys.ACTION[0];
const ACT07_APPROVE = Keys.ACTION[1];
const ACT08_REJECT = Keys.ACTION[2];
const ACT09_SPLIT = Keys.ACTION[3];
const ACT10_MIC = Keys.ACTION[4];
const ACT12_SUBMIT = Keys.ACTION[6];

/** Action key fired by each of the 3 physical buttons (index 0..2). */
const BUTTON_ACTIONS = [ACT07_APPROVE, ACT08_REJECT, ACT10_MIC];

/** Which physical knob drives the Codex encoder rotation (reasoning depth). */
const ENCODER_KNOB = 0;

/** Action key fired by pressing each knob (index 0..2). */
const KNOB_PRESS_ACTIONS = [ACT12_SUBMIT, ACT06_FAST, ACT09_SPLIT];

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
      const action = KNOB_PRESS_ACTIONS[e.index];
      if (action) emulator.sendKey(action, e.pressed ? Act.PRESS : Act.RELEASE);
      return;
    }

    case "knobTurn":
      if (e.index !== ENCODER_KNOB) return;
      // The app only advances reasoning depth when act === ROTATE (2); one tick
      // per detent, no separate release.
      emulator.sendKey(e.delta > 0 ? Keys.ENCODER_CW : Keys.ENCODER_CCW, Act.ROTATE);
      return;
  }
}
