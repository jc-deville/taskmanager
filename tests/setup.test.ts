import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySetup, loadProfile, needsSetup, DEFAULT_ABOUT } from "../src/setup";
import { loadConfig, saveConfig } from "../src/store";
import { triagePrompt } from "../src/scan";

const repo = join(import.meta.dir, "..");
let project: string;
let dir: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "tm-proj-"));
  dir = join(project, "notes");
  mkdirSync(join(project, "deploy"), { recursive: true });
  copyFileSync(join(repo, "deploy", "taskmanager.service.example"), join(project, "deploy", "taskmanager.service.example"));
});
const answers = { about: "I am a PM at Acme, mostly on Alpha.", projects: ["Alpha", "Beta"] };

test("setup writes the person's description and project list to files in their notes directory", () => {
  expect(needsSetup(dir)).toBe(true);
  expect(loadProfile(dir).about).toBe(DEFAULT_ABOUT);
  const r = applySetup(project, dir, answers);
  expect(r.kept).toEqual([]);
  expect(needsSetup(dir)).toBe(false);
  expect(loadProfile(dir).about).toBe(answers.about);
  expect(loadConfig(dir).projects).toEqual(["Unassigned", "Alpha", "Beta"]);
  expect(existsSync(join(dir, "profile.json"))).toBe(true);
});

test("setup keeps files that are already there unless the person agrees to replace them", () => {
  applySetup(project, dir, answers);
  const cfg = loadConfig(dir);
  cfg.projects.push("Added later");
  saveConfig(dir, cfg);
  const again = applySetup(project, dir, { about: "Someone else", projects: ["Gamma"] });
  expect(again.written).toEqual([]);
  expect(again.kept.sort()).toEqual(["config.json", "profile.json", "taskmanager.service"]);
  expect(loadConfig(dir).projects).toContain("Added later");
  expect(loadProfile(dir).about).toBe(answers.about);
  const replaced = applySetup(project, dir, { about: "Someone else", projects: ["Gamma"] }, true);
  expect(replaced.kept).toEqual([]);
  expect(loadProfile(dir).about).toBe("Someone else");
  expect(loadConfig(dir).projects).toEqual(["Unassigned", "Gamma"]);
});

test("the files that hold a person's description, project list and service file are ignored by git", async () => {
  for (const f of ["notes/profile.json", "notes/config.json", "deploy/taskmanager.service"]) {
    const proc = Bun.spawn(["git", "check-ignore", "-q", f], { cwd: repo, stdout: "ignore", stderr: "ignore" });
    expect(await proc.exited).toBe(0);
  }
  // and the templates that stay in git are not ignored
  const tracked = Bun.spawn(["git", "check-ignore", "-q", "deploy/taskmanager.service.example"], { cwd: repo, stdout: "ignore", stderr: "ignore" });
  expect(await tracked.exited).toBe(1);
});

test("the triage prompt takes the person's description from their profile instead of from the prompt file", () => {
  const file = readFileSync(join(repo, "prompts", "triage.md"), "utf8");
  expect(file).toContain("{{about}}");
  expect(file).not.toMatch(/\bI am an? /); // no one's role is written into the tracked prompt
  applySetup(project, dir, answers);
  const prompt = triagePrompt(repo, dir);
  expect(prompt).toContain(answers.about);
  expect(prompt).not.toContain("{{about}}");
  // with no profile the prompt still reads sensibly
  expect(triagePrompt(repo, mkdtempSync(join(tmpdir(), "tm-none-")))).toContain(DEFAULT_ABOUT);
});

test("setup renders the service file from its template with the folder the app is installed in", () => {
  const template = readFileSync(join(project, "deploy", "taskmanager.service.example"), "utf8");
  expect(template).toContain("@DIR@");
  expect(template).not.toMatch(/\/mnt\/|\/Users\/|\/home\//i); // no one's install path is written into the tracked template
  applySetup(project, dir, answers);
  const out = readFileSync(join(project, "deploy", "taskmanager.service"), "utf8");
  expect(out).not.toContain("@DIR@");
  expect(out).toContain(`${project}/scripts/start.sh`);
});
