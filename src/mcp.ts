/**
 * A Model Context Protocol server (stdio) that lets Claude read the project brain and the board,
 * and propose additions. It writes no brain file or item itself: every "suggest_*" tool only queues
 * a suggestion, which waits in the dashboard for the PM to accept or dismiss.
 *
 * Run: bun src/mcp.ts   (notes folder: NOTES_DIR, else ../notes)
 * Speaks newline-delimited JSON-RPC 2.0 on stdin/stdout; anything else goes to stderr.
 */
import { join } from "node:path";
import { addSuggestions, loadSuggestions } from "./ai";
import { getDiagram, listContacts, listLog, listProjectPages, type ProjectPage } from "./brain";
import { findContact } from "./brainai";
import { listItems, loadConfig, type Item } from "./store";

type Json = Record<string, any>;
type Tool = { name: string; description: string; inputSchema: Json; run: (dir: string, a: Json) => unknown };

const str = (v: unknown) => String(v ?? "").trim();
const same = (a: unknown, b: unknown) => str(a).toLowerCase() === str(b).toLowerCase() && str(a) !== "";
const text = (v: unknown) => str(v).toLowerCase();
const props = (o: Record<string, string>, required: string[] = []) => ({
  type: "object",
  properties: Object.fromEntries(Object.entries(o).map(([k, d]) => [k, { type: "string", description: d }])),
  required,
});

function page(dir: string, who: string): ProjectPage {
  const w = text(who);
  const pages = listProjectPages(dir);
  const hit = pages.find((p) => p.id === w || text(p.name) === w) ?? pages.filter((p) => text(p.name).includes(w) || w.includes(p.id));
  const found = Array.isArray(hit) ? (hit.length === 1 ? hit[0] : undefined) : hit;
  if (!found) throw new Error(`No single project matches "${who}". Known: ${pages.map((p) => p.name).join(", ") || "none"}`);
  return found;
}

const itemRow = (i: Item) => ({ id: i.id, title: i.title, project: i.project, status: i.status, due: i.due, assignee: i.assignee ?? "", contacts: i.contacts ?? [] });
const names = (dir: string) => new Map(listContacts(dir).map((c) => [c.id, c.name]));

