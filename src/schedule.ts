export type AutoScan = {
  enabled: boolean;
  /** Minimum minutes between scans. */
  everyMinutes: number;
  /** Days of the week, 0 = Sunday. */
  days: number[];
  /** Local hour the window opens (inclusive) and closes (exclusive). */
  startHour: number;
  endHour: number;
};

export const DEFAULT_AUTOSCAN: AutoScan = {
  enabled: false,
  everyMinutes: 120,
  days: [1, 2, 3, 4, 5],
  startHour: 7,
  endHour: 18,
};

/** Is an automatic scan due at `now`? Uses the machine's local time. */
export function shouldScanNow(now: Date, lastScanAt: string, cfg: AutoScan): boolean {
  if (!cfg.enabled) return false;
  if (!cfg.days.includes(now.getDay())) return false;
  const hour = now.getHours();
  if (hour < cfg.startHour || hour >= cfg.endHour) return false;
  const last = lastScanAt ? Date.parse(lastScanAt) : 0;
  return now.getTime() - (Number.isNaN(last) ? 0 : last) >= cfg.everyMinutes * 60_000;
}
