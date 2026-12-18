import { readFile, readdir } from "node:fs/promises";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync, statSync } from "node:fs";
import { join, resolve, sep, relative, extname } from "node:path";
import { randomBytes } from "node:crypto";
import { DEFAULT_AUTOSCAN, type AutoScan } from "./schedule";
import { calendarLink, findEvent } from "./calendar";
import { validMessageId } from "./outlook";

export type Link = {
  kind: "email" | "teams" | "file" | "url" | "calendar";
  ref: string;
  label: string;
  /** Email links only: the internet message id, which classic Outlook uses to find the message. */
  msgId?: string;
  /** Calendar links only: the event's id and start time. */
  eventId?: string;
  start?: string;
};
export type Item = {
  id: string;
  title: string;
  project: string;
  status: string;
  due: string;
  /** Who the item is with (the PM or someone else); empty when nobody is named. */
  assignee?: string;
  /** Ids of contacts (see brain.ts) this item involves. */
  contacts?: string[];
  emailId: string;
  links: Link[];
  body: string;
  /** A calendar event a scan proposed for this Inbox item; it becomes a link only when the PM confirms it. */
  suggestedEvent?: Link;
};
export type Config = {
  statuses: string[];
  projects: string[];
  autoScan?: AutoScan;
  /** When false, a scan only adds notes to related items and never moves them between statuses. On unless set to false. */
  autoStatus?: boolean;
  /** Folders of Markdown meeting and call notes to read, relative to this project. Defaults to the "projects" folder beside it. */
  projectFolders?: string[];
};
/** A subtask is a checkbox line; the indented lines directly under it are its own notes. */
export type Subtask = { index: number; text: string; done: boolean; notes: string };
export type EmailProposal = {
  /** Where the message came from. Defaults to email. */
  source?: "email" | "teams";
  /** Id of an item already tracked that this message is about; the message is added to it instead of becoming a new item. */
  relatedItemId?: string;
  /** With relatedItemId: the status the message shows that item to be in. Applied only if it is a board status other than Inbox. */
  suggestedStatus?: string;
  /** Why the message shows that status, written into the item's note. */
  statusReason?: string;
  emailId: string;
  /** Id of a calendar event the message is about; offered to the PM as a link, never added unasked. */
  calendarEventId?: string;
  subject: string;
  from: string;
  title: string;
  summary?: string;
  project?: string;
  due?: string;
  webLink?: string;
  /** The email's internet message id (not for Teams). */
  internetMessageId?: string;
};

export const INBOX = "Inbox";
export const DEFAULT_CONFIG: Config = {
  statuses: [INBOX, "To do", "In progress", "Waiting on others", "Done"],
  projects: ["Unassigned"],
  autoScan: DEFAULT_AUTOSCAN,
};

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const EDITABLE = new Set([".md", ".txt"]);

export function validId(id: string): boolean {
  return ID_PATTERN.test(id);
}

/** Resolve a path relative to the notes directory, or throw if it would leave it. */
export function safeResolve(dir: string, rel: string): string {
  const root = resolve(dir);
  const full = resolve(root, rel);
  if (full !== root && !full.startsWith(root + sep)) throw new Error("Path is outside the notes directory");
  return full;
}

export function loadConfig(dir: string): Config {
  const p = join(dir, "config.json");
  if (!existsSync(p)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(p, JSON.stringify(DEFAULT_CONFIG, null, 2));
    return structuredClone(DEFAULT_CONFIG);
  }
  const c = JSON.parse(readFileSync(p, "utf8"));
  return {
    statuses: c.statuses ?? DEFAULT_CONFIG.statuses,
    projects: c.projects ?? DEFAULT_CONFIG.projects,
    autoScan: { ...DEFAULT_AUTOSCAN, ...(c.autoScan ?? {}) },
    autoStatus: c.autoStatus !== false,
    ...(Array.isArray(c.projectFolders) ? { projectFolders: c.projectFolders.map(String) } : {}),
  };
}

export function saveConfig(dir: string, config: Config): void {
  writeFileSync(join(dir, "config.json"), JSON.stringify(config, null, 2));
}

const oneLine = (s: unknown) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();

