import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptAll, acceptSuggestion, chat, loadSuggestions, reviewBoard, READ_ONLY_TOOLS, type AiRun } from "../src/ai";
import { createServer } from "../src/server";
import { createItem, deleteItem, getItem, listItems, saveConfig, loadConfig } from "../src/store";

const project = join(import.meta.dir, "..");
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "tm-ai-"));
  saveConfig(dir, { ...loadConfig(dir), projects: ["Alpha", "Beta"] });
  return dir;
};
const reply = (text: string): AiRun => async () => ({ ok: true, output: text });
const suggest = (list: unknown[], pre = "Done.") => `${pre}\n<suggestions>${JSON.stringify(list)}</suggestions>\nReviewed.`;

test("a suggestion changes nothing until it is accepted", async () => {
  const dir = setup();
  const it = createItem(dir, { title: "Send quote", status: "Inbox" });
  const made = await reviewBoard(dir, project, reply(suggest([{ kind: "project", itemId: it.id, value: "Beta", reason: "Mentions Beta site" }])));
  expect(made).toHaveLength(1);
  expect(getItem(dir, it.id)!.project).toBe("Alpha");
  acceptSuggestion(dir, made[0].id);
  expect(getItem(dir, it.id)!.project).toBe("Beta");
  expect(loadSuggestions(dir)).toHaveLength(0);
});

test("a board review returns suggestions without changing any item", async () => {
  const dir = setup();
  const it = createItem(dir, { title: "Order parts", status: "To do", body: "notes\n" });
  const before = Bun.file(join(dir, "items", `${it.id}.md`));
  const text = await before.text();
  await reviewBoard(
    dir,
    project,
    reply(suggest([{ kind: "status", itemId: it.id, value: "Done", reason: "Delivered" }, { kind: "status", itemId: it.id, value: "Nonsense", reason: "bad" }, { kind: "project", itemId: "missing", value: "Alpha", reason: "x" }])),
  );
  expect(await before.text()).toBe(text);
  expect(loadSuggestions(dir)).toHaveLength(1); // unknown status and unknown item are dropped
});

test("an accepted suggestion writes its reason into the item's notes", async () => {
  const dir = setup();
  const it = createItem(dir, { title: "Call vendor", status: "To do" });
  const [s] = await reviewBoard(dir, project, reply(suggest([{ kind: "assignee", itemId: it.id, value: "Sam", reason: "Sam owns the vendor" }])));
  const out = acceptSuggestion(dir, s.id);
  expect(out.assignee).toBe("Sam");
  expect(out.body).toContain("Sam owns the vendor");
  expect(out.body).toContain("accepted AI suggestion");
});

test("chat runs with read-only tools only", async () => {
  const dir = setup();
  let seen: string[] = [];
  const run: AiRun = async (_p, tools) => {
    seen = tools;
    return { ok: true, output: "Two items are due." };
  };
  const r = await chat(dir, project, run, "What is due?", []);
  expect(r.reply).toBe("Two items are due.");
  expect(seen).toEqual(READ_ONLY_TOOLS);
  expect(seen.some((t) => /send|delete|create|update|reply|respond|move|label|draft/i.test(t))).toBe(false);
});

test("a change the chat proposes waits for approval", async () => {
  const dir = setup();
  const r = await chat(dir, project, reply("I can add that.\n" + suggest([{ kind: "create", value: "Book site visit", project: "Beta", due: "2026-12-20", reason: "You asked" }])), "add a site visit", []);
  expect(r.reply).not.toContain("<suggestions>");
  expect(r.suggestions).toHaveLength(1);
  expect(listItems(dir)).toHaveLength(0); // nothing created yet
  const made = acceptSuggestion(dir, r.suggestions[0].id);
  expect(made.title).toBe("Book site visit");
  expect(made.project).toBe("Beta");
  expect(made.status).toBe("Inbox");
});

test("the chat and review endpoints answer through the injected run", async () => {
  const dir = setup();
  const it = createItem(dir, { title: "Triage", status: "Inbox" });
  const server = createServer(dir, 0, undefined, undefined, reply(suggest([{ kind: "due", itemId: it.id, value: "2026-12-31", reason: "Stated deadline" }], "Hello")));
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", body: JSON.stringify(body) });
  expect((await post("/api/chat", { message: "" })).status).toBe(400);
  const c = await (await post("/api/chat", { message: "hi" })).json();
  expect(c.reply).toBe("Hello\n\nReviewed.");
  const list = (await (await fetch(base + "/api/suggestions")).json()).suggestions;
  expect(list).toHaveLength(1);
  const done = await post(`/api/suggestions/${list[0].id}/accept`, {});
  expect((await done.json()).due).toBe("2026-12-31");
  server.stop(true);
});

