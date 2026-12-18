import { resolve, join } from "node:path";
import * as store from "./store";
import { createScanner, claudeScanRun, type ScanRun } from "./scan";
import { shouldScanNow } from "./schedule";
import { needsSetup } from "./setup";
import * as ai from "./ai";
import * as brain from "./brain";
import { appRef } from "./links";
import { openMessage, powershellOutlookRun, validMessageId, type OutlookRun } from "./outlook";
import { findChangesAsync, noteFolders, syncNotes } from "./notesync";
import { claudeCalendarRun, createCalendarSync, loadCalendar, todayView, type CalendarRun } from "./calendar";

export const HOST = "127.0.0.1";

const json = (data: unknown, status = 200) => Response.json(data, { status });
const withSubtasks = (i: store.Item) => ({
  ...i,
  links: i.links.map((l) => ({ ...l, app: appRef(l) })),
  subtasks: store.parseSubtasks(i.body),
});

export function createServer(dir: string, port = 4321, scanRun?: ScanRun, calendarRun?: CalendarRun, aiRun?: ai.AiRun, outlookRun: OutlookRun = powershellOutlookRun) {
  const root = resolve(dir);
  store.loadConfig(root);
  const scanner = createScanner(root, scanRun ?? claudeScanRun(join(import.meta.dir, ".."), root));
  const calendar = createCalendarSync(root, calendarRun ?? claudeCalendarRun(join(import.meta.dir, "..")));
  const project = join(import.meta.dir, "..");
  const run = aiRun ?? ai.claudeAiRun(project);
  let reviewing = false;
  let syncing = false;
  let refreshing = false;
  /** One notes sync at a time; null when one is already running. */
  const runNotes = async () => {
    if (syncing) return null;
    syncing = true;
    try {
      return await syncNotes(root, project, run);
    } finally {
      syncing = false;
    }
  };
  /** What is running and when things last happened, so the AI can answer about the system. */
  const systemStatus = () => {
    const s = scanner.state(), c = calendar.state(), cache = loadCalendar(root);
    return [
      `Scan: ${s.status}${s.lastScanAt ? `, last finished ${s.lastScanAt}` : ", never run"}${s.message ? ` (${s.message})` : ""}`,
      `Calendar sync: ${c.status}${cache.syncedAt ? `, last synced ${cache.syncedAt}` : ", never synced"}`,
      `AI review running: ${reviewing ? "yes" : "no"}`,
    ].join("\n");
  };
  /** One brain refresh at a time; null when one is already running. */
  const runBrain = async () => {
    if (refreshing) return null;
    refreshing = true;
    try {
      return await ai.reviewBrain(root, project, run, systemStatus());
    } finally {
      refreshing = false;
    }
  };
  /** What a scan starts alongside itself: read new meeting notes, then refresh the brain from the board. Failures are logged, never thrown. */
  const refreshAll = async () => {
    for (const step of [runNotes, runBrain]) {
      try {
        await step();
      } catch (e) {
        console.error("brain sync step failed:", (e as Error).message);
      }
    }
  };
  /**
   * Reads from the notes folder are slow (it is on a synced drive), and one page load asks for several. Answers are kept for a few
   * seconds and dropped at once by any request that is not a GET, so what you just saved is what you see. Changes made by hand
   * in the files show up after the time is up.
   */
  const cache = new Map<string, { at: number; v: unknown }>();
  const memo = <T>(key: string, fn: () => T, ttlMs = 5000): T => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.v as T;
    const v = fn();
    cache.set(key, { at: Date.now(), v });
    return v;
  };
  const cachedItems = () => memo("items", () => store.listItemsAsync(root));
  const pub = join(import.meta.dir, "..", "public");

  const server = Bun.serve({
    hostname: HOST,
    idleTimeout: 255, // seconds (the maximum): an AI review or chat answer can take minutes
    port,
    async fetch(req) {
      const url = new URL(req.url);
      // Refuse requests whose Host is not this machine (DNS rebinding).
      const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
      if (!["127.0.0.1", "localhost"].includes(host)) return json({ error: "Forbidden host" }, 403);

      if (req.method !== "GET") cache.clear();
      try {
        const p = url.pathname;
        const m = req.method;
        if (m === "GET" && (p === "/" || p === "/index.html")) return new Response(Bun.file(join(pub, "index.html")));
        if (m === "GET" && p === "/brain.js") return new Response(Bun.file(join(pub, "brain.js")), { headers: { "content-type": "text/javascript" } });
        if (m === "GET" && p === "/board.js") return new Response(Bun.file(join(pub, "board.js")), { headers: { "content-type": "text/javascript" } });
        if (p === "/api/scan" && m === "GET") return json(scanner.state());
        if (p === "/api/scan" && m === "POST") {
          const started = scanner.start();
          if (started) {
            void calendar.sync(); // keep the calendar as fresh as the scan, which may suggest events
            void refreshAll(); // and the project brain as fresh as the board
          }
          return started ? json(scanner.state(), 202) : json(scanner.state(), 409);
        }
        if (p === "/api/suggestions" && m === "GET") return json({ reviewing, suggestions: ai.loadSuggestions(root) });
        if (p === "/api/review" && m === "POST") {
          if (reviewing) return json({ error: "A review is already running" }, 409);
          reviewing = true;
          try {
            return json({ suggestions: await ai.reviewBoard(root, project, run, systemStatus()) });
          } finally {
            reviewing = false;
          }
        }
        if (p === "/api/chat" && m === "POST") {
          const b = await req.json();
          const msg = String(b.message ?? "").trim();
          if (!msg) return json({ error: "Invalid: write a message" }, 400);
          return json(await ai.chat(root, project, run, msg, Array.isArray(b.history) ? b.history : [], systemStatus()));
        }
        if (p === "/api/suggestions/accept-all" && m === "POST") return json(ai.acceptAll(root));
        const sg = p.match(/^\/api\/suggestions\/([a-f0-9]+)(\/accept)?$/);
        if (sg && sg[2] && m === "POST") {
          const accepted = ai.acceptSuggestion(root, sg[1]);
          return json(accepted ? withSubtasks(accepted) : { ok: true });
        }
        if (sg && !sg[2] && m === "DELETE") {
          ai.dismissSuggestion(root, sg[1]);
          return json({ ok: true });
        }
        if (p === "/api/calendar" && m === "GET") {
          const cache = loadCalendar(root);
          return json({ ...calendar.state(), syncedAt: cache.syncedAt, events: cache.events, today: todayView(cache.events, await cachedItems()) });
        }
        if (p === "/api/calendar/sync" && m === "POST") {
          void calendar.sync();
          return json(calendar.state(), 202);
        }
        if (p === "/api/projects") {
          if (m === "GET") return json(memo("projects", () => store.listProjects(root)));
          if (m === "POST") store.addProject(root, (await req.json()).name ?? "");
          else if (m === "PUT") {
            const b = await req.json();
            store.renameProject(root, b.from ?? "", b.to ?? "");
          } else if (m === "DELETE") store.removeProject(root, url.searchParams.get("name") ?? "");
          else return json({ error: "Not found" }, 404);
          return json(store.listProjects(root));
        }
        if (p === "/api/notes") {
          if (m === "GET") return json({ syncing, ...(await memo("notes", async () => ({ changed: (await findChangesAsync(root, project)).map((c) => c.rel), folders: noteFolders(root, project).length }), 20000)) });
          if (m === "POST") {
            const r = await runNotes();
            return r ? json(r) : json({ error: "A notes sync is already running" }, 409);
          }
        }
        if (p === "/api/brain/refresh" && m === "POST") {
          const r = await runBrain();
          return r ? json({ suggestions: r.length }) : json({ error: "A refresh is already running" }, 409);
        }
        if (p === "/api/pages") {
          if (m === "GET") return json(await memo("pages", () => brain.listProjectPagesAsync(root)));
          if (m === "POST") return json(brain.saveProjectPage(root, { ...(await req.json()), id: undefined }), 201);
        }
        const pg = p.match(/^\/api\/pages\/([^/]+)(\/diagram)?$/);
        if (pg) {
          const [, id, diagram] = pg;
          if (diagram && m === "GET") return json(brain.getDiagram(root, id));
          if (diagram && m === "PUT") return json(brain.saveDiagram(root, id, await req.json()));
          if (!diagram && m === "GET") return brain.getProjectPage(root, id) ? json(brain.getProjectPage(root, id)) : json({ error: "Not found" }, 404);
          if (!diagram && m === "PUT") return json(brain.saveProjectPage(root, { ...(await req.json()), id }));
          if (!diagram && m === "DELETE") {
            brain.deleteProjectPage(root, id);
            return json({ ok: true });
          }
        }
        if (p === "/api/contacts") {
          if (m === "GET") return json(await memo("contacts", () => brain.listContactsAsync(root)));
          if (m === "POST") return json(brain.saveContact(root, { ...(await req.json()), id: undefined }), 201);
        }
        const ct = p.match(/^\/api\/contacts\/([^/]+)$/);
        if (ct) {
          if (m === "GET") return brain.getContact(root, ct[1]) ? json(brain.getContact(root, ct[1])) : json({ error: "Not found" }, 404);
          if (m === "PUT") return json(brain.saveContact(root, { ...(await req.json()), id: ct[1] }));
          if (m === "DELETE") {
            brain.deleteContact(root, ct[1]);
            return json({ ok: true });
          }
        }
        if (p === "/api/log") {
          if (m === "GET") {
            const project = url.searchParams.get("project") ?? undefined, contact = url.searchParams.get("contact") ?? undefined;
            return json(await memo(`log:${project}:${contact}`, () => brain.listLogAsync(root, { project, contact })));
          }
          if (m === "POST") return json(brain.saveLogEntry(root, { ...(await req.json()), id: undefined }), 201);
        }
        const lg = p.match(/^\/api\/log\/([^/]+)$/);
        if (lg) {
          if (m === "PUT") return json(brain.saveLogEntry(root, { ...(await req.json()), id: lg[1] }));
          if (m === "DELETE") {
            brain.deleteLogEntry(root, lg[1]);
            return json({ ok: true });
          }
        }
        if (m === "GET" && p === "/api/config") return json(memo("config", () => store.loadConfig(root)));
        if (m === "PUT" && p === "/api/config") {
          store.saveConfig(root, await req.json());
          return json(store.loadConfig(root));
        }
        if (m === "GET" && p === "/api/items") return json(await memo("items+subtasks", async () => (await cachedItems()).map(withSubtasks)));
        if (m === "POST" && p === "/api/items") return json(withSubtasks(store.createItem(root, await req.json())), 201);
        if (m === "POST" && p === "/api/outlook/open") {
          const id = (await req.json().catch(() => ({})))?.id;
          if (!validMessageId(id)) return json({ error: "Not a valid message id" }, 400);
          return (await openMessage(id, outlookRun)) ? json({ ok: true }) : json({ error: "Outlook could not find that message. Is classic Outlook open?" }, 404);
        }
        if (m === "POST" && p === "/api/ingest") return json(store.ingestEmails(root, await req.json()).map(withSubtasks), 201);
        if (m === "POST" && p === "/api/markdown") return json({ html: Bun.markdown.html((await req.json()).text ?? "") });

        const cal = p.match(/^\/api\/items\/([^/]+)\/calendar(?:\/(confirm|dismiss))?$/);
        if (cal) {
          const [, id, action] = cal;
          if (!store.validId(id)) return json({ error: "Invalid id" }, 400);
          if (!action && m === "POST") return json(withSubtasks(store.linkCalendarEvent(root, id, String((await req.json()).eventId ?? ""))));
          if (!action && m === "DELETE") return json(withSubtasks(store.unlinkCalendarEvent(root, id, url.searchParams.get("eventId") ?? "")));
          if (action === "confirm" && m === "POST") return json(withSubtasks(store.confirmSuggestedEvent(root, id)));
          if (action === "dismiss" && m === "POST") return json(withSubtasks(store.dismissSuggestedEvent(root, id)));
        }

        const sub = p.match(/^\/api\/items\/([^/]+)(?:\/(accept|reject|merge|subtasks)(?:\/(\d+))?)?$/);
        if (sub) {
          const [, id, action, n] = sub;
          if (!store.validId(id)) return json({ error: "Invalid id" }, 400);
          if (!action) {
            if (m === "GET") {
              const it = store.getItem(root, id);
              return it ? json(withSubtasks(it)) : json({ error: "Not found" }, 404);
            }
            if (m === "PUT") return json(withSubtasks(store.updateItem(root, id, await req.json())));
            if (m === "DELETE") {
              store.deleteItem(root, id);
              return json({ ok: true });
            }
          }
          if (action === "accept" && m === "POST") return json(withSubtasks(store.acceptItem(root, id)));
          if (action === "merge" && m === "POST") {
            const b = await req.json();
            return json(withSubtasks(store.mergeItem(root, id, String(b.into ?? ""), b.as)));
          }
          if (action === "reject" && m === "POST") {
            store.rejectItem(root, id);
            return json({ ok: true });
          }
          if (action === "subtasks" && m === "POST" && n === undefined)
            return json(withSubtasks(store.addSubtask(root, id, (await req.json()).text)));
          if (action === "subtasks" && m === "POST" && n !== undefined)
            return json(withSubtasks(store.toggleSubtask(root, id, Number(n))));
        }

        if (m === "GET" && p === "/api/files") return json(store.listNoteFiles(root));
        if (p === "/api/file") {
          const rel = url.searchParams.get("path") ?? "";
          if (m === "GET") return json({ path: rel, content: store.readNoteFile(root, rel) });
          if (m === "PUT") {
            store.writeNoteFile(root, rel, (await req.json()).content ?? "");
            return json({ ok: true });
          }
        }
        return json({ error: "Not found" }, 404);
      } catch (e) {
        const msg = (e as Error).message;
        return json({ error: msg }, /outside|Only \.md|Invalid/.test(msg) ? 400 : 500);
      } finally {
        if (req.method !== "GET") cache.clear(); // a write just finished: drop anything read while it ran
      }
    },
  });
  return Object.assign(server, { scanner, calendar, runNotes, runBrain, refreshAll });
}

