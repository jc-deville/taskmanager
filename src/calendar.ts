import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Item, Link } from "./store";

export type CalendarEvent = {
  id: string;
  subject: string;
  /** ISO 8601 date-time with offset. */
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  /** Link that opens the event in Outlook. */
  webLink: string;
};
export type CalendarCache = { syncedAt: string; events: CalendarEvent[] };
export type CalendarSyncState = { status: "idle" | "running" | "done" | "error"; syncedAt: string; message: string };
export type CalendarRun = () => Promise<{ ok: boolean; output: string }>;
export type TodayEvent = CalendarEvent & { items: { id: string; title: string; status: string }[]; highlighted: boolean };

/** Past and future reach of a sync, in days. */
export const SYNC_PAST_DAYS = 7;
export const SYNC_AHEAD_DAYS = 14;

const TIMEOUT_MS = 5 * 60 * 1000;
const OUTLOOK = "mcp__claude_ai_Microsoft_365__";
const DAY_MS = 24 * 60 * 60 * 1000;

const cachePath = (dir: string) => join(dir, "calendar.json");

export function loadCalendar(dir: string): CalendarCache {
  try {
    if (existsSync(cachePath(dir))) {
      const c = JSON.parse(readFileSync(cachePath(dir), "utf8"));
      return { syncedAt: String(c.syncedAt ?? ""), events: Array.isArray(c.events) ? c.events : [] };
    }
  } catch {
    /* an unreadable cache is treated as empty; the next sync rewrites it */
  }
  return { syncedAt: "", events: [] };
}

export function saveCalendar(dir: string, events: CalendarEvent[], syncedAt = new Date().toISOString()): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(cachePath(dir), JSON.stringify({ syncedAt, events }, null, 2));
}

export function findEvent(dir: string, id: string): CalendarEvent | undefined {
  return loadCalendar(dir).events.find((e) => e.id === id);
}

/** An Outlook link for an event, falling back to a generated one when the connector gave none or gave an unsafe one. */
function outlookLink(e: { id: string; webLink?: unknown }): string {
  const w = typeof e.webLink === "string" ? e.webLink.trim() : "";
  return /^https:\/\//i.test(w) ? w : `https://outlook.office.com/calendar/item/${encodeURIComponent(e.id)}`;
}

/** Read the events block of a sync's reply. Entries without an id, a subject or a valid start are dropped. */
export function parseEvents(output: string): CalendarEvent[] {
  const m = output.match(/<events>([\s\S]*?)<\/events>/);
  if (!m) throw new Error("The calendar sync returned no events block");
  const list = JSON.parse(m[1].replace(/^\s*```(?:json)?|```\s*$/g, "").trim());
  if (!Array.isArray(list)) throw new Error("Events were not a list");
  const events: CalendarEvent[] = [];
  for (const e of list) {
    if (!e || typeof e.id !== "string" || !e.id || typeof e.subject !== "string" || Number.isNaN(Date.parse(e.start))) continue;
    const end = Number.isNaN(Date.parse(e.end)) ? e.start : e.end;
    events.push({
      id: e.id,
      subject: e.subject.replace(/[\r\n]+/g, " ").trim() || "(no subject)",
      start: e.start,
      end,
      allDay: e.allDay === true,
      location: typeof e.location === "string" ? e.location.replace(/[\r\n]+/g, " ").trim() : "",
      webLink: outlookLink(e),
    });
  }
  return events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** The source link an item holds for an event. */
export function calendarLink(e: CalendarEvent): Link {
  return { kind: "calendar", ref: outlookLink(e), label: e.subject, eventId: e.id, start: e.start };
}

/** Command line of the headless sync: it may search the calendar and load that tool, and nothing that writes. */
export function calendarArgs(prompt: string): string[] {
  return ["claude", "-p", prompt, "--allowedTools", `${OUTLOOK}outlook_calendar_search`, "ToolSearch"];
}

function calendarPrompt(project: string, now = new Date()): string {
  const base = readFileSync(join(project, "prompts", "calendar.md"), "utf8");
  const from = new Date(now.getTime() - SYNC_PAST_DAYS * DAY_MS).toISOString();
  const to = new Date(now.getTime() + SYNC_AHEAD_DAYS * DAY_MS).toISOString();
  return `${base}\nNow: ${now.toISOString()}\nTime zone offset of this machine (minutes behind UTC): ${now.getTimezoneOffset()}\nRead events from ${from} to ${to}.\n`;
}

/** Runs the calendar read headlessly with Claude Code, limited to searching Outlook's calendar. */
export function claudeCalendarRun(project: string): CalendarRun {
  return async () => {
    const proc = Bun.spawn(calendarArgs(calendarPrompt(project)), { cwd: project, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    clearTimeout(timer);
    const output = (out || err).trim();
    if (code !== 0 || /SYNC FAILED/i.test(output.split("\n").pop() ?? "")) return { ok: false, output };
    return { ok: true, output };
  };
}

/** One calendar sync at a time. A sync that fails in any way leaves the cached events as they were. */
export function createCalendarSync(dir: string, run: CalendarRun) {
  let state: CalendarSyncState = { status: "idle", syncedAt: loadCalendar(dir).syncedAt, message: "" };
  let inFlight: Promise<CalendarSyncState> | null = null;

  const attempt = async (): Promise<CalendarSyncState> => {
    state = { ...state, status: "running", message: "" };
    try {
      const r = await run();
      if (!r.ok) throw new Error(r.output.split("\n").pop() || "The calendar sync failed");
      const events = parseEvents(r.output);
      const syncedAt = new Date().toISOString();
      saveCalendar(dir, events, syncedAt);
      state = { status: "done", syncedAt, message: `${events.length} events` };
    } catch (e) {
      state = { ...state, status: "error", message: (e as Error).message };
    }
    return state;
  };

  return {
    state: (): CalendarSyncState => ({ ...state }),
    /** Start a sync, or join the one already running. */
    sync(): Promise<CalendarSyncState> {
      if (!inFlight) inFlight = attempt().finally(() => (inFlight = null));
      return inFlight;
    },
  };
}

/** Today's events with the items linked to each. An event is highlighted while a linked item is not in Done. */
export function todayView(events: CalendarEvent[], items: Item[], now = new Date()): TodayEvent[] {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return events
    .filter((e) => {
      const start = Date.parse(e.start);
      const end = Math.max(Date.parse(e.end), start);
      return start < dayEnd && (start >= dayStart || end > dayStart);
    })
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .map((e) => {
      const linked = items
        .filter((i) => i.status !== "Done" && i.links.some((l) => l.kind === "calendar" && l.eventId === e.id))
        .map((i) => ({ id: i.id, title: i.title, status: i.status }));
      return { ...e, items: linked, highlighted: linked.length > 0 };
    });
}
