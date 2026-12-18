import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as store from "../src/store";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tm-"));
});

const proposal = (emailId: string): store.EmailProposal => ({
  emailId,
  subject: "Please review the PLC submittal",
  from: "a@example.com",
  title: "Review PLC submittal",
  summary: "Customer wants comments by Friday.",
});

test("email action lands in the Inbox, not the board", () => {
  const [item] = store.ingestEmails(dir, [proposal("e1")]);
  expect(item.status).toBe("Inbox");
  expect(item.links[0].kind).toBe("email");
  expect(store.listItems(dir).filter((i) => i.status !== "Inbox")).toHaveLength(0);
  expect(store.acceptItem(dir, item.id).status).toBe("To do");
});

test("an email is proposed only once", () => {
  store.ingestEmails(dir, [proposal("e1")]);
  expect(store.ingestEmails(dir, [proposal("e1")])).toHaveLength(0);
  expect(store.listItems(dir)).toHaveLength(1);
});

test("a rejected email is not proposed again", () => {
  const [item] = store.ingestEmails(dir, [proposal("e1")]);
  store.rejectItem(dir, item.id);
  expect(store.ingestEmails(dir, [proposal("e1")])).toHaveLength(0);
  expect(store.listItems(dir)).toHaveLength(0);
});

test("every item has exactly one project and one status", () => {
  const item = store.createItem(dir, { title: "No project", status: "Bogus" });
  expect(item.project).toBe("Unassigned");
  expect(store.loadConfig(dir).statuses).toContain(item.status);
  const saved = store.getItem(dir, item.id)!;
  expect(saved.project).toBeTruthy();
  expect(saved.status).toBe("Inbox");
});

test("board grouping: each item belongs to the column of its status and filters by project", () => {
  store.createItem(dir, { title: "A", project: "Alpha", status: "To do" });
  store.createItem(dir, { title: "B", project: "Beta", status: "Done" });
  const items = store.listItems(dir);
  const col = (s: string, p?: string) => items.filter((i) => i.status === s && (!p || i.project === p));
  expect(col("To do").map((i) => i.title)).toEqual(["A"]);
  expect(col("To do", "Beta")).toHaveLength(0);
  expect(store.loadConfig(dir).projects).toEqual(expect.arrayContaining(["Alpha", "Beta"]));
});

test("notes are stored as Markdown in the item file", () => {
  const item = store.createItem(dir, { title: "Notes", body: "# Heading\n\nSome **bold** text" });
  const raw = readFileSync(join(dir, "items", `${item.id}.md`), "utf8");
  expect(raw).toContain("# Heading\n\nSome **bold** text");
  expect(store.getItem(dir, item.id)!.body).toContain("Some **bold** text");
  expect(Bun.markdown.html(item.body)).toContain("<strong>bold</strong>");
});

test("subtasks can be added and checked off", () => {
  const item = store.createItem(dir, { title: "Parent", body: "Intro text" });
  store.addSubtask(dir, item.id, "First");
  store.addSubtask(dir, item.id, "Second");
  let subs = store.parseSubtasks(store.getItem(dir, item.id)!.body);
  expect(subs.map((s) => s.done)).toEqual([false, false]);
  store.toggleSubtask(dir, item.id, 1);
  subs = store.parseSubtasks(store.getItem(dir, item.id)!.body);
  expect(subs.map((s) => s.done)).toEqual([false, true]);
  expect(store.getItem(dir, item.id)!.body).toContain("Intro text");
});

test("links keep file paths exactly as entered", () => {
  const path = "C:\\Users\\me\\OneDrive - Acme\\Projects\\Plan [v2].xlsx";
  const item = store.createItem(dir, { title: "Linked", links: [{ kind: "file", ref: path, label: "Plan" }] });
  expect(store.getItem(dir, item.id)!.links[0]).toEqual({ kind: "file", ref: path, label: "Plan" });
});

test("edits are written to the item's file", () => {
  const item = store.createItem(dir, { title: "Move me", status: "To do" });
  store.updateItem(dir, item.id, { status: "In progress" });
  expect(readFileSync(join(dir, "items", `${item.id}.md`), "utf8")).toContain("status: In progress");
});

test("markdown files are listed and edits save to the same file", () => {
  writeFileSync(join(dir, "reminder.md"), "old");
  expect(store.listNoteFiles(dir)).toContain("reminder.md");
  store.writeNoteFile(dir, "reminder.md", "new");
  expect(readFileSync(join(dir, "reminder.md"), "utf8")).toBe("new");
  expect(store.listNoteFiles(dir).filter((f) => f === "reminder.md")).toHaveLength(1);
});

test("files outside the notes directory are refused", () => {
  const outside = join(dir, "..", "tm-outside.md");
  writeFileSync(outside, "secret");
  expect(() => store.readNoteFile(dir, "../tm-outside.md")).toThrow();
  expect(() => store.writeNoteFile(dir, "../tm-outside.md", "x")).toThrow();
  expect(() => store.readNoteFile(dir, outside)).toThrow();
  expect(readFileSync(outside, "utf8")).toBe("secret");
  expect(existsSync(join(dir, "..", "tm-outside.md"))).toBe(true);
});

/* ---------- adding an Inbox item to an existing item ---------- */