export function serializeItem(item: Item): string {
  const lines = [
    "---",
    `id: ${item.id}`,
    `title: ${oneLine(item.title)}`,
    `project: ${oneLine(item.project)}`,
    `status: ${oneLine(item.status)}`,
    `due: ${oneLine(item.due)}`,
    ...(item.assignee ? [`assignee: ${oneLine(item.assignee)}`] : []),
    ...(item.contacts?.length ? [`contacts: ${item.contacts.join(",")}`] : []),
    `emailId: ${oneLine(item.emailId)}`,
    ...item.links.map((l) => `link: ${JSON.stringify(l)}`),
    ...(item.suggestedEvent ? [`suggest: ${JSON.stringify(item.suggestedEvent)}`] : []),
    "---",
    "",
    item.body,
  ];
  return lines.join("\n");
}

export function parseItem(text: string): Item {
  const m = text.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n?\n?([\s\S]*)$/);
  if (!m) throw new Error("Item file has no front matter");
  const item: Item = { id: "", title: "", project: "", status: "", due: "", emailId: "", links: [], body: m[2] };
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(": ");
    const key = i < 0 ? line.replace(/:$/, "") : line.slice(0, i);
    const value = i < 0 ? "" : line.slice(i + 2);
    if (key === "link") item.links.push(JSON.parse(value));
    else if (key === "suggest") item.suggestedEvent = JSON.parse(value);
    else if (key === "contacts") item.contacts = value.split(",").map((c) => c.trim()).filter(Boolean);
    else if (["id", "title", "project", "status", "due", "emailId", "assignee"].includes(key)) (item as any)[key] = value;
  }
  return item;
}

export function parseSubtasks(body: string): Subtask[] {
  const out: Subtask[] = [];
  let cur: Subtask | null = null;
  let blanks = 0;
  for (const line of body.split("\n")) {
    const m = line.match(/^\s*[-*] \[( |x|X)\] (.*)$/);
    if (m) {
      cur = { index: out.length, text: m[2], done: m[1] !== " ", notes: "" };
      out.push(cur);
      blanks = 0;
    } else if (line.trim() === "") {
      if (cur) blanks++;
    } else if (cur && /^\s/.test(line)) {
      cur.notes += (cur.notes ? "\n".repeat(blanks + 1) : "") + line.replace(/^(?: {1,2}|\t)/, "");
      blanks = 0;
    } else {
      cur = null;
      blanks = 0;
    }
  }
  return out;
}

function itemsDir(dir: string) {
  const d = join(dir, "items");
  mkdirSync(d, { recursive: true });
  return d;
}
const itemPath = (dir: string, id: string) => {
  if (!validId(id)) throw new Error("Invalid item id");
  return join(itemsDir(dir), `${id}.md`);
};

function normalise(dir: string, item: Item, cfg: Config = loadConfig(dir)): Item {
  return {
    ...item,
    project: oneLine(item.project) || cfg.projects[0] || "Unassigned",
    status: cfg.statuses.includes(item.status) ? item.status : cfg.statuses[0],
  };
}

export function listItems(dir: string): Item[] {
  const cfg = loadConfig(dir); // once, not once per item: each read is slow on a synced folder
  return readdirSync(itemsDir(dir))
    .filter((f) => f.endsWith(".md"))
    .map((f) => normalise(dir, parseItem(readFileSync(join(itemsDir(dir), f), "utf8")), cfg));
}

/** The same list as listItems, with the files read at once: on a synced drive each read waits, and the waits overlap. */
export async function listItemsAsync(dir: string): Promise<Item[]> {
  const cfg = loadConfig(dir);
  const root = itemsDir(dir);
  const files = (await readdir(root)).filter((f) => f.endsWith(".md"));
  return Promise.all(files.map(async (f) => normalise(dir, parseItem(await readFile(join(root, f), "utf8")), cfg)));
}

export function getItem(dir: string, id: string): Item | null {
  const p = itemPath(dir, id);
  return existsSync(p) ? normalise(dir, parseItem(readFileSync(p, "utf8"))) : null;
}

export function saveItem(dir: string, item: Item): Item {
  const n = normalise(dir, item);
  writeFileSync(itemPath(dir, n.id), serializeItem(n));
  const cfg = loadConfig(dir);
  if (!cfg.projects.includes(n.project)) {
    cfg.projects.push(n.project);
    saveConfig(dir, cfg);
  }
  return n;
}

/* ---------- projects ---------- */

const DEFAULT_PROJECT = "Unassigned";
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function addProject(dir: string, name: string): Config {
  const cfg = loadConfig(dir);
  const n = oneLine(name);
  if (n && !cfg.projects.some((p) => sameName(p, n))) {
    cfg.projects.push(n);
    saveConfig(dir, cfg);
  }
  return cfg;
}

