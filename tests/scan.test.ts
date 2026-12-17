import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createScanner } from "../src/scan";
import { createServer } from "../src/server";
import { ingestEmails } from "../src/store";

const tmp = () => mkdtempSync(join(tmpdir(), "tm-scan-"));
const until = async (f: () => boolean) => {
  for (let i = 0; i < 100 && !f(); i++) await Bun.sleep(10);
};

test("a second scan is refused while one is running", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let runs = 0;
  const scanner = createScanner(tmp(), async () => {
    runs++;
    await gate;
    return { ok: true, output: "" };
  });
  expect(scanner.start()).toBe(true);
  expect(scanner.start()).toBe(false);
  expect(scanner.state().status).toBe("running");
  release();
  await until(() => scanner.state().status !== "running");
  expect(runs).toBe(1);
  expect(scanner.start()).toBe(true);
});

test("a finished scan reports success and items added", async () => {
  const dir = tmp();
  const scanner = createScanner(dir, async () => {
    ingestEmails(dir, [
      { emailId: "a", subject: "S", from: "f", title: "One" },
      { emailId: "b", subject: "S", from: "f", title: "Two" },
    ]);
    return { ok: true, output: "Looked at 5 emails and proposed 2 items." };
  });
  scanner.start();
  await until(() => scanner.state().status !== "running");
  const s = scanner.state();
  expect(s.status).toBe("done");
  expect(s.added).toBe(2);
  expect(s.message).toContain("proposed 2");
  expect(s.finishedAt).not.toBe("");
});

test("a failed scan reports an error", async () => {
  const scanner = createScanner(tmp(), async () => {
    throw new Error("Outlook not connected");
  });
  scanner.start();
  await until(() => scanner.state().status !== "running");
  expect(scanner.state().status).toBe("error");
  expect(scanner.state().message).toContain("Outlook not connected");
});

test("the scan endpoint answers 409 while a scan runs", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const server = createServer(
    tmp(),
    0,
    async () => {
      await gate;
      return { ok: true, output: "" };
    },
    async () => ({ ok: false, output: "SYNC FAILED: not used in this test" }),
  );
  const base = `http://127.0.0.1:${server.port}`;
  const first = await fetch(`${base}/api/scan`, { method: "POST" });
  const second = await fetch(`${base}/api/scan`, { method: "POST" });
  expect(first.status).toBe(202);
  expect(second.status).toBe(409);
  expect((await (await fetch(`${base}/api/scan`)).json()).status).toBe("running");
  release();
  server.stop(true);
});

test("a scan that fails because its tools are not available is retried once", async () => {
  let runs = 0;
  const scanner = createScanner(
    tmp(),
    async () => {
      runs++;
      return runs === 1
        ? { ok: false, output: "SCAN FAILED: the Outlook tools aren't available in this session" }
        : { ok: true, output: "Looked at 3 emails and 0 Teams messages; proposed 0 new items and 0 updates." };
    },
    0,
  );
  scanner.start();
  await until(() => scanner.state().status !== "running");
  expect(runs).toBe(2);
  expect(scanner.state().status).toBe("done");
});

test("a scan that fails for another reason is not retried", async () => {
  let runs = 0;
  const scanner = createScanner(
    tmp(),
    async () => {
      runs++;
      return { ok: false, output: "SCAN FAILED: the proposals could not be read" };
    },
    0,
  );
  scanner.start();
  await until(() => scanner.state().status !== "running");
  expect(runs).toBe(1);
  expect(scanner.state().status).toBe("error");
});
