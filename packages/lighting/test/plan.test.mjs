import { test } from "node:test";
import assert from "node:assert/strict";
import { planLighting, OFF } from "../src/plan.js";

const slot = (id, c, b = 1, e = 1) => ({ id, c, b, e, s: 0, sk: 0, sa: 0 });
const six = (c, b = 1, e = 1) => Array.from({ length: 6 }, (_, i) => slot(i, c, b, e));

test("first frame renders every slot and sets brightness", () => {
  const p = planLighting(null, six(0xffffff, 1));
  assert.equal(p.renders.length, 6);
  assert.equal(p.renders[0].color, 0xffffff);
  assert.equal(p.brightness, 100);
  assert.equal(p.diverged, false);
});

test("brightness-only change issues NO renders", () => {
  const prev = six(0xffffff, 1);
  const p = planLighting(prev, six(0xffffff, 0.5));
  assert.deepEqual(p.renders, [], "brightness-only must not re-render keys");
  assert.equal(p.brightness, 50);
});

test("colour change on one slot renders only that slot", () => {
  const prev = six(0xffffff, 1);
  const next = six(0xffffff, 1);
  next[2] = slot(2, 0x304ffe, 1);
  const p = planLighting(prev, next);
  assert.equal(p.renders.length, 1);
  assert.deepEqual(p.renders[0], { index: 2, color: 0x304ffe });
  assert.equal(p.brightness, null, "unchanged brightness must not be re-sent");
});

test("identical frame produces no work at all", () => {
  const prev = six(0x00ff4c, 0.8);
  const p = planLighting(prev, six(0x00ff4c, 0.8));
  assert.deepEqual(p.renders, []);
  assert.equal(p.brightness, null);
});

test("c=0 or e=0 means OFF, and OFF is distinct from black", () => {
  const prev = six(0xffffff, 1);
  const next = six(0, 1, 0); // zeroed frame, as the app sends before real state
  const p = planLighting(prev, next);
  assert.equal(p.renders.length, 6);
  assert.equal(p.renders[0].color, OFF);
  assert.notEqual(OFF, 0x000000, "OFF must not collide with a real black colour");
});

test("null slots are treated as OFF", () => {
  const p = planLighting(null, [null, null, null, null, null, null]);
  assert.equal(p.renders.length, 6);
  assert.ok(p.renders.every((r) => r.color === OFF));
  assert.equal(p.brightness, null, "no slot carries brightness");
});

test("divergent per-slot brightness is flagged, not silently averaged", () => {
  const next = six(0xffffff, 1);
  next[3] = slot(3, 0xffffff, 0.2);
  const p = planLighting(null, next);
  assert.equal(p.diverged, true);
});

test("brightness is clamped and rounded to 0..100", () => {
  assert.equal(planLighting(null, six(0xffffff, 0.375)).brightness, 38);
  assert.equal(planLighting(null, six(0xffffff, 2)).brightness, 100);
  assert.equal(planLighting(null, six(0xffffff, -1)).brightness, 0);
});

test("brightness ignores an unassigned OFF slot 0 and comes from the lit slots", () => {
  const next = [slot(0, 0, 0, 0), ...Array.from({ length: 5 }, (_, i) => slot(i + 1, 0xffffff, 0.8))];
  const p = planLighting(null, next);
  assert.equal(p.brightness, 80);
  assert.equal(p.diverged, false);
});

test("brightness is null when every slot is OFF", () => {
  const next = six(0, 1, 0); // e=0 on all slots -> all OFF
  const p = planLighting(null, next);
  assert.equal(p.brightness, null);
});

test("diverged is true only when lit slots disagree on brightness", () => {
  const next = [
    slot(0, 0, 0, 0), // OFF, must not participate
    slot(1, 0xffffff, 0.8),
    slot(2, 0xffffff, 0.2),
    slot(3, 0xffffff, 0.8),
    slot(4, 0xffffff, 0.8),
    slot(5, 0xffffff, 0.8),
  ];
  const p = planLighting(null, next);
  assert.equal(p.diverged, true);
});

test("coalescing holds for a mixed OFF/lit frame sent twice in a row", () => {
  const mixed = [slot(0, 0, 0, 0), ...Array.from({ length: 5 }, (_, i) => slot(i + 1, 0xffffff, 0.8))];
  const first = planLighting(null, mixed);
  assert.equal(first.brightness, 80);
  const second = planLighting(mixed, mixed);
  assert.deepEqual(second.renders, []);
  assert.equal(second.brightness, null);
});