/** Rename a project and move its items. Renaming onto an existing name merges the two. */
export function renameProject(dir: string, from: string, to: string): Config {
  const cfg = loadConfig(dir);
  const n = oneLine(to);
  if (!n) throw new Error("Invalid project name");
  const existing = cfg.projects.find((p) => sameName(p, n) && !sameName(p, from));
  const target = existing ?? n;
  cfg.projects = cfg.projects.flatMap((p) => (sameName(p, from) ? (existing ? [] : [target]) : [p]));
  if (!cfg.projects.some((p) => sameName(p, target))) cfg.projects.push(target);
  saveConfig(dir, cfg);
  for (const item of listItems(dir)) {
    if (sameName(item.project, from)) writeFileSync(itemPath(dir, item.id), serializeItem({ ...item, project: target }));
  }
  return cfg;
}

/** Remove a project from the list. Its items are kept and move to Unassigned. */
export function removeProject(dir: string, name: string): Config {
  if (sameName(name, DEFAULT_PROJECT)) throw new Error("Invalid: Unassigned cannot be removed");
  const cfg = loadConfig(dir);
  cfg.projects = cfg.projects.filter((p) => !sameName(p, name));
  if (!cfg.projects.some((p) => sameName(p, DEFAULT_PROJECT))) cfg.projects.unshift(DEFAULT_PROJECT);
  saveConfig(dir, cfg);
  for (const item of listItems(dir)) {
    if (sameName(item.project, name)) writeFileSync(itemPath(dir, item.id), serializeItem({ ...item, project: DEFAULT_PROJECT }));
  }
  return cfg;
}

export function listProjects(dir: string): { name: string; count: number }[] {
  const items = listItems(dir);
  return loadConfig(dir).projects.map((name) => ({ name, count: items.filter((i) => sameName(i.project, name)).length }));
}

export function createItem(dir: string, input: Partial<Item> & { title: string }): Item {
  const slug = input.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "item";
  const item: Item = {
    id: `${slug}-${randomBytes(3).toString("hex")}`,
    title: input.title,
    project: input.project ?? "",
    status: input.status ?? "To do",
    due: input.due ?? "",
    emailId: input.emailId ?? "",
    links: input.links ?? [],
    body: input.body ?? "",
    ...(input.assignee ? { assignee: input.assignee } : {}),
    ...(input.suggestedEvent ? { suggestedEvent: input.suggestedEvent } : {}),
  };
  return saveItem(dir, item);
}

export function updateItem(dir: string, id: string, patch: Partial<Omit<Item, "id">>): Item {
  const cur = getItem(dir, id);
  if (!cur) throw new Error("No such item");
  return saveItem(dir, { ...cur, ...patch, id });
}

export function deleteItem(dir: string, id: string): void {
  const p = itemPath(dir, id);
  if (existsSync(p)) rmSync(p);
}

export function addSubtask(dir: string, id: string, text: string): Item {
  const cur = getItem(dir, id);
  if (!cur) throw new Error("No such item");
  const body = cur.body.replace(/\s*$/, "") + `\n- [ ] ${oneLine(text)}\n`;
  return saveItem(dir, { ...cur, body: body.replace(/^\n/, "") });
}

export function toggleSubtask(dir: string, id: string, index: number): Item {
  const cur = getItem(dir, id);
  if (!cur) throw new Error("No such item");
  let n = -1;
  let found = false;
  const body = cur.body
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\s*[-*] \[)( |x|X)(\] .*)$/);
      if (!m) return line;
      n++;
      if (n !== index) return line;
      found = true;
      return m[1] + (m[2] === " " ? "x" : " ") + m[3];
    })
    .join("\n");
  if (!found) throw new Error("No such subtask");
  return saveItem(dir, { ...cur, body });
}

/* ---------- calendar links ---------- */

function requireItem(dir: string, id: string): Item {
  const cur = getItem(dir, id);
  if (!cur) throw new Error("No such item");
  return cur;
}

const withoutEvent = (links: Link[], eventId: string) => links.filter((l) => !(l.kind === "calendar" && l.eventId === eventId));

/** Link an item to a calendar event from the cache. Linking an event twice keeps one link. */
export function linkCalendarEvent(dir: string, id: string, eventId: string): Item {
  const cur = requireItem(dir, id);
  const event = findEvent(dir, eventId);
  if (!event) throw new Error("Invalid: unknown calendar event");
  return saveItem(dir, { ...cur, links: [...withoutEvent(cur.links, eventId), calendarLink(event)] });
}

