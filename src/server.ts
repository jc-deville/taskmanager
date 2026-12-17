import { resolve, join } from "node:path";
import * as store from "./store";
import { createScanner, claudeScanRun, type ScanRun } from "./scan";
import { shouldScanNow } from "./schedule";
import { needsSetup } from "./setup";
import * as ai from "./ai";
import { claudeCalendarRun, createCalendarSync, loadCalendar, todayView, type CalendarRun } from "./calendar";

export const HOST = "127.0.0.1";

const json = (data: unknown, status = 200) => Response.json(data, { status });
const withSubtasks = (i: store.Item) => ({ ...i, subtasks: store.parseSubtasks(i.body) });

export function createServer(dir: string, port = 4321, scanRun?: ScanRun, calendarRun?: CalendarRun, aiRun?: ai.AiRun) {
  const root = resolve(dir);
  store.loadConfig(root);
  const scanner = createScanner(root, scanRun ?? claudeScanRun(join(import.meta.dir, ".."), root));
  const calendar = createCalendarSync(root, calendarRun ?? claudeCalendarRun(join(import.meta.dir, "..")));
  const project = join(import.meta.dir, "..");
  const run = aiRun ?? ai.claudeAiRun(project);
  let reviewing = false;
  /** What is running and when things last happened, so the AI can answer about the system. */
  const systemStatus = () => {
    const s = scanner.state(), c = calendar.state(), cache = loadCalendar(root);
    return [
      `Scan: ${s.status}${s.lastScanAt ? `, last finished ${s.lastScanAt}` : ", never run"}${s.message ? ` (${s.message})` : ""}`,
      `Calendar sync: ${c.status}${cache.syncedAt ? `, last synced ${cache.syncedAt}` : ", never synced"}`,
      `AI review running: ${reviewing ? "yes" : "no"}`,
    ].join("\n");
  };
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

      try {
        const p = url.pathname;
        const m = req.method;
        if (m === "GET" && (p === "/" || p === "/index.html")) return new Response(Bun.file(join(pub, "index.html")));
        if (m === "GET" && p === "/board.js") return new Response(Bun.file(join(pub, "board.js")), { headers: { "content-type": "text/javascript" } });
        if (p === "/api/scan" && m === "GET") return json(scanner.state());
        if (p === "/api/scan" && m === "POST") {
          const started = scanner.start();
          if (started) void calendar.sync(); // keep the calendar as fresh as the scan, which may suggest events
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
        if (sg && sg[2] && m === "POST") return json(withSubtasks(ai.acceptSuggestion(root, sg[1])));
        if (sg && !sg[2] && m === "DELETE") {
          ai.dismissSuggestion(root, sg[1]);
          return json({ ok: true });
        }
        if (p === "/api/calendar" && m === "GET") {
          const cache = loadCalendar(root);
          return json({ ...calendar.state(), syncedAt: cache.syncedAt, events: cache.events, today: todayView(cache.events, store.listItems(root)) });
        }
        if (p === "/api/calendar/sync" && m === "POST") {
          void calendar.sync();
          return json(calendar.state(), 202);
        }
        if (p === "/api/projects") {
          if (m === "GET") return json(store.listProjects(root));
          if (m === "POST") store.addProject(root, (await req.json()).name ?? "");
          else if (m === "PUT") {
            const b = await req.json();
            store.renameProject(root, b.from ?? "", b.to ?? "");
          } else if (m === "DELETE") store.removeProject(root, url.searchParams.get("name") ?? "");
          else return json({ error: "Not found" }, 404);
          return json(store.listProjects(root));
        }
        if (m === "GET" && p === "/api/config") return json(store.loadConfig(root));
        if (m === "PUT" && p === "/api/config") {
          store.saveConfig(root, await req.json());
          return json(store.loadConfig(root));
        }
        if (m === "GET" && p === "/api/items") return json(store.listItems(root).map(withSubtasks));
        if (m === "POST" && p === "/api/items") return json(withSubtasks(store.createItem(root, await req.json())), 201);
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
      }
    },
  });
  return Object.assign(server, { scanner, calendar });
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
