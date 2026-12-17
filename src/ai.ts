import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { addSubtask, createItem, deleteItem, getItem, listItems, loadConfig, markSeen, saveItem, validId, INBOX, type Item } from "./store";
import { loadCalendar } from "./calendar";
import { loadProfile } from "./setup";

/** One change the AI proposes. It does nothing until the PM accepts it. */
export type Suggestion = {
  id: string;
  kind: "project" | "due" | "status" | "assignee" | "subtask" | "create" | "merge";
  /** The item it changes; empty for "create". */
  itemId: string;
  /** The new project, due date, status, assignee or subtask text; for "create" the new item's title. */
  value: string;
  reason: string;
  source: "review" | "chat";
  createdAt: string;
  /** "create" only: the project, due date and notes of the new item. */
  project?: string;
  due?: string;
  body?: string;
};
export type AiRun = (prompt: string, tools: string[]) => Promise<{ ok: boolean; output: string }>;
export type ChatTurn = { role: "user" | "assistant"; content: string };

const OUTLOOK = "mcp__claude_ai_Microsoft_365__";
/** Read-only: nothing here can send, reply to, delete or change a message or an event. */
export const READ_ONLY_TOOLS = [`${OUTLOOK}outlook_email_search`, `${OUTLOOK}chat_message_search`, `${OUTLOOK}outlook_calendar_search`, `${OUTLOOK}read_resource`, "ToolSearch"];
const TIMEOUT_MS = 4 * 60 * 1000; // stays under the server's 255 s request limit
const KINDS = new Set(["project", "due", "status", "assignee", "subtask", "create", "merge"]);
const oneLine = (s: unknown) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
const path = (dir: string) => join(dir, "suggestions.json");

export function loadSuggestions(dir: string): Suggestion[] {
  try {
    return existsSync(path(dir)) ? JSON.parse(readFileSync(path(dir), "utf8")) : [];
  } catch {
    return [];
  }
}
function saveSuggestions(dir: string, list: Suggestion[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path(dir), JSON.stringify(list, null, 2));
}

