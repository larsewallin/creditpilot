/**
 * Round half away from zero, like Postgres ROUND(numeric), so a figure computed in an agent and
 * the same figure computed by a view agree (2026-11 review: -2.25 was -2.2 in JS, -2.3 in SQL).
 * The tiny nudge absorbs binary float error (2.15 is stored as 2.1499999…).
 */
export function roundHalfAway(n: number, digits = 1): number {
  if (!Number.isFinite(n)) return n;
  const f = 10 ** digits;
  return (Math.sign(n) * Math.round(Math.abs(n) * f + 1e-9)) / f;
}
