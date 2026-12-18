import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as brain from "../src/brain";
import * as store from "../src/store";
import { createServer } from "../src/server";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tm-brain-"));
});

test("a project page round-trips its facts and joins the board's project list", () => {
  const page = brain.saveProjectPage(dir, { name: "Site A", facts: [{ k: "Size", v: "4 blocks" }, { k: "Voltage", v: "13.8 kV", verify: true }] });
  expect(brain.getProjectPage(dir, page.id)).toEqual(page);
  expect(store.loadConfig(dir).projects).toContain("Site A");
});

test("brain files are written only inside the notes directory", () => {
  brain.saveProjectPage(dir, { name: "Site A" });
  const c = brain.saveContact(dir, { name: "Pat Example" });
  brain.saveLogEntry(dir, { title: "Kickoff call", kind: "call" });
  brain.saveDiagram(dir, "site-a", { nodes: [] });
  expect(readdirSync(dir).sort()).toEqual(["config.json", "contacts", "log", "projects"]);
  expect(existsSync(join(dir, "contacts", `${c.id}.md`))).toBe(true);
});

test("an id that is not a kebab-case slug is refused", () => {
  for (const bad of ["../x", "A b", "x/y", ""]) {
    expect(() => brain.getProjectPage(dir, bad)).toThrow("Invalid id");
    expect(() => brain.getContact(dir, bad)).toThrow("Invalid id");
    expect(() => brain.getDiagram(dir, bad)).toThrow("Invalid id");
    expect(() => brain.deleteLogEntry(dir, bad)).toThrow("Invalid id");
  }
});

test("deleting a contact takes it off projects, log entries and items", () => {
  const c = brain.saveContact(dir, { name: "Pat Example" });
  const keep = brain.saveContact(dir, { name: "Sam Example" });
  const page = brain.saveProjectPage(dir, { name: "Site A", contacts: [c.id, keep.id] });
  const e = brain.saveLogEntry(dir, { title: "Call", contacts: [c.id, keep.id] });
  const item = store.createItem(dir, { title: "Follow up", project: "Site A" });
  store.updateItem(dir, item.id, { contacts: [c.id, keep.id] });
  brain.deleteContact(dir, c.id);
  expect(brain.getContact(dir, c.id)).toBeNull();
  expect(brain.getProjectPage(dir, page.id)!.contacts).toEqual([keep.id]);
  expect(brain.getLogEntry(dir, e.id)!.contacts).toEqual([keep.id]);
  expect(store.getItem(dir, item.id)!.contacts).toEqual([keep.id]);
});

test("a saved diagram reads back unchanged and drops connections to missing nodes", () => {
  const d = { nodes: [{ id: "a", label: "Gen", kind: "box", x: 10, y: 20 }, { id: "b", label: "Switchgear", kind: "box", x: 200, y: 20 }], edges: [{ from: "a", to: "b", label: "13.8 kV" }] };
  brain.saveDiagram(dir, "site-a", d);
  expect(brain.getDiagram(dir, "site-a")).toEqual(d);
  brain.saveDiagram(dir, "site-a", { nodes: d.nodes, edges: [...d.edges, { from: "a", to: "gone", label: "" }] });
  expect(brain.getDiagram(dir, "site-a").edges).toEqual(d.edges);
});

test("log entries list newest first and filter by project and contact", () => {
  brain.saveLogEntry(dir, { title: "Old", date: "2026-01-01", project: "Site A", contacts: ["pat"] });
  brain.saveLogEntry(dir, { title: "New", date: "2026-02-01", project: "Site A" });
  brain.saveLogEntry(dir, { title: "Other", date: "2026-03-01", project: "Site B" });
  expect(brain.listLog(dir, { project: "Site A" }).map((e) => e.title)).toEqual(["New", "Old"]);
  expect(brain.listLog(dir, { contact: "pat" }).map((e) => e.title)).toEqual(["Old"]);
});

test("the brain endpoints refuse a bad id with 400", async () => {
  const server = createServer(dir, 0);
  try {
    const base = `http://127.0.0.1:${server.port}`;
    expect((await fetch(`${base}/api/pages/BAD_ID`)).status).toBe(400);
    const made = await fetch(`${base}/api/pages`, { method: "POST", body: JSON.stringify({ name: "Site A" }) });
    expect(made.status).toBe(201);
    expect((await fetch(`${base}/api/pages/site-a/diagram`)).status).toBe(200);
  } finally {
    server.stop(true);
  }
});
