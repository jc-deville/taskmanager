import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { addSuggestions, dataBlock, parseSuggestions, type AiRun } from "./ai";
import { loadConfig } from "./store";
import { loadProfile } from "./setup";

/**
 * Meeting and call notes the PM keeps as Markdown files in the project folders. A sync finds the files that are new or
 * changed since the last one, has Claude read only what was added, and turns it into suggestions the PM accepts.
 * The note files themselves are only ever read.
 */

const NOTE_EXT = new Set([".md", ".txt"]);
const MAX_FILE_BYTES = 300_000;
const MAX_CHARS = 12_000; // of new text sent for one file
export const FILES_PER_SYNC = 5;

export type NoteChange = {
  /** The note's path under its folder, shown to the PM and given to Claude. */
  rel: string;
  key: string;
  hash: string;
  /** The whole file, kept as the snapshot once it is processed. */
  text: string;
  /** What was added since the last sync (the whole file the first time or after a rewrite). */
  fresh: string;
};

/** The folders to read: `projectFolders` in the config, else the `projects` folder next to this one. */
export function noteFolders(dir: string, project: string): string[] {
  const cfg = loadConfig(dir).projectFolders;
  const list = cfg?.length ? cfg.map((p) => resolve(project, p)) : [resolve(project, "..", "projects")];
  return list.filter((p) => existsSync(p));
}

function walk(root: string, out: string[] = []): string[] {
  for (const name of readdirSync(root)) {
    if (name.startsWith(".") || name === "node_modules") continue;
    const full = join(root, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (NOTE_EXT.has(extname(name).toLowerCase()) && st.size <= MAX_FILE_BYTES) out.push(full);
  }
  return out;
}

async function walkAsync(root: string, out: string[] = []): Promise<string[]> {
  const entries = (await readdir(root, { withFileTypes: true })).filter((e) => !e.name.startsWith(".") && e.name !== "node_modules");
  await Promise.all(
    entries.map(async (e) => {
      const full = join(root, e.name);
      if (e.isDirectory()) await walkAsync(full, out);
      else if (NOTE_EXT.has(extname(e.name).toLowerCase()) && (await stat(full)).size <= MAX_FILE_BYTES) out.push(full);
    }),
  );
  return out;
}

const statePath = (dir: string) => join(dir, "notes-sync.json");
const snapDir = (dir: string) => join(dir, "notes-sync");
const snapPath = (dir: string, key: string) => join(snapDir(dir), createHash("sha1").update(key).digest("hex") + ".txt");
const loadState = (dir: string): Record<string, string> => {
  try {
    return existsSync(statePath(dir)) ? JSON.parse(readFileSync(statePath(dir), "utf8")) : {};
  } catch {
    return {};
  }
};

/** Note files that are new or changed since they were last processed, with the text added to each. Empty files are ignored. */
export function findChanges(dir: string, project: string): NoteChange[] {
  const state = loadState(dir);
  const out: NoteChange[] = [];
  noteFolders(dir, project).forEach((root, i) => {
    for (const full of walk(root)) {
      const text = readFileSync(full, "utf8");
      if (!text.trim()) continue;
      const key = `${i}:${relative(root, full).split(sep).join("/")}`;
      const hash = createHash("sha256").update(text).digest("hex");
      if (state[key] === hash) continue;
      const snap = existsSync(snapPath(dir, key)) ? readFileSync(snapPath(dir, key), "utf8") : "";
      const fresh = snap && text.startsWith(snap) ? text.slice(snap.length) : text;
      out.push({ rel: relative(root, full).split(sep).join("/"), key, hash, text, fresh });
    }
  });
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** The same as findChanges, but the folders are read at once and the server keeps answering other requests meanwhile. */
export async function findChangesAsync(dir: string, project: string): Promise<NoteChange[]> {
  const state = loadState(dir);
  const out: NoteChange[] = [];
  const roots = noteFolders(dir, project);
  await Promise.all(
    roots.map(async (root, i) => {
      await Promise.all(
        (await walkAsync(root)).map(async (full) => {
          const text = await readFile(full, "utf8");
          if (!text.trim()) return;
          const rel = relative(root, full).split(sep).join("/");
          const key = `${i}:${rel}`;
          const hash = createHash("sha256").update(text).digest("hex");
          if (state[key] === hash) return;
          const snap = existsSync(snapPath(dir, key)) ? readFileSync(snapPath(dir, key), "utf8") : "";
          out.push({ rel, key, hash, text, fresh: snap && text.startsWith(snap) ? text.slice(snap.length) : text });
        }),
      );
    }),
  );
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function markDone(dir: string, files: NoteChange[]): void {
  const state = loadState(dir);
  mkdirSync(snapDir(dir), { recursive: true });
  for (const f of files) {
    state[f.key] = f.hash;
    writeFileSync(snapPath(dir, f.key), f.text);
  }
  writeFileSync(statePath(dir), JSON.stringify(state, null, 2));
}

export function notesPrompt(project: string, dir: string, files: NoteChange[]): string {
  const head = readFileSync(join(project, "prompts", "notes.md"), "utf8").replace("{{about}}", () => loadProfile(dir).about);
  const blocks = files.map((f) => {
    const t = f.fresh.length > MAX_CHARS ? f.fresh.slice(-MAX_CHARS) : f.fresh;
    return `=== file: ${f.rel}${f.fresh !== f.text ? " (only the text added since last time)" : ""}${f.fresh.length > MAX_CHARS ? " (shortened to the latest part)" : ""}\n${t}\n=== end of ${f.rel}`;
  });
  return `${head}\n${dataBlock(dir, true)}\n\nNote files:\n\n${blocks.join("\n\n")}\n`;
}

export type SyncResult = { files: number; suggestions: number; remaining: number };

/** Read up to FILES_PER_SYNC changed note files and queue what Claude finds as suggestions. Files count as processed only if the run worked. */
export async function syncNotes(dir: string, project: string, run: AiRun): Promise<SyncResult> {
  const changes = findChanges(dir, project);
  const batch = changes.slice(0, FILES_PER_SYNC);
  if (!batch.length) return { files: 0, suggestions: 0, remaining: 0 };
  const r = await run(notesPrompt(project, dir, batch), []);
  if (!r.ok) throw new Error(r.output.split("\n").pop() || "Reading the notes failed");
  const counts: Record<string, number> = {};
  const found = parseSuggestions(r.output).flatMap((s) => {
    const f = batch.find((b) => b.rel === s.file);
    if (!f) return []; // a suggestion must say which of these files it came from
    const n = (counts[f.key] = (counts[f.key] ?? 0) + 1);
    return [{ ...s, reason: `${s.reason} [${f.rel}]`.trim(), ...(s.kind === "log" ? { ref: `note:${f.key}:${f.hash.slice(0, 8)}:${n}`, link: s.link || "" } : {}) }];
  });
  const made = addSuggestions(dir, found, "notes");
  markDone(dir, batch);
  return { files: batch.length, suggestions: made.length, remaining: changes.length - batch.length };
}
