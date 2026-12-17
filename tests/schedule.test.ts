import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shouldScanNow, DEFAULT_AUTOSCAN } from "../src/schedule";
import { loadConfig, saveConfig } from "../src/store";

const on = { ...DEFAULT_AUTOSCAN, enabled: true };
// Local-time dates: Wed 2026-12-02 and Sat 2026-12-05.
const wed = (h: number, m = 0) => new Date(2026, 11, 2, h, m);
const sat = (h: number) => new Date(2026, 11, 5, h, 0);

test("a scan is due inside the window after the interval", () => {
  expect(shouldScanNow(wed(10), "", on)).toBe(true);
  expect(shouldScanNow(wed(10), wed(7).toISOString(), on)).toBe(true);
});

test("no scan is due before the interval has passed", () => {
  expect(shouldScanNow(wed(10), wed(9, 30).toISOString(), on)).toBe(false);
});

test("no scan is due at weekends or outside working hours", () => {
  expect(shouldScanNow(sat(10), "", on)).toBe(false);
  expect(shouldScanNow(wed(3), "", on)).toBe(false);
  expect(shouldScanNow(wed(18), "", on)).toBe(false);
});

test("no scan is due while auto-scan is off", () => {
  expect(shouldScanNow(wed(10), "", { ...on, enabled: false })).toBe(false);
  expect(shouldScanNow(wed(10), "", DEFAULT_AUTOSCAN)).toBe(false);
});

test("auto-scan settings survive saving the config", () => {
  const dir = mkdtempSync(join(tmpdir(), "tm-sched-"));
  const cfg = loadConfig(dir);
  expect(cfg.autoScan?.enabled).toBe(false);
  saveConfig(dir, { ...cfg, autoScan: { ...DEFAULT_AUTOSCAN, enabled: true, everyMinutes: 30 } });
  saveConfig(dir, { ...loadConfig(dir), projects: ["Unassigned", "X"] });
  const again = loadConfig(dir);
  expect(again.autoScan?.enabled).toBe(true);
  expect(again.autoScan?.everyMinutes).toBe(30);
  expect(again.projects).toContain("X");
});