const TOOLS: Tool[] = [
  {
    name: "list_projects",
    description: "List every project page: name, status, key facts, people and the count of open tasks. Start here to see what projects exist.",
    inputSchema: props({}),
    run: (dir) => {
      const items = listItems(dir);
      const who = names(dir);
      return listProjectPages(dir).map((p) => ({
        id: p.id, name: p.name, status: p.status,
        facts: p.facts.map((f) => `${f.k}: ${f.v}${f.verify ? " (unverified)" : ""}`),
        people: p.contacts.map((c) => who.get(c) ?? c),
        openTasks: items.filter((i) => i.project === p.name && i.status !== "Done").length,
      }));
    },
  },
  {
    name: "get_project",
    description: "Everything about one project: facts, notes, people with roles, how it connects (diagram nodes and links), open and done tasks, and its recent log. Use for questions about a specific project.",
    inputSchema: props({ project: "Project name or id (a unique part of the name works)" }, ["project"]),
    run: (dir, a) => {
      const p = page(dir, a.project);
      const contacts = listContacts(dir);
      const d = getDiagram(dir, p.id);
      const label = (id: string) => d.nodes.find((n) => n.id === id)?.label ?? id;
      const items = listItems(dir).filter((i) => i.project === p.name);
      return {
        id: p.id, name: p.name, status: p.status,
        facts: p.facts, notes: p.body,
        people: p.contacts.map((id) => contacts.find((c) => c.id === id)).filter(Boolean).map((c) => ({ id: c!.id, name: c!.name, org: c!.org, role: c!.role, email: c!.email })),
        diagram: { nodes: d.nodes.map((n) => ({ label: n.label, kind: n.kind })), links: d.edges.map((e) => ({ from: label(e.from), to: label(e.to), label: e.label })) },
        openTasks: items.filter((i) => i.status !== "Done").map(itemRow),
        doneTasks: items.filter((i) => i.status === "Done").length,
        recentLog: listLog(dir, { project: p.name }).slice(0, 15).map((e) => ({ date: e.date, kind: e.kind, title: e.title, people: e.contacts.map((c) => names(dir).get(c) ?? c), body: e.body.slice(0, 400) })),
      };
    },
  },
  {
    name: "get_contact",
    description: "One person: organisation, role (\"(est.)\" means a guess), email, phone, their projects, notes and their recent log entries. Matches id, name or email.",
    inputSchema: props({ who: "Name, email or contact id" }, ["who"]),
    run: (dir, a) => {
      const c = findContact(dir, a.who, a.who);
      if (!c) throw new Error(`No contact matches "${a.who}"`);
      const pages = listProjectPages(dir);
      return {
        ...c,
        projects: c.projects.map((id) => pages.find((p) => p.id === id)?.name ?? id),
        recentLog: listLog(dir, { contact: c.id }).slice(0, 15).map((e) => ({ date: e.date, kind: e.kind, project: e.project, title: e.title })),
        tasks: listItems(dir).filter((i) => (i.contacts ?? []).includes(c.id)).map(itemRow),
      };
    },
  },
  {
    name: "list_contacts",
    description: "All contacts with organisation, role and projects.",
    inputSchema: props({}),
    run: (dir) => {
      const pages = listProjectPages(dir);
      return listContacts(dir).map((c) => ({ id: c.id, name: c.name, org: c.org, role: c.role, email: c.email, projects: c.projects.map((id) => pages.find((p) => p.id === id)?.name ?? id) }));
    },
  },
  {
    name: "recent_log",
    description: "The log of calls, meetings, decisions, emails and notes, newest first. Optionally filter by project name or contact.",
    inputSchema: props({ project: "Project name (optional)", contact: "Contact id (optional)", limit: "How many entries, default 20" }),
    run: (dir, a) => {
      const who = names(dir);
      const filter: { project?: string; contact?: string } = {};
      if (str(a.project)) filter.project = page(dir, a.project).name;
      if (str(a.contact)) filter.contact = findContact(dir, a.contact, a.contact)?.id ?? str(a.contact);
      return listLog(dir, filter).slice(0, Math.min(Number(a.limit) || 20, 100)).map((e) => ({ id: e.id, date: e.date, kind: e.kind, project: e.project, title: e.title, people: e.contacts.map((c) => who.get(c) ?? c), link: e.link, body: e.body.slice(0, 600) }));
    },
  },
  {
    name: "list_tasks",
    description: "Board tasks. Filter by project, status (for example \"Doing\") or include done ones. Overdue ones have a due date in the past.",
    inputSchema: { ...props({ project: "Project name (optional)", status: "Status column (optional)" }), properties: { project: { type: "string" }, status: { type: "string" }, includeDone: { type: "boolean", description: "Include Done tasks, default false" } } },
    run: (dir, a) => listItems(dir).filter((i) => (!str(a.project) || same(i.project, a.project)) && (!str(a.status) || same(i.status, a.status)) && (a.includeDone || i.status !== "Done")).map(itemRow),
  },
  {
    name: "search",
    description: "Search project pages, contacts, log entries and tasks for a word or phrase. Use when you do not know which project or person something belongs to.",
    inputSchema: props({ query: "Text to look for" }, ["query"]),
    run: (dir, a) => {
      const q = text(a.query);
      if (!q) throw new Error("query is empty");
      const has = (...f: unknown[]) => f.some((x) => text(x).includes(q));
      return {
        projects: listProjectPages(dir).filter((p) => has(p.name, p.body, p.facts.map((f) => `${f.k} ${f.v}`).join(" "))).map((p) => ({ id: p.id, name: p.name, status: p.status })),
        contacts: listContacts(dir).filter((c) => has(c.name, c.org, c.role, c.email, c.body)).map((c) => ({ id: c.id, name: c.name, org: c.org, role: c.role })),
        log: listLog(dir).filter((e) => has(e.title, e.body, e.project)).slice(0, 20).map((e) => ({ date: e.date, kind: e.kind, project: e.project, title: e.title })),
        tasks: listItems(dir).filter((i) => has(i.title, i.body, i.project)).slice(0, 20).map(itemRow),
      };
    },
  },
  {
    name: "pending_suggestions",
    description: "Suggestions already waiting for the PM to accept or dismiss, so you do not propose a duplicate.",
    inputSchema: props({}),
    run: (dir) => loadSuggestions(dir).map((s) => ({ id: s.id, kind: s.kind, project: s.project ?? s.itemId, value: s.value, reason: s.reason, source: s.source })),
  },
  // Proposals: queued only. The PM accepts them in the dashboard.
  {
    name: "suggest_log_entry",
    description: "Propose a log entry (a call, meeting, decision, email or note) on a project. It is queued for the PM to accept in the dashboard; nothing is saved until then. Put what was said and decided in the body.",
    inputSchema: props({ project: "Project name", title: "One-line summary", kind: "note, call, meeting, decision, email or teams", date: "YYYY-MM-DD (optional)", people: "Comma-separated names or emails (optional)", body: "Details (optional)", why: "Why you are proposing it" }, ["project", "title"]),
    run: (dir, a) => queue(dir, { kind: "log", itemId: "", value: str(a.title), project: page(dir, a.project).name, logKind: str(a.kind) || "note", date: str(a.date), contacts: str(a.people) ? str(a.people).split(",").map(str).filter(Boolean) : [], body: str(a.body), reason: str(a.why) || "Proposed in chat with Claude" }),
  },
  {
    name: "suggest_fact",
    description: "Propose a project fact (a label and value, such as \"Go-live: 2027-03\"). Queued for the PM to accept.",
    inputSchema: props({ project: "Project name", key: "Fact label", value: "Fact value", why: "Why you are proposing it" }, ["project", "key", "value"]),
    run: (dir, a) => queue(dir, { kind: "fact", itemId: "", project: page(dir, a.project).name, key: str(a.key), value: str(a.value), reason: str(a.why) || "Proposed in chat with Claude" }),
  },
  {
    name: "suggest_contact",
    description: "Propose a contact, or details for an existing one, linked to a project. Set estimated=true when the role is your guess. Queued for the PM to accept.",
    inputSchema: { ...props({ name: "Full name", org: "Organisation", role: "Role", email: "Email", phone: "Phone", project: "Project name to link them to", why: "Why you are proposing it" }, ["name"]), properties: { name: { type: "string" }, org: { type: "string" }, role: { type: "string" }, email: { type: "string" }, phone: { type: "string" }, project: { type: "string" }, why: { type: "string" }, estimated: { type: "boolean", description: "True when the role is a guess" } } },
    run: (dir, a) => queue(dir, { kind: "contact", itemId: "", value: str(a.name), org: str(a.org), role: str(a.role), email: str(a.email), phone: str(a.phone), project: str(a.project) ? page(dir, a.project).name : "", estimated: !!a.estimated, reason: str(a.why) || "Proposed in chat with Claude" }),
  },
  {
    name: "suggest_task",
    description: "Propose a new board task. Queued for the PM to accept.",
    inputSchema: props({ title: "Task title", project: "Project name (optional)", due: "YYYY-MM-DD (optional)", body: "Notes (optional)", why: "Why you are proposing it" }, ["title"]),
    run: (dir, a) => queue(dir, { kind: "create", itemId: "", value: str(a.title), project: str(a.project) ? page(dir, a.project).name : undefined, due: str(a.due) || undefined, body: str(a.body) || undefined, reason: str(a.why) || "Proposed in chat with Claude" }),
  },
];