/** Remove an item's link to a calendar event; everything else on the item stays. */
export function unlinkCalendarEvent(dir: string, id: string, eventId: string): Item {
  const cur = requireItem(dir, id);
  return saveItem(dir, { ...cur, links: withoutEvent(cur.links, eventId) });
}

/** The PM confirms the event a scan suggested: it becomes a link on the item. */
export function confirmSuggestedEvent(dir: string, id: string): Item {
  const cur = requireItem(dir, id);
  const s = cur.suggestedEvent;
  if (!s?.eventId) throw new Error("Invalid: no suggested calendar event");
  const { suggestedEvent: _, ...rest } = cur;
  return saveItem(dir, { ...rest, links: [...withoutEvent(cur.links, s.eventId), s] });
}

/** The PM declines the suggested event: the suggestion goes and no link is added. */
export function dismissSuggestedEvent(dir: string, id: string): Item {
  const { suggestedEvent: _, ...rest } = requireItem(dir, id);
  return saveItem(dir, rest);
}

/* ---------- email ingestion ---------- */

/** Each message may move each item once, so a card the PM moves back is not moved again by the same message. */
const appliedPath = (dir: string) => join(dir, "status-applied.json");
function loadApplied(dir: string): string[] {
  return existsSync(appliedPath(dir)) ? JSON.parse(readFileSync(appliedPath(dir), "utf8")) : [];
}
const seenPath = (dir: string) => join(dir, "seen-emails.json");
function loadSeen(dir: string): string[] {
  return existsSync(seenPath(dir)) ? JSON.parse(readFileSync(seenPath(dir), "utf8")) : [];
}
export function markSeen(dir: string, ids: string[]) {
  const seen = new Set(loadSeen(dir));
  ids.forEach((i) => seen.add(i));
  mkdirSync(dir, { recursive: true });
  writeFileSync(seenPath(dir), JSON.stringify([...seen], null, 2));
}

/** Propose items from analysed emails. They land in the Inbox, never on the board, and an email is proposed once. */
export function ingestEmails(dir: string, proposals: EmailProposal[]): Item[] {
  return ingestMessages(dir, proposals).created;
}

/**
 * Handle scanned email and Teams messages. A message about an item already tracked is added to that item as an update;
 * any other message becomes a new Inbox item. A message is handled once.
 */
export function ingestMessages(dir: string, proposals: EmailProposal[]): { created: Item[]; updated: Item[]; moved: { id: string; from: string; to: string }[] } {
  const cfg = loadConfig(dir);
  const moved: { id: string; from: string; to: string }[] = [];
  const seen = new Set(loadSeen(dir));
  const applied = new Set(loadApplied(dir));
  /** The status a message moves an item to, or null when the rules say to leave it. */
  const statusFor = (r: Item, p: EmailProposal, key: string): string | null => {
    const to = p.suggestedStatus;
    const ok = cfg.autoStatus !== false && to && to !== INBOX && to !== r.status && r.status !== "Done" && cfg.statuses.includes(to) && !applied.has(`${r.id}|${key}`);
    return ok ? to! : null;
  };
  const known = new Set(listItems(dir).map((i) => i.emailId).filter(Boolean));
  const created: Item[] = [];
  const updated = new Map<string, Item>();
  for (const p of proposals) {
    const teams = p.source === "teams";
    const key = teams && !p.emailId.startsWith("teams:") ? `teams:${p.emailId}` : p.emailId;
    if (!p.emailId) continue;
    if (seen.has(key) || known.has(key)) {
      // Handled by an earlier scan: no second note, but a status it shows may never have been applied.
      const rel = seen.has(key) && p.relatedItemId && validId(p.relatedItemId) ? getItem(dir, p.relatedItemId) : null;
      const to = rel ? statusFor(rel, p, key) : null;
      if (rel && to) {
        const why = p.statusReason ? `: ${oneLine(p.statusReason)}` : "";
        const when = new Date().toISOString().slice(0, 10);
        const body = rel.body.replace(/\s*$/, "") + `\n\n**Status changed automatically from ${rel.status} to ${to} (${when})${why}**\n`;
        moved.push({ id: rel.id, from: rel.status, to });
        applied.add(`${rel.id}|${key}`);
        updated.set(rel.id, saveItem(dir, { ...rel, status: to, body }));
      }
      continue;
    }
    const link: Link = { kind: teams ? "teams" : "email", ref: p.webLink || key, label: oneLine(p.subject) };
    if (!teams && validMessageId(p.internetMessageId)) link.msgId = p.internetMessageId;
    const related = p.relatedItemId && validId(p.relatedItemId) ? getItem(dir, p.relatedItemId) : null;
    if (related) {
      const when = new Date().toISOString().slice(0, 10);
      const note = `**Update from ${teams ? "Teams" : "email"} (${when}):** ${oneLine(p.summary || p.title)} _(${oneLine(p.from)})_`;
      const links = related.links.some((l) => l.ref === link.ref) ? related.links : [...related.links, link];
      let body = related.body.replace(/\s*$/, "") + `\n\n${note}\n`;
      let status = related.status;
      const to = statusFor(related, p, key);
      if (to) {
        applied.add(`${related.id}|${key}`);
        const why = p.statusReason ? `: ${oneLine(p.statusReason)}` : "";
        body += `\n**Status changed automatically from ${related.status} to ${to} (${when})${why}**\n`;
        moved.push({ id: related.id, from: related.status, to });
        status = to;
      }
      updated.set(related.id, saveItem(dir, { ...related, status, body, links }));
    } else {
      const body = [p.summary ?? "", "", `_From ${oneLine(p.from)}: "${oneLine(p.subject)}"_`].join("\n");
      const event = p.calendarEventId ? findEvent(dir, p.calendarEventId) : undefined;
      created.push(
        createItem(dir, {
          title: p.title,
          project: p.project,
          due: p.due,
          status: INBOX,
          emailId: key,
          links: [link],
          body,
          suggestedEvent: event ? calendarLink(event) : undefined,
        }),
      );
    }
    seen.add(key);
  }
  markSeen(dir, [...seen]);
  if (moved.length) writeFileSync(appliedPath(dir), JSON.stringify([...applied], null, 2));
  return { created, updated: [...updated.values()], moved };
}