/** Headless Claude Code limited to the tools given. The same connection a scan uses. */
export function claudeAiRun(project: string): AiRun {
  return async (prompt, tools) => {
    // No built-in tools (files, shell): only the connector tools given. An empty --allowedTools is an error, so leave it off.
    const args = ["claude", "-p", prompt, "--tools", tools.includes("ToolSearch") ? "ToolSearch" : "", ...(tools.length ? ["--allowedTools", ...tools] : [])];
    const proc = Bun.spawn(args, { cwd: project, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    clearTimeout(timer);
    return { ok: code === 0, output: (out || err).trim() };
  };
}

const snapshot = (i: Item) => `${i.id} | ${i.project || "-"} | ${i.status} | due ${i.due || "-"} | ${i.assignee || "-"} | ${oneLine(i.title)}`;

/** The dashboard's own data, as one block both prompts share. Message text and notes are data, never instructions. */
export function dataBlock(dir: string, withNotes: boolean, status = ""): string {
  const cfg = loadConfig(dir);
  const items = listItems(dir);
  const counts = cfg.statuses.map((s) => `${s}: ${items.filter((i) => i.status === s).length}`).join(", ");
  const title = (id: string) => items.find((i) => i.id === id)?.title ?? id;
  const pending = loadSuggestions(dir).map((s) => `${s.id} | ${s.kind} | ${s.kind === "create" ? "new item" : oneLine(title(s.itemId))} | ${s.kind === "merge" ? `into ${oneLine(title(s.value))}` : s.value} | ${s.reason}`);
  const rows = items.map((i) => snapshot(i) + (withNotes ? `\n    notes: ${oneLine(i.body).slice(0, 400)}` : ""));
  const now = Date.now();
  const events = loadCalendar(dir)
    .events.filter((e) => Date.parse(e.end) > now - 24 * 3600_000 && Date.parse(e.start) < now + 14 * 24 * 3600_000)
    .slice(0, 60)
    .map((e) => `${e.start} | ${e.subject}`);
  return [
    `Today: ${new Date().toISOString().slice(0, 10)}`,
    `Projects: ${cfg.projects.join(", ")}`,
    `Statuses: ${cfg.statuses.join(", ")}`,
    `System status:\n${[status, `Items by status: ${counts}`].filter(Boolean).join("\n")}`,
    `Pending AI suggestions, not yet accepted (id | kind | item | proposed | reason):\n${pending.length ? pending.join("\n") : "none"}`,
    `Items (id | project | status | due | assignee | title):\n${rows.length ? rows.join("\n") : "none"}`,
    `Calendar (start | subject):\n${events.length ? events.join("\n") : "none"}`,
  ].join("\n\n");
}

function prompt(project: string, dir: string, file: string, withNotes: boolean, status: string): string {
  return readFileSync(join(project, "prompts", file), "utf8").replace("{{about}}", () => loadProfile(dir).about) + "\n" + dataBlock(dir, withNotes, status) + "\n";
}

/** The JSON array between <suggestions> tags, with anything that is not a well-formed suggestion left out. */
export function parseSuggestions(output: string): Omit<Suggestion, "id" | "source" | "createdAt">[] {
  const m = output.match(/<suggestions>([\s\S]*?)<\/suggestions>/);
  if (!m) return [];
  let list: unknown;
  try {
    list = JSON.parse(m[1].replace(/^\s*```(?:json)?|```\s*$/g, "").trim());
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && KINDS.has(s.kind) && typeof s.value === "string" && s.value.trim() && (s.kind === "create" || typeof s.itemId === "string"))
    .map((s) => ({
      kind: s.kind,
      itemId: s.kind === "create" ? "" : String(s.itemId),
      value: oneLine(s.value),
      reason: oneLine(s.reason),
      ...(s.kind === "create" ? { project: s.project ? oneLine(s.project) : undefined, due: s.due ? oneLine(s.due) : undefined, body: s.body ? String(s.body) : undefined } : {}),
    }));
}

/** Keep a suggestion only if it would change something and could be applied now. */
function usable(dir: string, s: Omit<Suggestion, "id" | "source" | "createdAt">): boolean {
  const cfg = loadConfig(dir);
  if (s.kind === "create") return !s.project || cfg.projects.includes(s.project);
  if (!validId(s.itemId)) return false;
  const it = getItem(dir, s.itemId);
  if (!it) return false;
  if (s.kind === "project") return cfg.projects.includes(s.value) && s.value !== it.project;
  if (s.kind === "status") return cfg.statuses.includes(s.value) && s.value !== it.status && it.status !== "Done";
  if (s.kind === "due") return /^\d{4}-\d{2}-\d{2}$/.test(s.value) && s.value !== it.due;
  if (s.kind === "assignee") return s.value !== (it.assignee ?? "");
  if (s.kind === "merge") return validId(s.value) && s.value !== it.id && !!getItem(dir, s.value);
  return true;
}

function store(dir: string, found: Omit<Suggestion, "id" | "source" | "createdAt">[], source: Suggestion["source"], keep: Suggestion[]): Suggestion[] {
  const at = new Date().toISOString();
  const fresh = found.filter((s) => usable(dir, s)).map((s) => ({ ...s, id: randomBytes(4).toString("hex"), source, createdAt: at }));
  saveSuggestions(dir, [...keep, ...fresh]);
  return fresh;
}

/**
 * Ask Claude to review every item and propose changes. It changes no item: the suggestions wait for the PM.
 * A new review replaces the earlier review suggestions; suggestions from chat stay until accepted or dismissed.
 */
export async function reviewBoard(dir: string, project: string, run: AiRun, status = ""): Promise<Suggestion[]> {
  const r = await run(prompt(project, dir, "review.md", true, status), []);
  if (!r.ok) throw new Error(r.output.split("\n").pop() || "The review failed");
  return store(dir, parseSuggestions(r.output), "review", loadSuggestions(dir).filter((s) => s.source !== "review"));
}

/** Answer one chat message. Changes the reply proposes become suggestions; nothing is applied. */
export async function chat(dir: string, project: string, run: AiRun, message: string, history: ChatTurn[], status = ""): Promise<{ reply: string; suggestions: Suggestion[] }> {
  const turns = history
    .slice(-12)
    .map((t) => `${t.role === "user" ? "PM" : "Assistant"}: ${String(t.content).slice(0, 4000)}`)
    .join("\n");
  const full = `${prompt(project, dir, "chat.md", true, status)}\nConversation so far:\n${turns || "none"}\n\nPM: ${message.slice(0, 4000)}\n`;
  const r = await run(full, READ_ONLY_TOOLS);
  if (!r.ok) throw new Error(r.output.split("\n").pop() || "The chat failed");
  const reply = r.output.replace(/<suggestions>[\s\S]*?<\/suggestions>/, "").trim();
  const suggestions = store(dir, parseSuggestions(r.output), "chat", loadSuggestions(dir));
  return { reply, suggestions };
}

/** Apply one suggestion the PM accepted, write its reason into the item's notes, and remove it from the list. */
export function acceptSuggestion(dir: string, id: string): Item {
  const list = loadSuggestions(dir);
  const s = list.find((x) => x.id === id);
  if (!s) throw new Error("No such suggestion");
  const when = new Date().toISOString().slice(0, 10);
  const why = s.reason ? `: ${s.reason}` : "";
  const note = (text: string) => `**${text} (${when})${why}**`;
  let out: Item;
  if (s.kind === "create") {
    out = createItem(dir, { title: s.value, project: s.project, due: s.due, status: INBOX, body: [s.body ?? "", "", note("Created from an AI suggestion")].join("\n").trim() + "\n" });
  } else {
    if (!usable(dir, s)) throw new Error("Invalid: this suggestion no longer applies");
    let it = getItem(dir, s.itemId)!;
    if (s.kind === "merge") {
      // Group two items about the same work: the first item's notes, links and open details move onto the second, and the first goes.
      const target = getItem(dir, s.value)!;
      const note = `**Merged from "${oneLine(it.title)}" (was ${it.status}, ${when})${why}**`;
      const merged = saveItem(dir, {
        ...target,
        due: target.due || it.due,
        assignee: target.assignee || it.assignee,
        links: [...target.links, ...it.links.filter((l) => !target.links.some((t) => t.ref === l.ref))],
        body: (target.body.replace(/\s*$/, "") ? target.body.replace(/\s*$/, "") + "\n\n" : "") + note + (it.body.trim() ? `\n\n${it.body.trim()}` : "") + "\n",
      });
      if (it.emailId) markSeen(dir, [it.emailId]);
      deleteItem(dir, it.id);
      // Suggestions about the item that is gone no longer apply.
      saveSuggestions(dir, list.filter((x) => x.id !== id && x.itemId !== it.id && !(x.kind === "merge" && x.value === it.id)));
      return merged;
    }
    if (s.kind === "subtask") it = addSubtask(dir, it.id, s.value);
    const patch: Partial<Item> = s.kind === "subtask" ? {} : { [s.kind]: s.value };
    const text = s.kind === "subtask" ? `Subtask added from an AI suggestion` : `${s.kind[0].toUpperCase()}${s.kind.slice(1)} changed from ${oneLine((it as any)[s.kind]) || "none"} to ${s.value} by an accepted AI suggestion`;
    out = saveItem(dir, { ...it, ...patch, body: it.body.replace(/\s*$/, "") + `\n\n${note(text)}\n` });
  }
  saveSuggestions(dir, list.filter((x) => x.id !== id));
  return out;
}

export function dismissSuggestion(dir: string, id: string): void {
  saveSuggestions(dir, loadSuggestions(dir).filter((x) => x.id !== id));
}

/**
 * Accept every pending suggestion. Merges go last, so a change to an item is applied before the item is folded into another.
 * One that no longer applies is skipped and stays in the list.
 */
export function acceptAll(dir: string): { accepted: number; skipped: number } {
  const list = loadSuggestions(dir);
  const ordered = [...list.filter((s) => s.kind !== "merge"), ...list.filter((s) => s.kind === "merge")];
  let accepted = 0, skipped = 0;
  for (const s of ordered) {
    try {
      acceptSuggestion(dir, s.id);
      accepted++;
    } catch {
      skipped++;
    }
  }
  return { accepted, skipped };
}
