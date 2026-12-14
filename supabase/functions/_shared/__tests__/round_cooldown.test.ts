import { describe, expect, it } from "vitest";
import { roundHalfAway } from "../round";
import { resetWaitMinutes } from "../demo/cooldown";

describe("roundHalfAway matches Postgres ROUND(numeric)", () => {
  it("rounds halves away from zero", () => {
    expect(roundHalfAway(-2.25, 1)).toBe(-2.3);
    expect(roundHalfAway(2.25, 1)).toBe(2.3);
    expect(roundHalfAway(2.15, 1)).toBe(2.2); // 2.15 is 2.1499999… as a float
    expect(roundHalfAway(-0.04, 1)).toBe(-0);
    expect(roundHalfAway(0.6667, 3)).toBe(0.667);
  });
});

describe("Reset Demo cooldown", () => {
  const now = new Date("2026-12-14T15:00:00Z");
  it("waits 10 minutes after a rebuild", () => {
    expect(resetWaitMinutes(null, now)).toBe(0);
    expect(resetWaitMinutes("2026-12-14T14:59:30Z", now)).toBe(10);
    expect(resetWaitMinutes("2026-12-14T14:52:00Z", now)).toBe(2);
    expect(resetWaitMinutes("2026-12-14T14:50:00Z", now)).toBe(0);
    expect(resetWaitMinutes("2026-12-14T12:00:00Z", now)).toBe(0);
  });
});
