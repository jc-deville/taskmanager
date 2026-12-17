import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as store from "../src/store";
import { calendarArgs, createCalendarSync, loadCalendar, saveCalendar, todayView, type CalendarEvent } from "../src/calendar";
import { createServer } from "../src/server";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tm-cal-"));
});

const NOW = new Date(2026, 11, 4, 10, 0);
const at = (h: number, day = 4) => new Date(2026, 11, day, h).toISOString();
const event = (id: string, startH: number, endH: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  subject: `Meeting ${id}`,
  start: at(startH),
  end: at(endH),
  allDay: false,
  location: "",
  webLink: `https://outlook.office.com/calendar/item/${id}`,
  ...extra,
});
const reply = (events: unknown[]) => ({ ok: true, output: `Found ${events.length}.\n<events>${JSON.stringify(events)}</events>` });

/* ---------- calendar sync ---------- */

test("the calendar sync may read the calendar and nothing else", () => {
  const args = calendarArgs("prompt");
  const allowed = args.slice(args.indexOf("--allowedTools") + 1);
  expect(allowed.some((t) => t.endsWith("outlook_calendar_search"))).toBe(true);
  for (const t of allowed) expect(t).toMatch(/outlook_calendar_search$|^ToolSearch$/);
  expect(allowed.join(" ")).not.toMatch(/create|update|delete|respond|send/i);
});

test("a failed calendar sync keeps the last good events", async () => {
  const good = event("a", 9, 10);
  const first = await createCalendarSync(dir, async () => reply([good])).sync();
  expect(first.status).toBe("done");
  expect(loadCalendar(dir).events.map((e) => e.id)).toEqual(["a"]);

  const failures = [
    async () => ({ ok: false, output: "SCAN FAILED: tool denied" }),
    async () => {
      throw new Error("claude is not installed");
    },
    async () => ({ ok: true, output: "no events block here" }),
  ];
  for (const run of failures) {
    const s = await createCalendarSync(dir, run).sync();
    expect(s.status).toBe("error");
    expect(loadCalendar(dir).events.map((e) => e.id)).toEqual(["a"]);
  }
});

test("the calendar cache file is ignored by git", async () => {
  const proc = Bun.spawn(["git", "check-ignore", "-q", "notes/calendar.json"], { cwd: join(import.meta.dir, ".."), stdout: "ignore", stderr: "ignore" });
  expect(await proc.exited).toBe(0);
});

/* ---------- linking items to events ---------- */

test("linking a calendar event stores its id, title, start and web link on the item", () => {
  saveCalendar(dir, [event("e1", 14, 15)]);
  const item = store.createItem(dir, { title: "Prep for design review" });
  const linked = store.linkCalendarEvent(dir, item.id, "e1");
  expect(linked.links).toEqual([
    { kind: "calendar", ref: "https://outlook.office.com/calendar/item/e1", label: "Meeting e1", eventId: "e1", start: at(14) },
  ]);
  expect(store.getItem(dir, item.id)!.links[0].eventId).toBe("e1");
  expect(() => store.linkCalendarEvent(dir, item.id, "nope")).toThrow(/Invalid/);
});

