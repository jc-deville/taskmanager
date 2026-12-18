import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { addProject, listItems, validId, type Item } from "./store";
import { serializeItem } from "./store";

/**
 * The project brain: one page per project (facts, contacts, diagram), people you deal with, and a log of calls,
 * meetings and notes. Everything is a plain file under the notes directory, which is git-ignored.
 *   projects/<id>.md  projects/<id>.diagram.json  contacts/<id>.md  log/<id>.md
 */

export type Fact = { k: string; v: string; /** True while the value still needs checking (for example read from a photo). */ verify?: boolean };
export type ProjectPage = { id: string; name: string; status: string; facts: Fact[]; contacts: string[]; body: string };
export type Contact = { id: string; name: string; org: string; role: string; email: string; phone: string; projects: string[]; body: string };
export const LOG_KINDS = ["note", "call", "meeting", "decision", "email", "teams"];
export type LogEntry = { id: string; kind: string; title: string; date: string; project: string; contacts: string[]; link: string; /** The email or Teams message this entry came from, so one message is logged once. */ ref: string; body: string };
export type DiagramNode = { id: string; label: string; kind: string; x: number; y: number };
export type Diagram = { nodes: DiagramNode[]; edges: { from: string; to: string; label: string }[] };
export const PROJECT_STATUSES = ["active", "planned", "cancelled"];

const oneLine = (s: unknown) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
const list = (s: unknown): string[] => (Array.isArray(s) ? s : String(s ?? "").split(",")).map((x) => oneLine(x)).filter(Boolean);

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

function checkId(id: string): string {
  if (!validId(id)) throw new Error("Invalid id");
  return id;
}

/** Reads never create the folder (each filesystem call is slow on a synced drive); a missing folder is just empty. */
function names(dir: string, name: string): string[] {
  try {
    return readdirSync(join(dir, name));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Front matter lines of "key: value" (a "fact" line holds JSON), then the Markdown body. */
function parseDoc(text: string): { meta: Record<string, string>; facts: Fact[]; body: string } {
  const m = text.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n?\n?([\s\S]*)$/);
  if (!m) throw new Error("File has no front matter");
  const meta: Record<string, string> = {};
  const facts: Fact[] = [];
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(": ");
    const key = i < 0 ? line.replace(/:$/, "") : line.slice(0, i);
    const value = i < 0 ? "" : line.slice(i + 2);
    if (key === "fact") facts.push(JSON.parse(value));
    else meta[key] = value;
  }
  return { meta, facts, body: m[2] };
}

function writeDoc(path: string, lines: string[], body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, ["---", ...lines, "---", "", body].join("\n"));
}

/* ---------- project pages ---------- */

const projectPath = (dir: string, id: string) => join(dir, "projects", `${checkId(id)}.md`);

export function listProjectPages(dir: string): ProjectPage[] {
  return names(dir, "projects")
    .filter((f) => f.endsWith(".md"))
    .map((f) => getProjectPage(dir, f.slice(0, -3))!)
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

const pageFrom = (id: string, text: string): ProjectPage => {
  const { meta, facts, body } = parseDoc(text);
  return { id, name: meta.name ?? id, status: meta.status ?? "active", facts, contacts: list(meta.contacts), body };
};
export function getProjectPage(dir: string, id: string): ProjectPage | null {
  const p = projectPath(dir, id);
  return existsSync(p) ? pageFrom(id, readFileSync(p, "utf8")) : null;
}

/** Create or replace a project page. The page's name is also added to the board's project list so items can use it. */
export function saveProjectPage(dir: string, input: Partial<ProjectPage> & { id?: string; name: string }): ProjectPage {
  const name = oneLine(input.name);
  if (!name) throw new Error("Invalid: a project needs a name");
  const id = input.id ?? (slug(name) || "project");
  const page: ProjectPage = {
    id,
    name,
    status: PROJECT_STATUSES.includes(String(input.status)) ? String(input.status) : "active",
    facts: (input.facts ?? []).map((f) => ({ k: oneLine(f.k), v: oneLine(f.v), ...(f.verify ? { verify: true } : {}) })).filter((f) => f.k || f.v),
    contacts: list(input.contacts),
    body: input.body ?? "",
  };
  writeDoc(
    projectPath(dir, id),
    [`name: ${page.name}`, `status: ${page.status}`, `contacts: ${page.contacts.join(",")}`, ...page.facts.map((f) => `fact: ${JSON.stringify(f)}`)],
    page.body,
  );
  addProject(dir, page.name);
  return page;
}

export function deleteProjectPage(dir: string, id: string): void {
  for (const p of [projectPath(dir, id), diagramPath(dir, id)]) if (existsSync(p)) rmSync(p);
}

/* ---------- diagrams ---------- */

const diagramPath = (dir: string, id: string) => join(dir, "projects", `${checkId(id)}.diagram.json`);

export function getDiagram(dir: string, id: string): Diagram {
  const p = diagramPath(dir, id);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : { nodes: [], edges: [] };
}

/** Save a diagram. A connection to a node that is not in the diagram is dropped. */
export function saveDiagram(dir: string, id: string, input: Partial<Diagram>): Diagram {
  const nodes = (input.nodes ?? []).map((n) => ({ id: oneLine(n.id), label: oneLine(n.label), kind: oneLine(n.kind) || "box", x: Math.round(Number(n.x) || 0), y: Math.round(Number(n.y) || 0) })).filter((n) => n.id);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = (input.edges ?? []).filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => ({ from: e.from, to: e.to, label: oneLine(e.label) }));
  const d = { nodes, edges };
  mkdirSync(dirname(diagramPath(dir, id)), { recursive: true });
  writeFileSync(diagramPath(dir, id), JSON.stringify(d, null, 2));
  return d;
}