if (import.meta.main) {
  const dir = process.env.NOTES_DIR ?? join(import.meta.dir, "..", "notes");
  const port = Number(process.env.PORT ?? 4321);
  let s: ReturnType<typeof createServer>;
  try {
    s = createServer(dir, port);
  } catch (e) {
    if ((e as any).code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use. The Task Manager may already be running: open http://localhost:${port}, or start another copy with PORT=4322.`);
      process.exit(1);
    }
    throw e;
  }
  console.log(`Task manager on http://localhost:${s.port}  (notes: ${resolve(dir)})`);
  if (needsSetup(resolve(dir))) console.log("First run: run `bun scripts/setup.ts` to set your projects and role for the email scan.");

  // Background auto-scan: check once a minute whether a scan is due. Off by default; turn it on from the dashboard.
  const tick = setInterval(() => {
    try {
      const cfg = store.loadConfig(resolve(dir)).autoScan!;
      if (shouldScanNow(new Date(), s.scanner.state().lastScanAt, cfg) && s.scanner.start()) {
        console.log(`[${new Date().toISOString()}] auto-scan started`);
        void s.calendar.sync();
        void s.refreshAll();
      }
    } catch (e) {
      console.error("auto-scan check failed:", (e as Error).message);
    }
  }, 60_000);
  const stop = () => {
    clearInterval(tick);
    s.stop();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