test("accepting a merge moves the item's notes and links onto the other item and removes it", async () => {
  const dir = setup();
  const keep = createItem(dir, { title: "Review submittal", status: "In progress", body: "Started review.\n", links: [{ kind: "email", ref: "a", label: "First" }] });
  const gone = createItem(dir, { title: "Submittal comments due", status: "Inbox", due: "2026-12-20", body: "Comments due Friday.\n", links: [{ kind: "email", ref: "b", label: "Second" }, { kind: "email", ref: "a", label: "First" }] });
  const other = createItem(dir, { title: "Unrelated", status: "To do" });
  const made = await reviewBoard(dir, project, reply(suggest([{ kind: "merge", itemId: gone.id, value: keep.id, reason: "Same submittal" }, { kind: "due", itemId: gone.id, value: "2026-12-30", reason: "x" }, { kind: "merge", itemId: other.id, value: other.id, reason: "self" }])));
  expect(made.filter((s) => s.kind === "merge")).toHaveLength(1); // a merge into itself is dropped
  expect(getItem(dir, gone.id)).not.toBeNull(); // nothing moved yet
  const out = acceptSuggestion(dir, made.find((s) => s.kind === "merge")!.id);
  expect(getItem(dir, gone.id)).toBeNull();
  expect(out.id).toBe(keep.id);
  expect(out.status).toBe("In progress");
  expect(out.due).toBe("2026-12-20");
  expect(out.body).toContain("Started review.");
  expect(out.body).toContain("Comments due Friday.");
  expect(out.body).toContain("Same submittal");
  expect(out.links.map((l) => l.ref)).toEqual(["a", "b"]);
  expect(loadSuggestions(dir)).toHaveLength(0); // the other suggestion about the removed item is gone too
});

test("chat is given the system status and the suggestions still pending", async () => {
  const dir = setup();
  const it = createItem(dir, { title: "Order parts", status: "To do" });
  await reviewBoard(dir, project, reply(suggest([{ kind: "due", itemId: it.id, value: "2026-12-31", reason: "Stated deadline" }])));
  let seen = "";
  const run: AiRun = async (p) => ((seen = p), { ok: true, output: "ok" });
  await chat(dir, project, run, "what is pending?", [], "Scan: running, never run");
  expect(seen).toContain("Scan: running, never run");
  expect(seen).toContain("To do: 1");
  expect(seen).toContain("Pending AI suggestions");
  expect(seen).toContain("Stated deadline");
});

test("accept all applies every pending suggestion, merges last, and counts the ones it skips", async () => {
  const dir = setup();
  const a = createItem(dir, { title: "Review drawings", status: "To do" });
  const b = createItem(dir, { title: "Drawing review comments", status: "Inbox" });
  const made = await reviewBoard(
    dir,
    project,
    reply(suggest([{ kind: "merge", itemId: b.id, value: a.id, reason: "Same review" }, { kind: "status", itemId: b.id, value: "To do", reason: "Accepted" }, { kind: "due", itemId: a.id, value: "2026-12-30", reason: "Stated deadline" }])),
  );
  expect(made).toHaveLength(3);
  expect(listItems(dir)).toHaveLength(2); // nothing applied yet
  const r = acceptAll(dir);
  expect(r).toEqual({ accepted: 3, skipped: 0 }); // the status change on b went in before the merge folded b away
  expect(getItem(dir, b.id)).toBeNull();
  expect(getItem(dir, a.id)!.due).toBe("2026-12-30");
  expect(loadSuggestions(dir)).toHaveLength(0);
});

test("accept all skips a suggestion whose item has gone and reports it", async () => {
  const dir = setup();
  const keep = createItem(dir, { title: "Keep me", status: "To do" });
  const gone = createItem(dir, { title: "Remove me", status: "To do" });
  await reviewBoard(dir, project, reply(suggest([{ kind: "due", itemId: keep.id, value: "2026-12-30", reason: "r" }, { kind: "due", itemId: gone.id, value: "2026-12-30", reason: "r" }])));
  deleteItem(dir, gone.id);
  expect(acceptAll(dir)).toEqual({ accepted: 1, skipped: 1 });
  expect(getItem(dir, keep.id)!.due).toBe("2026-12-30");
});