export function acceptItem(dir: string, id: string, status = "To do"): Item {
  return updateItem(dir, id, { status });
}

/**
 * Add an Inbox item to an item already tracked, either as a subtask or as additional information in its notes.
 * The Inbox item's source links move across and the Inbox item is removed; its message is remembered so it is not proposed again.
 */
export function mergeItem(dir: string, id: string, targetId: string, as: "subtask" | "note"): Item {
  const cur = getItem(dir, id);
  if (!cur || cur.status !== INBOX) throw new Error("Invalid: only an Inbox item can be added to another item");
  const target = targetId === id || !validId(targetId) ? null : getItem(dir, targetId);
  if (!target || target.status === INBOX) throw new Error("Invalid: choose an item on the board to add it to");
  if (as !== "subtask" && as !== "note") throw new Error("Invalid: add as a subtask or as a note");
  const head = target.body.replace(/\s*$/, "");
  const when = new Date().toISOString().slice(0, 10);
  const add =
    as === "subtask"
      ? `- [ ] ${oneLine(cur.title)}` + (cur.body.trim() ? "\n" + cur.body.trim().split("\n").map((l) => (l.trim() ? `  ${l.replace(/\s+$/, "")}` : "")).join("\n") : "")
      : `**Added from Inbox (${when}):** ${oneLine(cur.title)}` + (cur.body.trim() ? `\n\n${cur.body.trim()}` : "");
  const body = (head ? head + (as === "subtask" ? "\n" : "\n\n") : "") + add + "\n";
  const links = [...target.links, ...cur.links.filter((l) => !target.links.some((t) => t.ref === l.ref))];
  const saved = saveItem(dir, { ...target, body, links });
  if (cur.emailId) markSeen(dir, [cur.emailId]);
  deleteItem(dir, id);
  return saved;
}

/** Reject an Inbox item: delete it, but remember its email so it is not proposed again. */
export function rejectItem(dir: string, id: string): void {
  const cur = getItem(dir, id);
  if (!cur) return;
  if (cur.emailId) markSeen(dir, [cur.emailId]);
  deleteItem(dir, id);
}

/* ---------- notes directory files ---------- */

export function listNoteFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (EDITABLE.has(extname(name).toLowerCase())) out.push(relative(resolve(dir), full).split(sep).join("/"));
    }
  };
  mkdirSync(dir, { recursive: true });
  walk(resolve(dir));
  return out.sort();
}

function checkEditable(path: string) {
  if (!EDITABLE.has(extname(path).toLowerCase())) throw new Error("Only .md and .txt files can be edited");
}

export function readNoteFile(dir: string, rel: string): string {
  const full = safeResolve(dir, rel);
  checkEditable(full);
  return readFileSync(full, "utf8");
}

export function writeNoteFile(dir: string, rel: string, content: string): void {
  const full = safeResolve(dir, rel);
  checkEditable(full);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}