/* ---------- contacts ---------- */

const contactPath = (dir: string, id: string) => join(dir, "contacts", `${checkId(id)}.md`);

const contactFrom = (id: string, text: string): Contact => {
  const { meta, body } = parseDoc(text);
  return { id, name: meta.name ?? id, org: meta.org ?? "", role: meta.role ?? "", email: meta.email ?? "", phone: meta.phone ?? "", projects: list(meta.projects), body };
};
export function getContact(dir: string, id: string): Contact | null {
  const p = contactPath(dir, id);
  return existsSync(p) ? contactFrom(id, readFileSync(p, "utf8")) : null;
}

export function listContacts(dir: string): Contact[] {
  return names(dir, "contacts")
    .filter((f) => f.endsWith(".md"))
    .map((f) => getContact(dir, f.slice(0, -3))!)
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function saveContact(dir: string, input: Partial<Contact> & { name: string }): Contact {
  const name = oneLine(input.name);
  if (!name) throw new Error("Invalid: a contact needs a name");
  const id = input.id ?? `${slug(name) || "contact"}-${Math.random().toString(16).slice(2, 8)}`;
  const c: Contact = { id, name, org: oneLine(input.org), role: oneLine(input.role), email: oneLine(input.email), phone: oneLine(input.phone), projects: list(input.projects), body: input.body ?? "" };
  writeDoc(contactPath(dir, id), [`name: ${c.name}`, `org: ${c.org}`, `role: ${c.role}`, `email: ${c.email}`, `phone: ${c.phone}`, `projects: ${c.projects.join(",")}`], c.body);
  return c;
}

/** Delete a contact and take it off every project page, log entry and item that named it. */
export function deleteContact(dir: string, id: string): void {
  checkId(id);
  const p = contactPath(dir, id);
  if (existsSync(p)) rmSync(p);
  for (const page of listProjectPages(dir)) if (page.contacts.includes(id)) saveProjectPage(dir, { ...page, contacts: page.contacts.filter((c) => c !== id) });
  for (const e of listLog(dir)) if (e.contacts.includes(id)) saveLogEntry(dir, { ...e, contacts: e.contacts.filter((c) => c !== id) });
  for (const item of listItems(dir)) {
    if (item.contacts?.includes(id)) writeFileSync(join(dir, "items", `${item.id}.md`), serializeItem({ ...item, contacts: item.contacts.filter((c) => c !== id) } as Item));
  }
}

/* ---------- log ---------- */

const logPath = (dir: string, id: string) => join(dir, "log", `${checkId(id)}.md`);

const logFrom = (id: string, text: string): LogEntry => {
  const { meta, body } = parseDoc(text);
  return { id, kind: meta.kind ?? "note", title: meta.title ?? "", date: meta.date ?? "", project: meta.project ?? "", contacts: list(meta.contacts), link: meta.link ?? "", ref: meta.ref ?? "", body };
};
export function getLogEntry(dir: string, id: string): LogEntry | null {
  const p = logPath(dir, id);
  return existsSync(p) ? logFrom(id, readFileSync(p, "utf8")) : null;
}

/** Newest first. */
export function listLog(dir: string, filter: { project?: string; contact?: string } = {}): LogEntry[] {
  return names(dir, "log")
    .filter((f) => f.endsWith(".md"))
    .map((f) => getLogEntry(dir, f.slice(0, -3))!)
    .filter((e) => e && (!filter.project || e.project === filter.project) && (!filter.contact || e.contacts.includes(filter.contact)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

/** Every .md file of a folder, read at once (each read waits on a synced drive, and the waits overlap). */
async function readAll<T>(dir: string, name: string, build: (id: string, text: string) => T): Promise<T[]> {
  const files = names(dir, name).filter((f) => f.endsWith(".md"));
  return Promise.all(files.map(async (f) => build(f.slice(0, -3), await readFile(join(dir, name, f), "utf8"))));
}
export const listProjectPagesAsync = async (dir: string) => (await readAll(dir, "projects", pageFrom)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
export const listContactsAsync = async (dir: string) => (await readAll(dir, "contacts", contactFrom)).sort((a, b) => a.name.localeCompare(b.name));
export async function listLogAsync(dir: string, filter: { project?: string; contact?: string } = {}): Promise<LogEntry[]> {
  return (await readAll(dir, "log", logFrom))
    .filter((e) => (!filter.project || e.project === filter.project) && (!filter.contact || e.contacts.includes(filter.contact)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

export function saveLogEntry(dir: string, input: Partial<LogEntry> & { title: string }): LogEntry {
  const title = oneLine(input.title);
  if (!title) throw new Error("Invalid: write a title");
  const e: LogEntry = {
    id: input.id ?? `${slug(title) || "entry"}-${Math.random().toString(16).slice(2, 8)}`,
    kind: LOG_KINDS.includes(String(input.kind)) ? String(input.kind) : "note",
    title,
    date: oneLine(input.date) || new Date().toISOString().slice(0, 10),
    project: oneLine(input.project),
    contacts: list(input.contacts),
    link: oneLine(input.link),
    ref: oneLine(input.ref),
    body: input.body ?? "",
  };
  writeDoc(logPath(dir, e.id), [`kind: ${e.kind}`, `title: ${e.title}`, `date: ${e.date}`, `project: ${e.project}`, `contacts: ${e.contacts.join(",")}`, `link: ${e.link}`, `ref: ${e.ref}`], e.body);
  return e;
}

export function deleteLogEntry(dir: string, id: string): void {
  const p = logPath(dir, id);
  if (existsSync(p)) rmSync(p);
}
