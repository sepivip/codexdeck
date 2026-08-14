// When to conclude that Codex's control plane is stuck and the USB/IP link
// should be reset. Pure decision logic, kept out of the socket closure so the
// timing rules can be tested without a USB stack (see test/wedge.test.mjs).
//
// A reset is only justified when Codex is BOTH actively talking to the device
// AND getting nowhere. Three independent clocks, because conflating any two of
// them produces a false reset — and a false reset is not free: it tears the
// virtual device out of the VHCI and blanks the user's physical deck.
//
//   Is it talking?   Codex must have sent something RECENTLY. A wedged client
//   retries every ~10s, so TALKING_MS only has to outlast that. It must stay far
//   below the heartbeat grace: sharing that constant is what once let a client
//   silent for four minutes be reported as "sending RPCs".
//
//   Has it had time?  Every burst of talking starts a handshake window. A fresh
//   attach and a reopened HID handle are the same event from here — Codex runs
//   rgbcfg -> thstatus -> device.status in ~250-500ms either way. Judging it
//   before PROBATION_MS would kill healthy re-initialisations mid-handshake.
//
//   Is it getting through?  Either the handshake never produced a device.status
//   at all, or an established 60s heartbeat has stopped for HEARTBEAT_GRACE_MS.

/** A burst of talking must reach its first device.status inside this. */
export const PROBATION_MS = 15_000;
/** Silence longer than this means Codex is gone or idle, not wedged. */
export const TALKING_MS = 30_000;
/** An established link may miss this much heartbeat (60s cadence => 4 beats). */
export const HEARTBEAT_GRACE_MS = 240_000;
/** How often to evaluate. Adds to every detection latency, so keep it well
 *  inside PROBATION_MS — a 60s tick could not enforce one at all. */
export const WEDGE_TICK_MS = 5_000;

export interface WedgeState {
  now: number;
  /** The client has IMPORTed; before that there is no device to wedge. */
  imported: boolean;
  /** Start of the current unbroken burst of RPCs, or 0 if Codex never spoke.
   *  Resets whenever Codex resumes after a gap longer than TALKING_MS. */
  talkingSince: number;
  /** Most recent inbound RPC of this attach, or 0. */
  lastInboundAt: number;
  /** Most recent `device.status`, or 0 if no handshake ever completed. */
  lastHeartbeatAt: number;
}

export interface WedgeVerdict {
  /** Log-ready explanation of what the clocks showed. */
  reason: string;
}

const secs = (ms: number) => Math.round(ms / 1000);

/**
 * Fold an inbound RPC into the talking-burst clocks.
 *
 * A gap longer than TALKING_MS starts a NEW burst. Codex reopening its HID
 * handle mid-attach is the same event as a fresh attach from here, and it must
 * get the same handshake window — judging a reopen against the stale pre-gap
 * heartbeat is what killed healthy re-initialisations.
 */
export function noteInbound(
  s: { talkingSince: number; lastInboundAt: number },
  now: number,
): { talkingSince: number; lastInboundAt: number } {
  return {
    talkingSince: now - s.lastInboundAt >= TALKING_MS ? now : s.talkingSince,
    lastInboundAt: now,
  };
}

/**
 * The per-attach clocks, owning every transition that feeds `decideWedge`.
 *
 * This exists because the original outage was not a flaw in the decision at all
 * — it was the socket layer seeding the heartbeat clock on IMPORT, which made a
 * fresh attach that never handshook look recently-healthy. Keeping that state
 * in the socket closure left the actual defect untestable, so it lives here.
 *
 * `now` is always passed in: the caller owns the clock, and the tests stay
 * deterministic.
 */
export function createWedgeClocks() {
  let imported = false;
  let talkingSince = 0;
  let lastInboundAt = 0;
  let lastHeartbeatAt = 0;

  return {
    /** The client IMPORTed. Deliberately does NOT touch the heartbeat clock. */
    onImport(): void {
      imported = true;
    },
    /** A host->device frame arrived. */
    onInbound(now: number): void {
      ({ talkingSince, lastInboundAt } = noteInbound({ talkingSince, lastInboundAt }, now));
    },
    /** A decoded RPC. Only `device.status` is the heartbeat. */
    onRequest(method: string | undefined, now: number): void {
      if (method === "device.status") lastHeartbeatAt = now;
    },
    verdict(now: number): WedgeVerdict | null {
      return decideWedge({ now, imported, talkingSince, lastInboundAt, lastHeartbeatAt });
    },
  };
}

/** Decide whether the link is wedged. Returns null when it is healthy. */
export function decideWedge(s: WedgeState): WedgeVerdict | null {
  if (!s.imported) return null;
  if (!s.talkingSince) return null; // attached but Codex has never spoken

  // Gone quiet: Codex closed its handle, exited, or is idle. Nothing to heal,
  // and resetting here would blank the deck for a client that is not stuck.
  if (s.now - s.lastInboundAt >= TALKING_MS) return null;

  // Mid-handshake: this burst has not had time to reach device.status yet.
  const talkingFor = s.now - s.talkingSince;
  if (talkingFor <= PROBATION_MS) return null;

  if (!s.lastHeartbeatAt)
    return {
      reason: `handshake never completed: ${secs(talkingFor)}s of RPCs, no device.status`,
    };

  const silentFor = s.now - s.lastHeartbeatAt;
  if (silentFor > HEARTBEAT_GRACE_MS)
    return {
      reason: `Codex is sending RPCs but no device.status for ${secs(silentFor)}s`,
    };
  return null;
}
