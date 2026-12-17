import { test, expect } from "bun:test";
import { cardSubtasks, notePreview, projectChoices, loadPreviewLines, savePreviewLines, subtaskPreview, loadSubtaskLines, saveSubtaskLines, currentTheme, toggleTheme } from "../public/board.js";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

test("the project dropdown offers every project in the list", () => {
  const projects = ["Unassigned", "Alpha", "Beta"];
  expect(projectChoices(projects)).toEqual(projects);
});

test("board cards show no notes until a number of lines is chosen", () => {
  expect(loadPreviewLines(memory())).toBe(0);
  expect(notePreview("First\nSecond", loadPreviewLines(memory()))).toEqual([]);
});

test("a notes preview shows the first non-empty lines up to the chosen number", () => {
  const body = "\nFirst line\n\n## Second line\n\n**Third** line\nFourth";
  expect(notePreview(body, 2)).toEqual(["First line", "Second line"]);
  expect(notePreview(body, 3)).toEqual(["First line", "Second line", "Third line"]);
  expect(notePreview("Only one", 3)).toEqual(["Only one"]);
});

test("a notes preview shows unchecked subtasks within the chosen lines and leaves out checked ones", () => {
  const body = "- [ ] open task\nReal note\n  - [x] done task\n- [ ] second task\n  a note on that task\nLast note";
  expect(notePreview(body, 5)).toEqual(["☐ open task", "Real note", "☐ second task", "Last note"]);
  expect(notePreview(body, 2)).toEqual(["☐ open task", "Real note"]);
});

test("a notes preview does not show the notes written under a subtask as item notes", () => {
  expect(notePreview("Intro\n- [ ] task\n  hidden detail\n\n  more detail\nOutro", 5)).toEqual(["Intro", "☐ task", "Outro"]);
});

test("the chosen number of preview lines is restored on reload", () => {
  const storage = memory();
  savePreviewLines(storage, 3);
  expect(loadPreviewLines(storage)).toBe(3);
  storage.setItem("previewLines", "garbage");
  expect(loadPreviewLines(storage)).toBe(0);
});

const subs = [
  { index: 0, text: "first open", done: false, notes: "" },
  { index: 1, text: "finished", done: true, notes: "" },
  { index: 2, text: "second  open", done: false, notes: "" },
  { index: 3, text: "third open", done: false, notes: "" },
];

test("a card shows no subtasks of its own until a number is chosen", () => {
  expect(subtaskPreview(subs, 0)).toEqual([]);
  expect(loadSubtaskLines(memory())).toBe(0);
});

test("where a number of subtasks is chosen a card shows that many unchecked subtasks and no checked one", () => {
  expect(subtaskPreview(subs, 2)).toEqual(["☐ first open", "☐ second open"]);
  expect(subtaskPreview(subs, 5)).toEqual(["☐ first open", "☐ second open", "☐ third open"]);
  expect(subtaskPreview([], 3)).toEqual([]);
});

test("a Done item's card shows no subtasks even where a number is chosen", () => {
  expect(cardSubtasks({ status: "In progress", subtasks: subs }, 2)).toEqual(["☐ first open", "☐ second open"]);
  expect(cardSubtasks({ status: "Done", subtasks: subs }, 5)).toEqual([]);
});

test("the chosen number of card subtasks is restored on reload", () => {
  const storage = memory();
  saveSubtaskLines(storage, 3);
  expect(loadSubtaskLines(storage)).toBe(3);
  storage.setItem("subtaskLines", "garbage");
  expect(loadSubtaskLines(storage)).toBe(0);
});

test("where card subtasks are shown the notes preview leaves subtasks out so none shows twice", () => {
  const body = "- [ ] open task\nReal note\n- [ ] second task\nLast note";
  expect(notePreview(body, 5, false)).toEqual(["Real note", "Last note"]);
  expect(notePreview(body, 5)).toEqual(["☐ open task", "Real note", "☐ second task", "Last note"]);
});

test("the dashboard uses the system colour scheme until a theme is picked", () => {
  expect(currentTheme(memory(), true)).toBe("dark");
  expect(currentTheme(memory(), false)).toBe("light");
  const bad = memory();
  bad.setItem("theme", "garbage");
  expect(currentTheme(bad, true)).toBe("dark");
});

test("a picked theme wins over the system colour scheme", () => {
  const storage = memory();
  storage.setItem("theme", "light");
  expect(currentTheme(storage, true)).toBe("light");
  storage.setItem("theme", "dark");
  expect(currentTheme(storage, false)).toBe("dark");
});

test("a picked theme is kept on later visits", () => {
  const storage = memory();
  expect(toggleTheme(storage, true)).toBe("light"); // system is dark, so the first press goes to light
  expect(currentTheme(storage, true)).toBe("light"); // a later visit, same system
  expect(toggleTheme(storage, true)).toBe("dark");
  expect(currentTheme(storage, false)).toBe("dark");
});
