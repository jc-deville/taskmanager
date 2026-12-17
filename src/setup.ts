import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG, saveConfig } from "./store";

export type Profile = { about: string };
export type SetupAnswers = { about: string; projects: string[] };

/** Used in the triage prompt until the person has run setup. */
export const DEFAULT_ABOUT = "I am a project manager.";

const profilePath = (dir: string) => join(dir, "profile.json");
const oneLine = (s: unknown) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();

export function loadProfile(dir: string): Profile {
  try {
    if (existsSync(profilePath(dir))) {
      const about = oneLine(JSON.parse(readFileSync(profilePath(dir), "utf8")).about);
      if (about) return { about };
    }
  } catch {
    /* an unreadable profile falls back to the default */
  }
  return { about: DEFAULT_ABOUT };
}

/** True until setup has written the profile. */
export function needsSetup(dir: string): boolean {
  return !existsSync(profilePath(dir));
}

/**
 * Write the files that hold one person's details: their project list, their description for the prompts, and the service file rendered from its template.
 * A file that is already there is kept, and named in `kept`, unless `replace` is true.
 */
export function applySetup(project: string, dir: string, answers: SetupAnswers, replace = false): { written: string[]; kept: string[] } {
  const written: string[] = [];
  const kept: string[] = [];
  const put = (name: string, path: string, content: string) => {
    if (existsSync(path) && !replace) return void kept.push(name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
    written.push(name);
  };

  const projects = [...new Set(["Unassigned", ...answers.projects.map(oneLine).filter(Boolean)])];
  mkdirSync(dir, { recursive: true });
  put("config.json", join(dir, "config.json"), JSON.stringify({ ...DEFAULT_CONFIG, projects }, null, 2));
  put("profile.json", profilePath(dir), JSON.stringify({ about: oneLine(answers.about) || DEFAULT_ABOUT }, null, 2));

  const template = join(project, "deploy", "taskmanager.service.example");
  if (existsSync(template)) {
    put("taskmanager.service", join(project, "deploy", "taskmanager.service"), readFileSync(template, "utf8").replaceAll("@DIR@", project));
  }
  return { written, kept };
}