const inboxItem = (emailId = "m1", extra: Partial<store.EmailProposal> = {}) =>
  store.ingestEmails(dir, [{ ...proposal(emailId), title: "Send revised drawings", summary: "They need rev C by Monday.", webLink: "https://mail.example/m1", ...extra }])[0];

test("adding an Inbox item as a subtask gives the existing item one unchecked subtask with its title", () => {
  const target = store.createItem(dir, { title: "Alpha submittal", body: "Intro\n- [x] Done already" });
  const inbox = inboxItem();
  const merged = store.mergeItem(dir, inbox.id, target.id, "subtask");
  const subs = store.parseSubtasks(merged.body);
  expect(subs.map((s) => [s.text, s.done])).toEqual([["Done already", true], ["Send revised drawings", false]]);
  expect(merged.body).toContain("Intro");
});

test("adding an Inbox item as a subtask keeps the Inbox item's notes under the new subtask", () => {
  const target = store.createItem(dir, { title: "Alpha submittal", body: "Intro\n- [ ] First step\n  its own note" });
  const inbox = inboxItem();
  const merged = store.mergeItem(dir, inbox.id, target.id, "subtask");
  const [first, added] = store.parseSubtasks(merged.body);
  expect(first.notes).toBe("its own note");
  expect(added.text).toBe("Send revised drawings");
  expect(added.done).toBe(false);
  expect(added.notes).toContain("They need rev C by Monday.");
  expect(added.notes).toContain("From a@example.com");
});

test("a subtask's notes are the indented lines directly under its checkbox line", () => {
  const body = "Intro\n- [ ] one\n  detail a\n\n  detail b\n- [x] two\nafter the list\n  - [ ] nested";
  const subs = store.parseSubtasks(body);
  expect(subs.map((s) => s.text)).toEqual(["one", "two", "nested"]);
  expect(subs[0].notes).toBe("detail a\n\ndetail b");
  expect(subs[1].notes).toBe("");
  expect(subs[2].notes).toBe("");
  // checking a subtask off leaves its notes in place
  const item = store.createItem(dir, { title: "Notes on subtasks", body });
  const toggled = store.toggleSubtask(dir, item.id, 0);
  expect(store.parseSubtasks(toggled.body)[0]).toMatchObject({ done: true, notes: "detail a\n\ndetail b" });
});

test("adding an Inbox item as information puts its title and notes in the existing item's notes", () => {
  const target = store.createItem(dir, { title: "Alpha submittal", body: "Intro" });
  const inbox = inboxItem();
  const merged = store.mergeItem(dir, inbox.id, target.id, "note");
  expect(merged.body).toContain("Intro");
  expect(merged.body).toContain("Send revised drawings");
  expect(merged.body).toContain("They need rev C by Monday.");
  expect(store.parseSubtasks(merged.body)).toHaveLength(0);
});

test("adding an Inbox item keeps its source links on the existing item once", () => {
  const link = { kind: "email" as const, ref: "https://mail.example/m1", label: "x" };
  const target = store.createItem(dir, { title: "T", links: [link] });
  const inbox = inboxItem();
  const merged = store.mergeItem(dir, inbox.id, target.id, "note");
  expect(merged.links.filter((l) => l.ref === link.ref)).toHaveLength(1);
  const other = store.createItem(dir, { title: "Other" });
  const inbox2 = inboxItem("m2", { webLink: "https://mail.example/m2" });
  expect(store.mergeItem(dir, inbox2.id, other.id, "subtask").links.map((l) => l.ref)).toEqual(["https://mail.example/m2"]);
});

test("an Inbox item that was added to another item leaves the Inbox and is not proposed again", () => {
  const target = store.createItem(dir, { title: "T" });
  const inbox = inboxItem();
  store.mergeItem(dir, inbox.id, target.id, "subtask");
  expect(store.getItem(dir, inbox.id)).toBeNull();
  expect(store.listItems(dir).filter((i) => i.status === "Inbox")).toHaveLength(0);
  expect(store.ingestEmails(dir, [proposal("m1")])).toHaveLength(0);
});

test("adding to a missing item, to itself or to another Inbox item is refused and leaves the Inbox item", () => {
  const inbox = inboxItem();
  const otherInbox = inboxItem("m2");
  expect(() => store.mergeItem(dir, inbox.id, "no-such-item", "note")).toThrow(/Invalid/);
  expect(() => store.mergeItem(dir, inbox.id, inbox.id, "note")).toThrow(/Invalid/);
  expect(() => store.mergeItem(dir, inbox.id, otherInbox.id, "note")).toThrow(/Invalid/);
  expect(store.getItem(dir, inbox.id)?.status).toBe("Inbox");
});

test("only an Inbox item can be added to another item", () => {
  const a = store.createItem(dir, { title: "A" });
  const b = store.createItem(dir, { title: "B" });
  expect(() => store.mergeItem(dir, a.id, b.id, "note")).toThrow(/Invalid/);
  expect(store.getItem(dir, a.id)).not.toBeNull();
});

test("an email's message id is kept on its source link, and a Teams message's is not", () => {
  const [mail] = store.ingestEmails(dir, [{ ...proposal("m1"), internetMessageId: "<a@example.com>" }]);
  expect(mail.links[0].msgId).toBe("<a@example.com>");
  const [chat] = store.ingestEmails(dir, [{ ...proposal("t1"), source: "teams", internetMessageId: "<b@example.com>" }]);
  expect(chat.links[0].msgId).toBeUndefined();
});
