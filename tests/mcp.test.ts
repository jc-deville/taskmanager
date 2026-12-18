import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSuggestions } from "../src/ai";
import * as brain from "../src/brain";
import { handle } from "../src/mcp";
import { createItem } from "../src/store";

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "tm-mcp-"));
  const p = brain.saveProjectPage(dir, { name: "Site A", status: "active", facts: [{ k: "Go-live", v: "2027-03" }] });
  const c = brain.saveContact(dir, { name: "Pat Example", org: "Example Co", role: "Owner rep", email: "pat@example.com", projects: [p.id] });
  brain.saveProjectPage(dir, { ...p, contacts: [c.id] });
  brain.saveLogEntry(dir, { title: "Kickoff call", kind: "call", project: "Site A", contacts: [c.id], date: "2026-12-01" });
  createItem(dir, { title: "Send quote", project: "Site A" });
  return dir;
};
const call = (dir: string, name: string, args: object = {}) => {
  const r = handle(dir, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })!;
  return { err: !!r.result.isError, out: r.result.content[0].text as string };
};

test("lists its tools and ignores notifications", () => {
  const dir = setup();
  expect(handle(dir, { method: "notifications/initialized" })).toBeNull();
  const names = handle(dir, { id: 1, method: "tools/list" })!.result.tools.map((t: any) => t.name);
  expect(names).toContain("get_project");
  expect(names).toContain("suggest_log_entry");
});

test("get_project joins facts, people, tasks and log", () => {
  const dir = setup();
  const r = JSON.parse(call(dir, "get_project", { project: "site" }).out);
  expect(r.facts[0].v).toBe("2027-03");
  expect(r.people[0].name).toBe("Pat Example");
  expect(r.openTasks[0].title).toBe("Send quote");
  expect(r.recentLog[0].title).toBe("Kickoff call");
});

test("search finds a contact by email and an unknown project is an error, not a crash", () => {
  const dir = setup();
  expect(JSON.parse(call(dir, "search", { query: "pat@example.com" }).out).contacts).toHaveLength(1);
  expect(call(dir, "get_project", { project: "Nowhere" }).err).toBe(true);
});

test("suggest tools only queue: nothing is saved until the PM accepts", () => {
  const dir = setup();
  const r = JSON.parse(call(dir, "suggest_log_entry", { project: "Site A", title: "Agreed scope", kind: "decision", people: "Pat Example" }).out);
  expect(r.queued).toBe(true);
  expect(loadSuggestions(dir).filter((s) => s.kind === "log")).toHaveLength(1);
  expect(brain.listLog(dir)).toHaveLength(1); // still just the kickoff call
  expect(JSON.parse(call(dir, "suggest_task", { title: "Call back", project: "Site A" }).out).queued).toBe(true);
});
