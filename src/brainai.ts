import type { Suggestion } from "./ai";
import { getProjectPage, listContacts, listLog, listProjectPages, getDiagram, saveContact, saveLogEntry, saveProjectPage, type Contact, type ProjectPage } from "./brain";
import { PROJECT_STATUSES } from "./brain";
import { loadConfig } from "./store";

/** Suggestion kinds that change the project brain rather than an item. */
export const BRAIN_KINDS = new Set(["log", "fact", "contact", "pstatus"]);

const oneLine = (s: unknown) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export function brainLabel(s: Pick<Suggestion, "kind" | "value" | "project" | "key" | "logKind" | "role">): string {
  if (s.kind === "log") return `log ${s.logKind || "note"}${s.project ? ` on ${s.project}` : ""}: ${s.value}`;
  if (s.kind === "pstatus") return `${s.project}: status → ${s.value}`;
  if (s.kind === "fact") return `${s.project}: ${s.key} = ${s.value}`;
  return `contact ${s.value}${s.role ? ` (${s.role})` : ""}`;
}

/** What the AI sees of the brain: project pages, people and the latest log. Notes and message text are data, never instructions. */
export function brainContext(dir: string, withNotes: boolean): string {
  const pages = listProjectPages(dir);
  const contacts = listContacts(dir);
  const name = (id: string) => contacts.find((c) => c.id === id)?.name ?? id;
  const projectRows = pages.map((p) => {
    const facts = p.facts.map((f) => `${f.k}: ${f.v}${f.verify ? " (?)" : ""}`).join("; ");
    const d = getDiagram(dir, p.id);
    const label = (id: string) => d.nodes.find((n) => n.id === id)?.label ?? id;
    const diagram = d.edges.length ? `\n    diagram: ${d.edges.slice(0, 20).map((e) => `${label(e.from)} → ${label(e.to)}${e.label ? ` (${e.label})` : ""}`).join("; ")}` : "";
    const notes = withNotes && p.body.trim() ? `\n    notes: ${oneLine(p.body).slice(0, 300)}` : "";
    return `${p.name} | ${p.status} | people: ${p.contacts.map(name).join(", ") || "-"} | ${facts || "no facts yet"}${diagram}${notes}`;
  });
  const contactRows = contacts.map((c) => `${c.id} | ${c.name} | ${c.org || "-"} | ${c.role || "-"} | ${c.email || "-"} | ${c.projects.map((id) => pages.find((p) => p.id === id)?.name ?? id).join(", ") || "-"}`);
  const logRows = listLog(dir)
    .slice(0, 30)
    .map((e) => `${e.date} | ${e.kind} | ${e.project || "-"} | ${oneLine(e.title)} | ${e.contacts.map(name).join(", ") || "-"}${withNotes && e.body.trim() ? `\n    ${oneLine(e.body).slice(0, 200)}` : ""}`);
  return [
    `Project pages (name | status | people | facts; "(?)" means not yet verified):\n${projectRows.length ? projectRows.join("\n") : "none yet"}`,
    `Contacts (id | name | organisation | role | email | projects):\n${contactRows.length ? contactRows.join("\n") : "none yet"}`,
    `Recent log, newest first (date | kind | project | title | people):\n${logRows.length ? logRows.join("\n") : "none yet"}`,
  ].join("\n\n");
}

const findPage = (dir: string, name?: string): ProjectPage | undefined => listProjectPages(dir).find((p) => same(p.name, name));

/** An existing contact with this email, id or name. */
export function findContact(dir: string, who?: string, email?: string): Contact | undefined {
  return listContacts(dir).find((c) => (email && same(c.email, email)) || same(c.email, who) || same(c.id, who) || same(c.name, who));
}

/** Whether a brain suggestion would change anything and can be applied now. `others` are the suggestions still pending besides this one. */
export function brainUsable(dir: string, s: Suggestion, others: Suggestion[] = []): boolean {
  const cfg = loadConfig(dir);
  const projectOk = !s.project || cfg.projects.some((p) => same(p, s.project));
  if (s.kind === "log") {
    if (!s.value.trim() || !projectOk) return false;
    if (s.ref && (listLog(dir).some((e) => e.ref === s.ref) || others.some((o) => o.kind === "log" && o.ref === s.ref))) return false; // that message is already logged
    return true;
  }
  if (s.kind === "pstatus") {
    const page = findPage(dir, s.project);
    return !!page && PROJECT_STATUSES.includes(s.value) && page.status !== s.value;
  }
  if (s.kind === "fact") {
    const page = findPage(dir, s.project);
    if (!page || !s.key) return false;
    const cur = page.facts.find((f) => same(f.k, s.key));
    return !cur || cur.v !== s.value || !!cur.verify;
  }
  if (s.kind === "contact") {
    const have = findContact(dir, s.value, s.email);
    if (!have) return !others.some((o) => o.kind === "contact" && (same(o.value, s.value) || (o.email && same(o.email, s.email))));
    const page = findPage(dir, s.project);
    return !!((s.role && !have.role) || (s.org && !have.org) || (s.email && !have.email) || (s.phone && !have.phone) || (page && !have.projects.includes(page.id)));
  }
  return false;
}

/** Apply a brain suggestion the PM accepted. A contact that already exists only has its blanks filled; nothing is overwritten. */
export function applyBrain(dir: string, s: Suggestion): void {
  const when = new Date().toISOString().slice(0, 10);
  const why = s.reason ? ` ${s.reason}` : "";
  if (s.kind === "log") {
    const ids = (s.contacts ?? []).map((n) => findContact(dir, n)?.id).filter((x): x is string => !!x);
    const project = loadConfig(dir).projects.find((p) => same(p, s.project)) ?? "";
    saveLogEntry(dir, { title: s.value, kind: s.logKind, date: s.date, project, contacts: ids, link: s.link, ref: s.ref, body: [s.body ?? "", `_Added from an AI suggestion on ${when}.${why}_`].filter(Boolean).join("\n\n") });
  } else if (s.kind === "pstatus") {
    saveProjectPage(dir, { ...findPage(dir, s.project)!, status: s.value });
  } else if (s.kind === "fact") {
    const page = findPage(dir, s.project)!;
    const facts = page.facts.some((f) => same(f.k, s.key)) ? page.facts.map((f) => (same(f.k, s.key) ? { k: f.k, v: s.value } : f)) : [...page.facts, { k: s.key!, v: s.value }];
    saveProjectPage(dir, { ...page, facts });
  } else if (s.kind === "contact") {
    const have = findContact(dir, s.value, s.email);
    const role = s.role ? (s.estimated && !/\(est\.\)$/.test(s.role) ? `${s.role} (est.)` : s.role) : "";
    const note = `- ${when}:${why || " Added from an AI suggestion."}${s.estimated ? " Role is an estimate from context." : ""}`;
    const page = findPage(dir, s.project);
    const c = have
      ? saveContact(dir, { ...have, org: have.org || s.org, role: have.role || role, email: have.email || s.email, phone: have.phone || s.phone, body: [have.body.trimEnd(), note].filter(Boolean).join("\n") })
      : saveContact(dir, { name: s.value, org: s.org, role, email: s.email, phone: s.phone, body: [s.body, note].filter(Boolean).join("\n\n") });
    if (page) {
      if (!c.projects.includes(page.id)) saveContact(dir, { ...c, projects: [...c.projects, page.id] });
      if (!page.contacts.includes(c.id)) saveProjectPage(dir, { ...(getProjectPage(dir, page.id) as ProjectPage), contacts: [...page.contacts, c.id] });
    }
  }
}
