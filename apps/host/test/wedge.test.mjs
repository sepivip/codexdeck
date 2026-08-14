// Wedge-detector decision tests.
//
// Field history behind these cases (host.log, 2026-08-14):
//   15:19:51  an established link stopped heartbeating -> must reset (grace)
//   15:25:29  the reset re-attached, Codex sent rgbcfg and NOTHING else. Seeding
//             the heartbeat clock on IMPORT made this dead-on-arrival attach look
//             "recently healthy" and cost another full 240s before it was reset
//             again. A healthy handshake reaches device.status in ~250-500ms, so a
//             fresh burst must be judged on a much shorter clock.
//
// The last two cases are regressions found by adversarial review of that fix:
// `talking` originally shared the 240s heartbeat constant, which both reported
// silent clients as "sending RPCs" and killed healthy re-initialisations.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createWedgeClocks,
  decideWedge,
  noteInbound,
  PROBATION_MS,
  TALKING_MS,
  HEARTBEAT_GRACE_MS,
  WEDGE_TICK_MS,
} from "../src/wedge.js";

const T = 1_700_000_000_000; // fixed epoch; these tests never read the clock
const base = {
  imported: true,
  talkingSince: 0,
  lastInboundAt: 0,
  lastHeartbeatAt: 0,
};
const at = (ms, over = {}) => decideWedge({ ...base, ...over, now: T + ms });

test("no reset before the client has IMPORTed", () => {
  assert.equal(
    at(10 * 60_000, { imported: false, talkingSince: T, lastInboundAt: T }),
    null,
  );
});

test("no reset while an attached client has sent nothing", () => {
  // Attached but idle (Codex not running yet). There is no evidence of a wedge.
  assert.equal(at(10 * 60_000), null);
});

test("no reset during probation on a fresh attach", () => {
  assert.equal(at(PROBATION_MS - 1, { talkingSince: T, lastInboundAt: T }), null);
});

test("resets a fresh attach that talks but never completes the handshake", () => {
  // The 15:25:29 case: rgbcfg arrived, device.status never did.
  const r = at(PROBATION_MS + 1, { talkingSince: T, lastInboundAt: T });
  assert.ok(r, "expected a reset decision");
  assert.match(r.reason, /handshake/i);
});

test("no reset once the handshake has completed", () => {
  const s = { talkingSince: T, lastInboundAt: T + 500, lastHeartbeatAt: T + 500 };
  assert.equal(at(PROBATION_MS + 5_000, s), null);
});

test("no reset when an established link is inside the heartbeat grace", () => {
  // Still talking, so the talking gate cannot be what saves it — this is the
  // grace boundary itself.
  const s = { talkingSince: T, lastInboundAt: T + 239_000, lastHeartbeatAt: T };
  assert.equal(at(HEARTBEAT_GRACE_MS - 1, s), null);
});

test("resets an established link whose heartbeat stopped while Codex talks", () => {
  // The 15:19:51 case: Codex kept issuing RPCs, the heartbeat died.
  const s = {
    talkingSince: T,
    lastInboundAt: T + HEARTBEAT_GRACE_MS,
    lastHeartbeatAt: T,
  };
  const r = at(HEARTBEAT_GRACE_MS + 1, s);
  assert.ok(r, "expected a reset decision");
  assert.match(r.reason, /device\.status/);
});

test("no reset when Codex has gone quiet entirely", () => {
  const s = { talkingSince: T, lastInboundAt: T, lastHeartbeatAt: T };
  assert.equal(at(HEARTBEAT_GRACE_MS * 2, s), null);
});

test("no reset after the client goes quiet following a non-heartbeat RPC", () => {
  // Regression: `talking` and the heartbeat drought shared the 240s constant, so
  // a mid-session rgbcfg pushed lastInboundAt ahead of lastHeartbeatAt and opened
  // a false-positive band exactly that wide. Codex is SILENT here — a reset would
  // blank the user's deck for a client that was never wedged.
  const s = {
    talkingSince: T,
    lastInboundAt: T + 30_000, // a lighting rgbcfg, then Codex quits
    lastHeartbeatAt: T,
  };
  assert.equal(at(241_000, s), null);
});

