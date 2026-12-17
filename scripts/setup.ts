// First-run setup: asks for the details that are yours and writes them to local, git-ignored files.
// Run it with: bun scripts/setup.ts   (scripts/start.sh runs it for you the first time, in a terminal)
import { join, resolve } from "node:path";
import { applySetup, loadProfile, needsSetup } from "../src/setup";

const project = resolve(import.meta.dir, "..");
const dir = process.env.NOTES_DIR ? resolve(process.env.NOTES_DIR) : join(project, "notes");

const ask = (q: string, fallback = "") => (prompt(q) ?? "").trim() || fallback;

console.log("Task Manager setup. Your answers stay on this machine (notes/config.json, notes/profile.json, deploy/taskmanager.service are not committed).\n");
console.log("1. Describe yourself in a sentence or two. The email and Teams scan uses it to decide what needs your action.");
const about = ask(`   e.g. "I am a PM on controls engineering projects." > `, loadProfile(dir).about);
console.log("\n2. Your projects, separated by commas. 'Unassigned' is always there; you can change these later from the dashboard.");
const projects = ask("   e.g. Alpha, Beta > ").split(",").map((p) => p.trim()).filter(Boolean);

const answers = { about, projects };
let r = applySetup(project, dir, answers);
if (r.kept.length && (ask(`\n${r.kept.join(", ")} already exist${r.kept.length > 1 ? "" : "s"}. Replace ${r.kept.length > 1 ? "them" : "it"}? (y/N) `).toLowerCase() === "y")) {
  r = applySetup(project, dir, answers, true);
}
console.log(r.written.length ? `\nWrote: ${r.written.join(", ")}` : "\nNothing changed.");
if (needsSetup(dir)) console.log("Note: profile.json was kept as it was.");
console.log("Start the app with: bash scripts/start.sh");
