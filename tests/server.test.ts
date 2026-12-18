import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server";

let server: ReturnType<typeof createServer>;
let base: string;

beforeAll(() => {
  server = createServer(mkdtempSync(join(tmpdir(), "tm-srv-")), 0);
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

test("server accepts connections only from this machine", () => {
  expect(server.hostname).toBe("127.0.0.1");
});

test("requests for a foreign Host are refused", async () => {
  const r = await fetch(`${base}/api/items`, { headers: { Host: "evil.example.com" } });
  expect(r.status).toBe(403);
});

test("create, edit and list items over HTTP", async () => {
  const created = await (await fetch(`${base}/api/items`, { method: "POST", body: JSON.stringify({ title: "HTTP item", project: "P" }) })).json();
  await fetch(`${base}/api/items/${created.id}`, { method: "PUT", body: JSON.stringify({ status: "Done" }) });
  const items = await (await fetch(`${base}/api/items`)).json();
  expect(items.find((i: any) => i.id === created.id).status).toBe("Done");
});

test("the file editor refuses paths outside the notes directory", async () => {
  const r = await fetch(`${base}/api/file?path=${encodeURIComponent("../../package.json")}`);
  expect(r.status).toBe(400);
  const w = await fetch(`${base}/api/file?path=${encodeURIComponent("../evil.md")}`, { method: "PUT", body: JSON.stringify({ content: "x" }) });
  expect(w.status).toBe(400);
});

test("ingest endpoint proposes into the Inbox once", async () => {
  const body = JSON.stringify([{ emailId: "srv1", subject: "S", from: "f", title: "From mail" }]);
  const a = await (await fetch(`${base}/api/ingest`, { method: "POST", body })).json();
  const b = await (await fetch(`${base}/api/ingest`, { method: "POST", body })).json();
  expect(a).toHaveLength(1);
  expect(a[0].status).toBe("Inbox");
  expect(b).toHaveLength(0);
});

test("an Inbox item can be added to an existing item over HTTP", async () => {
  const target = await (await fetch(`${base}/api/items`, { method: "POST", body: JSON.stringify({ title: "Target" }) })).json();
  const [inbox] = await (await fetch(`${base}/api/ingest`, { method: "POST", body: JSON.stringify([{ emailId: "srv-merge", subject: "S", from: "f", title: "Fold me in" }]) })).json();
  const r = await fetch(`${base}/api/items/${inbox.id}/merge`, { method: "POST", body: JSON.stringify({ into: target.id, as: "subtask" }) });
  expect(r.status).toBe(200);
  expect((await r.json()).subtasks.map((s: any) => s.text)).toEqual(["Fold me in"]);
  expect((await fetch(`${base}/api/items/${inbox.id}`)).status).toBe(404);
  const bad = await fetch(`${base}/api/items/${target.id}/merge`, { method: "POST", body: JSON.stringify({ into: target.id, as: "note" }) });
  expect(bad.status).toBe(400);
});

test("a read right after a write sees the write, even though reads are kept for a few seconds", async () => {
  const get = async () => (await (await fetch(`${base}/api/items`)).json()) as { id: string; status: string }[];
  const made = await (await fetch(`${base}/api/items`, { method: "POST", body: JSON.stringify({ title: "Cache check", project: "P" }) })).json();
  expect((await get()).find((i) => i.id === made.id)!.status).toBe("To do");
  await fetch(`${base}/api/items/${made.id}`, { method: "PUT", body: JSON.stringify({ status: "Done" }) });
  expect((await get()).find((i) => i.id === made.id)!.status).toBe("Done");
  await fetch(`${base}/api/items/${made.id}`, { method: "DELETE" });
  expect((await get()).some((i) => i.id === made.id)).toBe(false);
});

test("the Outlook endpoint runs the lookup only for a valid message id sent by POST", async () => {
  const seen: string[] = [];
  const s = createServer(mkdtempSync(join(tmpdir(), "tm-ol-")), 0, undefined, undefined, undefined, async (id) => (seen.push(id), true));
  const u = `http://127.0.0.1:${s.port}/api/outlook/open`;
  try {
    const ok = await fetch(u, { method: "POST", body: JSON.stringify({ id: "<a@example.com>" }) });
    expect(ok.status).toBe(200);
    expect((await fetch(u, { method: "POST", body: JSON.stringify({ id: "<a b@example.com>" }) })).status).toBe(400);
    expect((await fetch(u)).status).not.toBe(200);
    expect(seen).toEqual(["<a@example.com>"]);
  } finally {
    s.stop(true);
  }
});