test("no reset during a healthy re-init after a long idle gap", () => {
  // Regression: on reopen the first RPC flipped `talking` true while
  // lastHeartbeatAt was still stale by the whole closure, so the wedge condition
  // held for the ~400ms of a healthy handshake — manufacturing the very symptom
  // the detector exists to cure.
  const s = {
    talkingSince: T + 600_000, // the reopen starts a new burst
    lastInboundAt: T + 600_000,
    lastHeartbeatAt: T,
  };
  assert.equal(at(600_100, s), null);
});

test("a stuck re-init is still caught once its own burst outlives probation", () => {
  // The flip side of the case above: a reopen gets a fresh handshake window, but
  // not immunity. It must still be reset if it never reaches device.status.
  const s = {
    talkingSince: T + 600_000,
    lastInboundAt: T + 600_000 + PROBATION_MS,
    lastHeartbeatAt: T,
  };
  const r = at(600_000 + PROBATION_MS + 1, s);
  assert.ok(r, "expected a reset decision");
});

test("noteInbound starts a new burst after a gap, and extends an ongoing one", () => {
  // This is the contract the socket layer must implement for talkingSince.
  const first = noteInbound({ talkingSince: 0, lastInboundAt: 0 }, T);
  assert.deepEqual(first, { talkingSince: T, lastInboundAt: T });

  const cont = noteInbound(first, T + TALKING_MS - 1);
  assert.equal(cont.talkingSince, T, "an ongoing burst keeps its start");
  assert.equal(cont.lastInboundAt, T + TALKING_MS - 1);

  const resumed = noteInbound(first, T + TALKING_MS);
  assert.equal(resumed.talkingSince, T + TALKING_MS, "a gap starts a new burst");
});

// --- the clocks themselves -------------------------------------------------
// The original outage was NOT a flaw in decideWedge: the socket layer seeded
// lastHeartbeatAt on IMPORT, so a fresh attach that never handshook looked
// recently-healthy. That state now lives here, where it can be tested.

test("IMPORT does not start the heartbeat clock", () => {
  // THE regression. Seeding on IMPORT bought a dead-on-arrival attach a full
  // 240s grace; it must instead be judged on probation and reset.
  const c = createWedgeClocks();
  c.onImport();
  c.onInbound(T); // Codex sends rgbcfg, then never completes the handshake
  const v = c.verdict(T + PROBATION_MS + 1);
  assert.ok(v, "a never-handshaking attach must be reset, not granted grace");
  assert.match(v.reason, /handshake/i);
});

test("only device.status advances the heartbeat clock", () => {
  const c = createWedgeClocks();
  c.onImport();
  c.onInbound(T);
  c.onRequest("v.oai.rgbcfg", T); // a lighting call must NOT count as a heartbeat
  assert.ok(c.verdict(T + PROBATION_MS + 1), "rgbcfg must not satisfy the handshake");

  const d = createWedgeClocks();
  d.onImport();
  d.onInbound(T);
  d.onRequest("device.status", T);
  assert.equal(d.verdict(T + PROBATION_MS + 1), null, "device.status completes it");
});

test("no verdict before IMPORT, however much Codex says", () => {
  const c = createWedgeClocks();
  c.onInbound(T);
  assert.equal(c.verdict(T + PROBATION_MS + 1), null);
});

test("a fresh attach is judged far sooner than an established one", () => {
  assert.ok(PROBATION_MS < HEARTBEAT_GRACE_MS / 4);
});

test("the talking window is decoupled from the heartbeat grace", () => {
  // Sharing one constant was the defect: it let a client silent for nearly the
  // whole grace still count as "sending RPCs". TALKING_MS must also outlast a
  // wedged client's ~10s retry cadence, or a real wedge reads as idle.
  assert.ok(TALKING_MS < HEARTBEAT_GRACE_MS / 4, "talking window too close to grace");
  assert.ok(TALKING_MS > 10_000, "talking window must outlast the retry cadence");
});

test("polling is frequent enough that it does not dominate probation", () => {
  assert.ok(
    WEDGE_TICK_MS <= PROBATION_MS / 2,
    `tick ${WEDGE_TICK_MS}ms too coarse for a ${PROBATION_MS}ms probation`,
  );
});
