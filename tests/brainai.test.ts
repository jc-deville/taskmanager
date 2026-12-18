import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptAll, acceptSuggestion, addSuggestions, chat, loadSuggestions, parseSuggestions, reviewBoard, reviewBrain as reviewBrainFn, type AiRun } from "../src/ai";
import * as brain from "../src/brain";
import { triagePrompt } from "../src/scan";
import { createItem } from "../src/store";

const project = join(import.meta.dir, "..");
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "tm-bai-"));
  brain.saveProjectPage(dir, { name: "Site A", facts: [{ k: "Voltage", v: "13.8 kV", verify: true }, { k: "Size", v: "4 blocks" }] });
  return dir;
};
const reply = (text: string): AiRun => async () => ({ ok: true, output: text });
const sg = (list: unknown[]) => `Done.\n<suggestions>${JSON.stringify(list)}</suggestions>\nok`;
const logSg = { kind: "log", value: "Vendor thread on switchgear lead time", project: "Site A", logKind: "email", date: "2026-12-10", body: "Lead time is 30 weeks.", contacts: ["Pat Example"], ref: "msg-1", link: "https://example.com/m/1", reason: "Two replies on 10 Dec" };
const contactSg = { kind: "contact", value: "Pat Example", org: "Example Co", role: "Project manager", email: "pat@example.com", project: "Site A", estimated: true, reason: "Signs as PM and sets the schedule" };

test("a brain suggestion changes nothing until it is accepted", async () => {
  const dir = setup();
  const made = await chat(dir, project, reply(sg([contactSg, logSg])), "log that", []);
  expect(made.suggestions).toHaveLength(2);
  expect(brain.listContacts(dir)).toHaveLength(0);
  expect(brain.listLog(dir)).toHaveLength(0);
});

test("accepting a contact with an estimated role marks it and links it to the project", async () => {
  const dir = setup();
  const [s] = (await chat(dir, project, reply(sg([contactSg])), "x", [])).suggestions;
  expect(acceptSuggestion(dir, s.id)).toBeNull();
  const c = brain.listContacts(dir)[0];
  expect(c).toMatchObject({ name: "Pat Example", role: "Project manager (est.)", org: "Example Co", email: "pat@example.com" });
  expect(brain.getProjectPage(dir, "site-a")!.contacts).toEqual([c.id]);
  expect(c.projects).toEqual(["site-a"]);
});

test("a suggestion for a known contact fills blanks and never overwrites", async () => {
  const dir = setup();
  const known = brain.saveContact(dir, { name: "Pat Example", role: "Owner's rep", org: "" });
  const [s] = (await chat(dir, project, reply(sg([contactSg])), "x", [])).suggestions;
  acceptSuggestion(dir, s.id);
  const c = brain.getContact(dir, known.id)!;
  expect(c.role).toBe("Owner's rep");
  expect(c.org).toBe("Example Co");
  expect(brain.listContacts(dir)).toHaveLength(1);
});

test("a log suggestion names the contacts it knows, and one message is logged once", async () => {
  const dir = setup();
  const pat = brain.saveContact(dir, { name: "Pat Example" });
  const [s] = (await chat(dir, project, reply(sg([logSg])), "x", [])).suggestions;
  acceptSuggestion(dir, s.id);
  const [e] = brain.listLog(dir);
  expect(e).toMatchObject({ kind: "email", project: "Site A", ref: "msg-1", contacts: [pat.id] });
  const again = await chat(dir, project, reply(sg([logSg])), "x", []);
  expect(again.suggestions).toHaveLength(0);
});

test("a fact suggestion updates the project page and clears its verify flag", async () => {
  const dir = setup();
  const [s] = (await chat(dir, project, reply(sg([{ kind: "fact", project: "Site A", key: "voltage", value: "34.5 kV", reason: "Stated in the one-line" }])), "x", [])).suggestions;
  acceptSuggestion(dir, s.id);
  expect(brain.getProjectPage(dir, "site-a")!.facts).toEqual([{ k: "Voltage", v: "34.5 kV" }, { k: "Size", v: "4 blocks" }]);
});

test("a suggestion for a missing project page or an unknown project is dropped", async () => {
  const dir = setup();
  const r = await chat(dir, project, reply(sg([{ kind: "fact", project: "Nowhere", key: "x", value: "y", reason: "r" }, { ...logSg, project: "Nowhere" }])), "x", []);
  expect(r.suggestions).toHaveLength(0);
});

test("accept all adds contacts before the log entries that name them", async () => {
  const dir = setup();
  await chat(dir, project, reply(sg([logSg, contactSg])), "x", []);
  expect(acceptAll(dir)).toEqual({ accepted: 2, skipped: 0 });
  expect(brain.listLog(dir)[0].contacts).toEqual([brain.listContacts(dir)[0].id]);
});

test("chat and review are shown the project pages, contacts and log", async () => {
  const dir = setup();
  brain.saveContact(dir, { name: "Pat Example", role: "PM" });
  brain.saveLogEntry(dir, { title: "Kickoff call", project: "Site A", kind: "call" });
  let seen = "";
  const run: AiRun = async (p) => ((seen = p), { ok: true, output: "ok" });
  await chat(dir, project, run, "q", []);
  for (const want of ["Voltage: 13.8 kV (?)", "Pat Example", "Kickoff call"]) expect(seen).toContain(want);
  seen = "";
  createItem(dir, { title: "Call Pat", project: "Site A" });
  await reviewBoard(dir, project, run);
  expect(seen).toContain("Pat Example");
});

test("the scan prompt lists the project pages and known contacts, and its brain block becomes pending suggestions", () => {
  const dir = setup();
  brain.saveContact(dir, { name: "Pat Example", email: "pat@example.com" });
  const p = triagePrompt(project, dir);
  expect(p).toContain("Site A | active");
  expect(p).toContain("pat@example.com");
  const out = `<proposals>[]</proposals>\n<brain>${JSON.stringify([logSg, { kind: "status", itemId: "x", value: "Done" }])}</brain>`;
  const found = parseSuggestions(out, "brain").filter((s) => ["log", "fact", "contact"].includes(s.kind));
  addSuggestions(dir, found, "scan");
  expect(loadSuggestions(dir).map((s) => [s.kind, s.source])).toEqual([["log", "scan"]]);
});

test("a brain refresh proposes only brain additions from the board and replaces its own earlier suggestions", async () => {
  const dir = setup();
  const it = createItem(dir, { title: "Order switchgear", project: "Site A", status: "Done", body: "Spoke to Pat Example, the vendor PM." });
  let seen = "";
  const first: AiRun = async (p) => ((seen = p), { ok: true, output: sg([{ ...logSg, ref: `item:${it.id}:Done`, contacts: [] }, contactSg, { kind: "status", itemId: it.id, value: "To do", reason: "not a brain kind" }]) });
  const made = await reviewBrainFn(dir, project, first);
  expect(seen).toContain("Spoke to Pat Example");
  expect(made.map((s) => s.kind).sort()).toEqual(["contact", "log"]);
  expect(made.every((s) => s.source === "brain")).toBe(true);
  expect(brain.listLog(dir)).toHaveLength(0);
  await reviewBrainFn(dir, project, async () => ({ ok: true, output: sg([{ ...contactSg, value: "Sam Example", email: "sam@example.com" }]) }));
  expect(loadSuggestions(dir).map((s) => s.value)).toEqual(["Sam Example"]);
});
