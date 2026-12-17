import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as store from "../src/store";
import { createServer } from "../src/server";

const tmp = () => mkdtempSync(join(tmpdir(), "tm-proj-"));

test("a renamed project carries its items to the new name", () => {
  const dir = tmp();
  const a = store.createItem(dir, { title: "A", project: "Old" });
  const b = store.createItem(dir, { title: "B", project: "Other" });
  store.renameProject(dir, "Old", "New");
  expect(store.getItem(dir, a.id)!.project).toBe("New");
  expect(store.getItem(dir, b.id)!.project).toBe("Other");
  const names = store.loadConfig(dir).projects;
  expect(names).toContain("New");
  expect(names).not.toContain("Old");
});

test("renaming onto an existing project merges the two", () => {
  const dir = tmp();
  const a = store.createItem(dir, { title: "A", project: "One" });
  store.createItem(dir, { title: "B", project: "Two" });
  store.renameProject(dir, "One", "two");
  expect(store.getItem(dir, a.id)!.project).toBe("Two");
  expect(store.loadConfig(dir).projects.filter((p) => p.toLowerCase() === "two")).toHaveLength(1);
});

test("a removed project moves its items to Unassigned and deletes none", () => {
  const dir = tmp();
  const a = store.createItem(dir, { title: "A", project: "Gone" });
  store.removeProject(dir, "Gone");
  expect(store.getItem(dir, a.id)!.project).toBe("Unassigned");
  expect(store.listItems(dir)).toHaveLength(1);
  expect(store.loadConfig(dir).projects).not.toContain("Gone");
});

test("Unassigned cannot be removed", () => {
  const dir = tmp();
  expect(() => store.removeProject(dir, "Unassigned")).toThrow();
  expect(store.loadConfig(dir).projects).toContain("Unassigned");
});

test("project names are unique ignoring case and surrounding spaces", () => {
  const dir = tmp();
  store.addProject(dir, "Alpha");
  store.addProject(dir, "  alpha ");
  store.addProject(dir, "");
  const names = store.loadConfig(dir).projects.filter((p) => p.toLowerCase() === "alpha");
  expect(names).toEqual(["Alpha"]);
  expect(store.loadConfig(dir).projects.every((p) => p.trim() === p && p !== "")).toBe(true);
});

test("the project list reports how many items each project holds", () => {
  const dir = tmp();
  store.createItem(dir, { title: "A", project: "P" });
  store.createItem(dir, { title: "B", project: "P" });
  const row = store.listProjects(dir).find((p) => p.name === "P");
  expect(row?.count).toBe(2);
});

test("the project endpoints add, rename and remove", async () => {
  const server = createServer(tmp(), 0);
  const base = `http://127.0.0.1:${server.port}`;
  const send = (method: string, path: string, body?: unknown) =>
    fetch(base + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  await send("POST", "/api/projects", { name: "Alpha" });
  await send("POST", "/api/items", { title: "X", project: "Alpha" });
  await send("PUT", "/api/projects", { from: "Alpha", to: "Beta" });
  let list = await (await send("GET", "/api/projects")).json();
  expect(list.find((p: any) => p.name === "Beta").count).toBe(1);
  await send("DELETE", "/api/projects?name=Beta");
  list = await (await send("GET", "/api/projects")).json();
  expect(list.find((p: any) => p.name === "Beta")).toBeUndefined();
  expect(list.find((p: any) => p.name === "Unassigned").count).toBe(1);
  expect((await send("DELETE", "/api/projects?name=Unassigned")).status).toBe(400);
  server.stop(true);
});
