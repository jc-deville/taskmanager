// Usage: bun src/ingest.ts proposals.json
// Used by the scheduled Claude email-triage task to put proposed items in the Inbox.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ingestMessages } from "./store";

const file = process.argv[2];
if (!file) throw new Error("Usage: bun src/ingest.ts <proposals.json>");
const dir = process.env.NOTES_DIR ?? join(import.meta.dir, "..", "notes");
const { created, updated } = ingestMessages(dir, JSON.parse(readFileSync(file, "utf8")));
console.log(`Proposed ${created.length} new item(s) in the Inbox and updated ${updated.length} existing item(s).`);
