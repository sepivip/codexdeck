// Turns the Codex app's lighting frames into the MINIMUM set of deck operations.
//
// The app animates auto-dim host-side, pushing one v.oai.thstatus RPC per frame
// (captures/2026-07-20-M-A-verify.jsonl shows b ramping 1 -> 0 -> 1 in 0.1 steps).
// Re-encoding six 60x60 JPEGs per frame would swamp the deck, whose writes must be
// serialised. So: colour changes re-render a key; brightness-only changes become a
// single global LIG write; unchanged frames do nothing.

/** Sentinel for an unlit key. Deliberately not 0x000000, which is a legal colour. */
export const OFF = -1;

/** A slot is off when it has no entry, no effect, or no colour. */
function effectiveColor(slot) {
  if (!slot) return OFF;
  if (slot.e === 0) return OFF;
  if (!slot.c) return OFF;
  return slot.c;
}

function clampBrightness(b) {
  const pct = Math.round(Number(b) * 100);
  if (!Number.isFinite(pct)) return 0;
  return Math.min(100, Math.max(0, pct));
}

/**
 * @param {Array|null} prevSlots  previous frame (null on first frame)
 * @param {Array} nextSlots       incoming frame (entries may be null)
 * @returns {{renders: {index:number,color:number}[], brightness: number|null, diverged: boolean}}
 */
export function planLighting(prevSlots, nextSlots) {
  const renders = [];
  for (let i = 0; i < nextSlots.length; i++) {
    const next = effectiveColor(nextSlots[i]);
    const prev = prevSlots ? effectiveColor(prevSlots[i]) : undefined;
    if (next !== prev) renders.push({ index: i, color: next });
  }

  // Brightness: only meaningful from LIT slots. An OFF slot (unassigned agent
  // slot) still carries b:0, but that's not a real brightness value -- with
  // fewer than six active tasks the common case, letting an OFF slot's b:0
  // win would blank the whole deck while the rest of the keys stay lit.
  const lit = nextSlots.filter((s) => typeof s?.b === "number" && effectiveColor(s) !== OFF);
  // Compare the CLAMPED/rounded percentages, not raw floats: two slots that round to
  // the same 0..100 value produce identical output, so float jitter between them must
  // not trip a spurious "diverged" warning.
  const values = [...new Set(lit.map((s) => clampBrightness(s.b)))];
  const diverged = values.length > 1;

  let brightness = null;
  if (lit.length > 0) {
    const nextB = clampBrightness(lit[0].b);
    const prevLit = (prevSlots ?? []).filter((s) => typeof s?.b === "number" && effectiveColor(s) !== OFF);
    const prevB = prevLit.length > 0 ? clampBrightness(prevLit[0].b) : null;
    if (nextB !== prevB) brightness = nextB;
  }

  return { renders, brightness, diverged };
}
