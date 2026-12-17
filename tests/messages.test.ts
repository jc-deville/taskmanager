import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as store from "../src/store";

const tmp = () => mkdtempSync(join(tmpdir(), "tm-msg-"));

const teams = (id: string, extra: Partial<store.EmailProposal> = {}): store.EmailProposal => ({
  source: "teams",
  emailId: id,
  subject: "Alpha channel",
  from: "Miguel Grillo",
  title: "Confirm switchboard schedule",
  summary: "Miguel asked for the switchboard delivery date.",
  webLink: "https://teams.example/m/1",
  ...extra,
});

test("a Teams message about a tracked item is added to that item", () => {
  const dir = tmp();
  const existing = store.createItem(dir, { title: "Switchboard delivery", project: "Alpha", status: "To do", body: "- [ ] call vendor" });
  const r = store.ingestMessages(dir, [teams("m1", { relatedItemId: existing.id })]);
  expect(r.created).toHaveLength(0);
  expect(r.updated.map((i) => i.id)).toEqual([existing.id]);
  const after = store.getItem(dir, existing.id)!;
  expect(after.body).toContain("Miguel asked for the switchboard delivery date.");
  expect(after.links.some((l) => l.kind === "teams" && l.ref === "https://teams.example/m/1")).toBe(true);
  expect(store.parseSubtasks(after.body)).toHaveLength(1);
  expect(store.listItems(dir)).toHaveLength(1);
});

test("a Teams message about an unknown item becomes a new Inbox item", () => {
  const dir = tmp();
  const r = store.ingestMessages(dir, [teams("m2", { relatedItemId: "no-such-item" })]);
  expect(r.updated).toHaveLength(0);
  expect(r.created).toHaveLength(1);
  expect(r.created[0].status).toBe("Inbox");
  expect(r.created[0].links[0].kind).toBe("teams");
});

test("a scanned Teams message is not handled twice", () => {
  const dir = tmp();
  const existing = store.createItem(dir, { title: "Tracked", project: "P" });
  store.ingestMessages(dir, [teams("m3", { relatedItemId: existing.id }), teams("m4")]);
  const again = store.ingestMessages(dir, [teams("m3", { relatedItemId: existing.id }), teams("m4")]);
  expect(again.created).toHaveLength(0);
  expect(again.updated).toHaveLength(0);
  const body = store.getItem(dir, existing.id)!.body;
  expect(body.split("Miguel asked").length - 1).toBe(1);
  expect(store.listItems(dir)).toHaveLength(2);
});

test("a Teams id does not clash with an email id", () => {
  const dir = tmp();
  store.ingestEmails(dir, [{ emailId: "same-id", subject: "S", from: "f", title: "From email" }]);
  const r = store.ingestMessages(dir, [teams("same-id")]);
  expect(r.created).toHaveLength(1);
  expect(store.listItems(dir)).toHaveLength(2);
});

const tracked = (dir: string, status = "In progress") => store.createItem(dir, { title: "Switchboard delivery", project: "Alpha", status });

test("a message that shows a new status moves its related item and notes why", () => {
  const dir = tmp();
  const it = tracked(dir);
  const r = store.ingestMessages(dir, [teams("s1", { relatedItemId: it.id, suggestedStatus: "Waiting on others", statusReason: "Vendor said the date is unconfirmed" })]);
  const after = store.getItem(dir, it.id)!;
  expect(after.status).toBe("Waiting on others");
  expect(after.body).toContain("Status changed automatically from In progress to Waiting on others");
  expect(after.body).toContain("Vendor said the date is unconfirmed");
  expect(r.moved).toEqual([{ id: it.id, from: "In progress", to: "Waiting on others" }]);
});

test("a proposed status of Inbox or one not on the board leaves the status alone", () => {
  const dir = tmp();
  const it = tracked(dir);
  store.ingestMessages(dir, [teams("s2", { relatedItemId: it.id, suggestedStatus: "Inbox" }), teams("s3", { relatedItemId: it.id, suggestedStatus: "Cancelled" })]);
  expect(store.getItem(dir, it.id)!.status).toBe("In progress");
  expect(store.getItem(dir, it.id)!.body).not.toContain("Status changed automatically");
});

test("a scan does not reopen a Done item but still notes the message", () => {
  const dir = tmp();
  const it = tracked(dir, "Done");
  const r = store.ingestMessages(dir, [teams("s4", { relatedItemId: it.id, suggestedStatus: "In progress" })]);
  const after = store.getItem(dir, it.id)!;
  expect(after.status).toBe("Done");
  expect(after.body).toContain("Miguel asked for the switchboard delivery date.");
  expect(r.moved).toHaveLength(0);
});

test("with autoStatus off a scan leaves status unchanged", () => {
  const dir = tmp();
  const cfg = store.loadConfig(dir);
  store.saveConfig(dir, { ...cfg, autoStatus: false });
  const it = tracked(dir);
  store.ingestMessages(dir, [teams("s5", { relatedItemId: it.id, suggestedStatus: "Done" })]);
  expect(store.getItem(dir, it.id)!.status).toBe("In progress");
});

test("a message handled before still moves its related item once, without a second note", () => {
  const dir = tmp();
  const it = tracked(dir);
  store.ingestMessages(dir, [teams("h1", { relatedItemId: it.id })]); // an earlier scan only noted it
  const notes = (store.getItem(dir, it.id)!.body.match(/Update from Teams/g) ?? []).length;
  const r = store.ingestMessages(dir, [teams("h1", { relatedItemId: it.id, suggestedStatus: "Done", statusReason: "Vendor confirmed delivery" })]);
  expect(store.getItem(dir, it.id)!.status).toBe("Done");
  expect((store.getItem(dir, it.id)!.body.match(/Update from Teams/g) ?? []).length).toBe(notes);
  expect(r.moved).toHaveLength(1);
  // the PM moves the card back; the same message must not move it again
  store.updateItem(dir, it.id, { status: "In progress" });
  const again = store.ingestMessages(dir, [teams("h1", { relatedItemId: it.id, suggestedStatus: "Done" })]);
  expect(store.getItem(dir, it.id)!.status).toBe("In progress");
  expect(again.moved).toHaveLength(0);
});