function queue(dir: string, s: Parameters<typeof addSuggestions>[1][number]) {
  const added = addSuggestions(dir, [s], "chat");
  return added.length
    ? { queued: true, note: "Waiting in the Task Manager for the PM to accept or dismiss. Nothing has changed yet." }
    : { queued: false, note: "Not queued: it would not change anything (already recorded or already pending, or it names an unknown project)." };
}

const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

/** Handle one JSON-RPC message; null for a notification, which gets no reply. */
export function handle(dir: string, msg: Json): Json | null {
  const { id, method, params } = msg ?? {};
  if (id === undefined || id === null) return null;
  if (method === "initialize") {
    return ok(id, { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "taskmanager-brain", version: "1.0.0" }, instructions: "Project brain and board for the PM. Read tools are free to use. suggest_* tools only queue a proposal that the PM must accept in the dashboard." });
  }
  if (method === "ping") return ok(id, {});
  if (method === "tools/list") return ok(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (method === "tools/call") {
    const tool = TOOLS.find((t) => t.name === params?.name);
    if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
    try {
      return ok(id, { content: [{ type: "text", text: JSON.stringify(tool.run(dir, params?.arguments ?? {}), null, 1) }] });
    } catch (e) {
      return ok(id, { isError: true, content: [{ type: "text", text: (e as Error).message }] });
    }
  }
  return fail(id, -32601, `Method not found: ${method}`);
}

if (import.meta.main) {
  const dir = process.env.NOTES_DIR ?? join(import.meta.dir, "..", "notes");
  loadConfig(dir);
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let reply: Json | null;
      try {
        reply = handle(dir, JSON.parse(line));
      } catch {
        reply = fail(null, -32700, "Parse error");
      }
      if (reply) process.stdout.write(JSON.stringify(reply) + "\n");
    }
  });
  console.error(`taskmanager-brain MCP on stdio (notes: ${dir})`);
}
