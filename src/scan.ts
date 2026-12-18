import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ingestMessages, listItems, loadConfig, type EmailProposal } from "./store";
import { loadCalendar } from "./calendar";
import { loadProfile } from "./setup";
import { addSuggestions, parseSuggestions } from "./ai";
import { BRAIN_KINDS } from "./brainai";
import { listContacts, listLog, listProjectPages } from "./brain";

export type ScanState = {
  status: "idle" | "running" | "done" | "error";
  startedAt: string;
  finishedAt: string;
  /** When the last scan finished, kept across restarts. */
  lastScanAt: string;
  added: number;
  message: string;
};
export type ScanRun = () => Promise<{ ok: boolean; output: string }>;

const TIMEOUT_MS = 10 * 60 * 1000;
const OUTLOOK = "mcp__claude_ai_Microsoft_365__";

/** The triage instructions live in the repository so the scan works on any machine, including WSL. */
export function triagePrompt(project: string, notesDir: string): string {
  const base = readFileSync(join(project, "prompts", "triage.md"), "utf8").replace("{{about}}", () => loadProfile(notesDir).about);
  const items = listItems(notesDir)
    .filter((i) => i.status !== "Done")
    .slice(0, 80)
    .map((i) => `${i.id} | ${i.project} | ${i.status} | ${i.title}`);
  const cfg = loadConfig(notesDir);
  const projects = cfg.projects.join(", ");
  const statuses = cfg.autoStatus === false ? "none (status updates are off: never set suggestedStatus)" : cfg.statuses.filter((s) => s !== "Inbox").join(", ");
  const now = Date.now();
  const events = loadCalendar(notesDir)
    .events.filter((e) => Date.parse(e.end) > now - 24 * 3600_000 && Date.parse(e.start) < now + 7 * 24 * 3600_000)
    .slice(0, 60)
    .map((e) => `${e.id} | ${e.start} | ${e.subject}`);
  const pages = listProjectPages(notesDir).map((p) => `${p.name} | ${p.status} | ${p.facts.slice(0, 5).map((f) => `${f.k}: ${f.v}`).join("; ")}`);
  const people = listContacts(notesDir).map((c) => `${c.name} | ${c.org || "-"} | ${c.role || "-"} | ${c.email || "-"}`);
  const recent = listLog(notesDir).slice(0, 15).map((e) => `${e.date} | ${e.project || "-"} | ${e.title}`);
  const brain = `\n\nRecent log (date | project | title), already recorded, so build on it and do not repeat it:\n${recent.length ? recent.join("\n") : "none"}\n\nProject pages (name | status | key facts):\n${pages.length ? pages.join("\n") : "none"}\n\nKnown contacts (name | organisation | role | email):\n${people.length ? people.join("\n") : "none"}\n`;
  return `${base}\nProjects: ${projects}\nStatuses: ${statuses}\n\nOpen items:\n${items.length ? items.join("\n") : "none yet"}\n\nCalendar events (id | start | subject):\n${events.length ? events.join("\n") : "none"}\n${brain}`;
}

function parseProposals(output: string): EmailProposal[] {
  const m = output.match(/<proposals>([\s\S]*?)<\/proposals>/);
  if (!m) throw new Error("The scan returned no proposals block");
  const list = JSON.parse(m[1].replace(/^\s*```(?:json)?|```\s*$/g, "").trim());
  if (!Array.isArray(list)) throw new Error("Proposals were not a list");
  return list.filter((p) => p && typeof p.emailId === "string" && typeof p.title === "string");
}

/** Runs the triage headlessly with Claude Code, limited to reading Outlook and Teams. The server adds the proposals itself. */
export function claudeScanRun(project: string, notesDir: string): ScanRun {
  return async () => {
    const proc = Bun.spawn(
      [
        "claude",
        "-p",
        triagePrompt(project, notesDir),
        "--allowedTools",
        `${OUTLOOK}outlook_email_search`,
        `${OUTLOOK}chat_message_search`,
        `${OUTLOOK}read_resource`,
        "ToolSearch", // connector tools can be deferred and must be loadable
      ],
      { cwd: project, stdout: "pipe", stderr: "pipe", stdin: "ignore" },
    );
    const timer = setTimeout(() => proc.kill(), TIMEOUT_MS);
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    clearTimeout(timer);
    const output = (out || err).trim();
    try {
      mkdirSync(join(project, "logs"), { recursive: true });
      writeFileSync(join(project, "logs", "scan-last.log"), `exit ${code} at ${new Date().toISOString()}
--- stdout
${out}
--- stderr
${err}
`);
    } catch {
      /* diagnostics are best effort */
    }
    if (code !== 0 || /SCAN FAILED/i.test(output.split("\n").pop() ?? "")) return { ok: false, output };
    ingestMessages(notesDir, parseProposals(output));
    try {
      // Log entries, contacts and facts the scan noticed wait with the other suggestions until the PM accepts them.
      addSuggestions(notesDir, parseSuggestions(output, "brain").filter((s) => BRAIN_KINDS.has(s.kind)), "scan");
    } catch {
      /* the action items are already in; a malformed brain block must not fail the scan */
    }
    return { ok: true, output };
  };
}

const statePath = (dir: string) => join(dir, "scan-state.json");
function loadLastScan(dir: string): string {
  try {
    return existsSync(statePath(dir)) ? (JSON.parse(readFileSync(statePath(dir), "utf8")).lastScanAt ?? "") : "";
  } catch {
    return "";
  }
}

const TOOLS_UNAVAILABLE = /(not|n't|never) (yet )?available|no such tool|not connected/i;

/** Remote connector tools can miss the first turn of a headless run, so a scan that fails for that reason is tried once more. */
export function createScanner(dir: string, run: ScanRun, retryDelayMs = 8000) {
  let state: ScanState = { status: "idle", startedAt: "", finishedAt: "", lastScanAt: loadLastScan(dir), added: 0, message: "" };
  const count = () => listItems(dir).filter((i) => i.emailId).length;
  const finish = (before: number, status: "done" | "error", message: string) => {
    const at = new Date().toISOString();
    state = { ...state, status, finishedAt: at, lastScanAt: at, added: Math.max(0, count() - before), message };
    try {
      writeFileSync(statePath(dir), JSON.stringify({ lastScanAt: at }));
    } catch {
      /* the scan result still stands if the note cannot be written */
    }
  };

  return {
    state: (): ScanState => ({ ...state }),
    /** Start a scan. Returns false, and starts nothing, while one is already running. */
    start(): boolean {
      if (state.status === "running") return false;
      const before = count();
      state = { ...state, status: "running", startedAt: new Date().toISOString(), finishedAt: "", added: 0, message: "" };
      const attempt = async () => {
        let r = await run();
        if (!r.ok && TOOLS_UNAVAILABLE.test(r.output)) {
          await Bun.sleep(retryDelayMs);
          r = await run();
        }
        return r;
      };
      attempt()
        .then((r) => finish(before, r.ok ? "done" : "error", r.output.split("\n").pop() ?? ""))
        .catch((e) => finish(before, "error", (e as Error).message));
      return true;
    },
  };
}