test("a calendar link points at the event's web link in Outlook", () => {
  saveCalendar(dir, [event("e1", 14, 15), event("e2", 16, 17, { webLink: "javascript:alert(1)" })]);
  const item = store.createItem(dir, { title: "x" });
  expect(store.linkCalendarEvent(dir, item.id, "e1").links[0].ref).toBe("https://outlook.office.com/calendar/item/e1");
  const unsafe = store.linkCalendarEvent(dir, item.id, "e2").links.find((l) => l.eventId === "e2")!;
  expect(unsafe.ref).toMatch(/^https:\/\/outlook\.office\.com\/calendar\/item\//);
});

test("removing a calendar link keeps the item's other links, notes and subtasks", () => {
  saveCalendar(dir, [event("e1", 14, 15)]);
  const item = store.createItem(dir, {
    title: "x",
    body: "Some notes\n- [ ] a step\n",
    links: [{ kind: "url", ref: "https://example.com", label: "Spec" }],
  });
  store.linkCalendarEvent(dir, item.id, "e1");
  const after = store.unlinkCalendarEvent(dir, item.id, "e1");
  expect(after.links).toEqual([{ kind: "url", ref: "https://example.com", label: "Spec" }]);
  expect(after.body).toContain("Some notes");
  expect(store.parseSubtasks(after.body)).toHaveLength(1);
});

test("a scan's suggested calendar event waits for the PM to confirm it", () => {
  saveCalendar(dir, [event("e1", 14, 15)]);
  const base = { subject: "Agenda", from: "a@example.com", title: "Send the agenda" };
  const { created } = store.ingestMessages(dir, [
    { ...base, emailId: "m1", calendarEventId: "e1" },
    { ...base, emailId: "m2", calendarEventId: "not-an-event" },
  ]);
  const [one, two] = created;
  expect(one.links.some((l) => l.kind === "calendar")).toBe(false);
  expect(one.suggestedEvent?.eventId).toBe("e1");
  expect(two.suggestedEvent).toBeUndefined();

  const confirmed = store.confirmSuggestedEvent(dir, one.id);
  expect(confirmed.links.some((l) => l.kind === "calendar" && l.eventId === "e1")).toBe(true);
  expect(confirmed.suggestedEvent).toBeUndefined();

  const { created: more } = store.ingestMessages(dir, [{ ...base, emailId: "m3", calendarEventId: "e1" }]);
  const dismissed = store.dismissSuggestedEvent(dir, more[0].id);
  expect(dismissed.links.some((l) => l.kind === "calendar")).toBe(false);
  expect(dismissed.suggestedEvent).toBeUndefined();
});

/* ---------- today view ---------- */

test("the today view lists events starting or in progress today in time order", () => {
  const events = [
    event("late", 16, 17),
    event("early", 8, 9),
    event("overnight", 22, 23, { start: at(22, 3), end: at(2, 4) }), // started yesterday, still running
    event("yesterday", 9, 10, { start: at(9, 3), end: at(10, 3) }),
    event("tomorrow", 9, 10, { start: at(9, 5), end: at(10, 5) }),
  ];
  const view = todayView(events, [], NOW);
  expect(view.map((e) => e.id)).toEqual(["overnight", "early", "late"]);
});

test("the today view highlights an event with a linked item not in Done and lists the item", () => {
  saveCalendar(dir, [event("e1", 11, 12), event("e2", 13, 14)]);
  const open = store.createItem(dir, { title: "Prep slides", status: "In progress" });
  store.linkCalendarEvent(dir, open.id, "e1");
  const view = todayView(loadCalendar(dir).events, store.listItems(dir), NOW);
  const e1 = view.find((e) => e.id === "e1")!;
  expect(e1.highlighted).toBe(true);
  expect(e1.items.map((i) => i.title)).toEqual(["Prep slides"]);
  expect(view.find((e) => e.id === "e2")!.highlighted).toBe(false);
});

test("the today view does not highlight an event whose linked items are all Done", () => {
  saveCalendar(dir, [event("e1", 11, 12)]);
  const done = store.createItem(dir, { title: "Prep slides", status: "Done" });
  store.linkCalendarEvent(dir, done.id, "e1");
  const [e1] = todayView(loadCalendar(dir).events, store.listItems(dir), NOW);
  expect(e1.highlighted).toBe(false);
  expect(e1.items).toEqual([]);
});

/* ---------- over HTTP ---------- */

test("linking an event over HTTP shows the item under it in the calendar response", async () => {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).toISOString();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 13).toISOString();
  writeFileSync(join(dir, "calendar.json"), JSON.stringify({ syncedAt: now.toISOString(), events: [{ ...event("h1", 12, 13), start, end }] }));
  const server = createServer(dir, 0, undefined, async () => ({ ok: false, output: "SCAN FAILED: test" }));
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const item = await (await fetch(`${base}/api/items`, { method: "POST", body: JSON.stringify({ title: "Bring the drawings" }) })).json();
    const linked = await fetch(`${base}/api/items/${item.id}/calendar`, { method: "POST", body: JSON.stringify({ eventId: "h1" }) });
    expect(linked.status).toBe(200);
    const cal = await (await fetch(`${base}/api/calendar`)).json();
    expect(cal.today[0].highlighted).toBe(true);
    expect(cal.today[0].items[0].id).toBe(item.id);
    const bad = await fetch(`${base}/api/items/${item.id}/calendar`, { method: "POST", body: JSON.stringify({ eventId: "zzz" }) });
    expect(bad.status).toBe(400);
    const gone = await fetch(`${base}/api/items/${item.id}/calendar?eventId=h1`, { method: "DELETE" });
    expect(((await gone.json()) as any).links).toEqual([]);
  } finally {
    server.stop(true);
  }
});
