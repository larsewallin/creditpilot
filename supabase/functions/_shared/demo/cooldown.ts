/** Minutes between two Reset Demo presses (the daily refresh is not limited). */
export const RESET_COOLDOWN_MINUTES = 10;

/** Whole minutes a visitor must still wait before Reset Demo, 0 when it may run now. */
export function resetWaitMinutes(lastRebuild: string | null, now: Date): number {
  if (!lastRebuild) return 0;
  const since = (now.getTime() - Date.parse(lastRebuild)) / 60_000;
  if (!Number.isFinite(since) || since < 0 || since >= RESET_COOLDOWN_MINUTES) return 0;
  return Math.max(1, Math.ceil(RESET_COOLDOWN_MINUTES - since));
}
