// Pure helpers for the dashboard, kept apart from the page so tests can load them.

export const PREVIEW_CHOICES = [0, 1, 2, 3, 5];
export const SUBTASK_CHOICES = [0, 1, 2, 3, 5];
const PREVIEW_KEY = "previewLines";
const SUBTASK_KEY = "subtaskLines";
const SUBTASK_LINE = /^\s*[-*] \[( |x|X)\] (.*)$/;

/** The project choices offered for an item: every project in the list. */
export function projectChoices(projects) {
  return [...projects];
}

/**
 * The first `lines` lines of an item's notes, without Markdown markers. An unchecked subtask shows as "☐ title" in its place in the notes;
 * a checked subtask, and the indented notes written under any subtask, are left out.
 */
export function notePreview(body, lines, withSubtasks = true) {
  if (!(lines > 0)) return [];
  const clean = (l) => l.replace(/^\s*#+\s*/, "").replace(/\*\*|`/g, "").trim();
  const out = [];
  let underSubtask = false;
  for (const raw of String(body ?? "").split("\n")) {
    const sub = raw.match(SUBTASK_LINE);
    if (sub) {
      underSubtask = true;
      if (withSubtasks && sub[1] === " ") out.push("☐ " + clean(sub[2]));
    } else if (raw.trim() === "" || (underSubtask && /^\s/.test(raw))) {
      continue;
    } else {
      underSubtask = false;
      const t = clean(raw);
      if (t) out.push(t);
    }
  }
  return out.slice(0, lines);
}

/** The number of note lines the PM chose to show on cards; 0 (off) when none was chosen. */
export function loadPreviewLines(storage) {
  try {
    const n = Number(storage.getItem(PREVIEW_KEY));
    return PREVIEW_CHOICES.includes(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function savePreviewLines(storage, n) {
  try {
    storage.setItem(PREVIEW_KEY, String(n));
  } catch {}
}

/** The first `n` unchecked subtasks of an item, as "☐ text" lines for its board card. Checked subtasks are left out. */
export function subtaskPreview(subtasks, n) {
  if (!(n > 0)) return [];
  return (subtasks ?? []).filter((s) => !s.done).slice(0, n).map((s) => "☐ " + String(s.text).replace(/\s+/g, " ").trim());
}

/** The subtask lines a board card shows: none for an item that is Done, whatever number the PM chose. */
export function cardSubtasks(item, n) {
  return item.status === "Done" ? [] : subtaskPreview(item.subtasks, n);
}

/** The number of subtasks the PM chose to show on cards; 0 (off) when none was chosen. */
export function loadSubtaskLines(storage) {
  try {
    const n = Number(storage.getItem(SUBTASK_KEY));
    return SUBTASK_CHOICES.includes(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function saveSubtaskLines(storage, n) {
  try {
    storage.setItem(SUBTASK_KEY, String(n));
  } catch {}
}

const THEME_KEY = "theme";

/** The theme to show: the PM's saved choice if there is one, otherwise the system's colour scheme. */
export function currentTheme(storage, systemDark) {
  try {
    const t = storage.getItem(THEME_KEY);
    if (t === "light" || t === "dark") return t;
  } catch {}
  return systemDark ? "dark" : "light";
}

/** Switch between light and dark, keep the new choice for later visits, and return it. */
export function toggleTheme(storage, systemDark) {
  const next = currentTheme(storage, systemDark) === "dark" ? "light" : "dark";
  try {
    storage.setItem(THEME_KEY, next);
  } catch {}
  return next;
}
