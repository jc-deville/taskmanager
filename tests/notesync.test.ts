import { test, expect } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptSuggestion, loadSuggestions, type AiRun } from "../src/ai";
import * as brain from "../src/brain";
import { findChanges, syncNotes } from "../src/notesync";
import { loadConfig, saveConfig } from "../src/store";

const project = join(import.meta.dir, "..");
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "tm-ns-"));
  const folder = mkdtempSync(join(tmpdir(), "tm-notes-"));
  mkdirSync(join(folder, "acme", "site-a"), { recursive: true });
  saveConfig(dir, { ...loadConfig(dir), projectFolders: [folder] });
  brain.saveProjectPage(dir, { name: "Site A", facts: [{ k: "Size", v: "4 blocks" }] });
  return { dir, note: join(folder, "acme", "site-a", "calls.md") };
};
const sg = (list: unknown[]) => `<suggestions>${JSON.stringify(list)}</suggestions>\nRead 1 file.`;
const logSg = { kind: "log", value: "Call with vendor", project: "Site A", logKind: "call", body: "Agreed 30 weeks.", reason: "Call notes", file: "acme/site-a/calls.md" };

test("a new note is read once and its suggestions name the file they came from", async () => {
  const { dir, note } = setup();
  writeFileSync(note, "# 2026-12-10 call\nAgreed 30 weeks lead time.\n");
  let seen = "";
  const run: AiRun = async (p) => ((seen = p), { ok: true, output: sg([logSg]) });
  const r = await syncNotes(dir, project, run);
  expect(r).toEqual({ files: 1, suggestions: 1, remaining: 0 });
  expect(seen).toContain("=== file: acme/site-a/calls.md");
  expect(seen).toContain("Agreed 30 weeks lead time.");
  const [s] = loadSuggestions(dir);
  expect(s).toMatchObject({ kind: "log", source: "notes", reason: "Call notes [acme/site-a/calls.md]" });
  expect(s.ref).toStartWith("note:0:acme/site-a/calls.md:");
  expect(await syncNotes(dir, project, run)).toEqual({ files: 0, suggestions: 0, remaining: 0 });
});

test("when a note grows, only the added text is sent", async () => {
  const { dir, note } = setup();
  writeFileSync(note, "OLD LINE about the first call\n");
  await syncNotes(dir, project, async () => ({ ok: true, output: sg([]) }));
  appendFileSync(note, "NEW LINE about the second call\n");
  let seen = "";
  await syncNotes(dir, project, async (p) => ((seen = p), { ok: true, output: sg([]) }));
  expect(seen).toContain("NEW LINE");
  expect(seen).not.toContain("OLD LINE");
  expect(seen).toContain("only the text added since last time");
});

test("a failed run leaves the notes unread, and a suggestion naming another file is dropped", async () => {
  const { dir, note } = setup();
  writeFileSync(note, "call notes\n");
  await expect(syncNotes(dir, project, async () => ({ ok: false, output: "boom" }))).rejects.toThrow("boom");
  expect(findChanges(dir, project)).toHaveLength(1);
  const r = await syncNotes(dir, project, async () => ({ ok: true, output: sg([logSg, { ...logSg, file: "other/file.md" }, { ...logSg, file: undefined }]) }));
  expect(r.suggestions).toBe(1);
  expect(findChanges(dir, project)).toHaveLength(0);
});

test("an accepted project status suggestion changes the page, and nothing changes before", async () => {
  const { dir, note } = setup();
  writeFileSync(note, "Customer cancelled the site.\n");
  await syncNotes(dir, project, async () => ({ ok: true, output: sg([{ kind: "pstatus", project: "Site A", value: "cancelled", reason: "Said so", file: "acme/site-a/calls.md" }]) }));
  expect(brain.getProjectPage(dir, "site-a")!.status).toBe("active");
  acceptSuggestion(dir, loadSuggestions(dir)[0].id);
  expect(brain.getProjectPage(dir, "site-a")!.status).toBe("cancelled");
});

test("at most five files are read at a time and the rest are counted", async () => {
  const { dir, note } = setup();
  for (let i = 0; i < 7; i++) writeFileSync(note.replace("calls", `n${i}`), `note ${i}\n`);
  const r = await syncNotes(dir, project, async () => ({ ok: true, output: sg([]) }));
  expect(r).toEqual({ files: 5, suggestions: 0, remaining: 2 });
});
