// Helpers of the open D8 tasks' hidden tests. They use only what both apps of
// the Field Ledger pair give before a task: the ledger page, the detail page,
// the JSON endpoint /api/todos, and the file where an app keeps its notes.
//
// Two sources, for two kinds of check:
// - The JSON list is what a client sees. Both apps keep it in a cache, and a
//   request soon after a change sometimes still got the list from before the
//   change (seen on 2026-12-04, on a busy host). So a test never reads the
//   list once to decide: it waits until the list shows what it expects.
// - The state file is what the app stored. A test reads it to prove that
//   nothing changed, where a wait cannot prove anything.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { expect } from "@playwright/test";

const STATE_HEADER = "id\tcompleted\tpriority\ttitle\tnote";
const stored = ({ id, completed, priority, title, note }) => ({ id, completed, priority, title, note });

/** The URL of an app that the D8 runner started; `name` is its name in tasks.json. */
function appUrl(name) {
  const apps = process.env.D8_APPS;
  if (apps === undefined) throw new Error("D8_APPS is not set; the D8 runner starts the apps and sets it");
  const url = JSON.parse(apps)[name];
  if (typeof url !== "string") throw new Error(`D8_APPS names no app "${name}"`);
  return url;
}

/** The environment that tasks.json gives to one app of a task. */
function appSettings(taskId, name) {
  const set = JSON.parse(readFileSync(new URL("../tasks.json", import.meta.url), "utf8"));
  const app = set.tasks.find((task) => task.id === taskId)?.hidden.apps?.find((entry) => entry.name === name);
  if (app === undefined) throw new Error(`tasks.json has no app "${name}" for the task ${taskId}`);
  return app.env ?? {};
}

/**
 * One app of a task and its notes: `url` is where the runner started it,
 * `env` is its environment in tasks.json, and `file` is its state file.
 * Field Ledger reads `.nextjshx/runs/<NEXTJSHX_TODO_RUN_ID>`, and its twin
 * reads `FIELD_LEDGER_DATA_DIR`. Both write the same table, and both read
 * `data/seed.tsv` until the first change.
 */
export function openLedger(taskId, name = "app") {
  const app = process.env.D8_APP_DIR;
  if (app === undefined) throw new Error("D8_APP_DIR is not set; the D8 runner sets it to the fixture");
  const env = appSettings(taskId, name);
  const folder = process.env.D8_ROLE === "nextjshx" ? path.join(".nextjshx/runs", env.NEXTJSHX_TODO_RUN_ID) : env.FIELD_LEDGER_DATA_DIR;
  return { url: appUrl(name), env, file: path.join(app, folder, "todoapp-state.tsv"), seed: path.join(app, "data/seed.tsv") };
}

/** A title that no other test uses, so each test owns its notes. */
export function unique(label) {
  return `${label} ${randomUUID().slice(0, 8)}`;
}

/** The notes that the app stored, in ledger order, from its state file. */
export function storedNotes(ledger) {
  const lines = readFileSync(existsSync(ledger.file) ? ledger.file : ledger.seed, "utf8").replace(/\n$/, "").split("\n");
  if (lines[0] !== STATE_HEADER) throw new Error(`${ledger.file} does not start with the header of the notes table`);
  return lines.slice(1).map((line) => {
    const [id, completed, priority, title, note] = line.split("\t");
    return { id, completed: completed === "true", priority, title, note };
  });
}

/** One stored note by its id, or undefined. */
export function storedNote(ledger, id) {
  return storedNotes(ledger).find((note) => note.id === id);
}

/** Every note that a client sees, in ledger order, from GET /api/todos. */
export async function listNotes(request, ledger) {
  const response = await request.get(`${ledger.url}/api/todos`);
  expect(response.status(), "GET /api/todos").toBe(200);
  return (await response.json()).todos;
}

/** Waits until GET /api/todos gives exactly the stored notes, and gives them. */
export async function shownNotes(request, ledger) {
  const notes = storedNotes(ledger);
  await expect.poll(async () => (await listNotes(request, ledger)).map(stored), "GET /api/todos gives the stored notes").toEqual(notes);
  return notes;
}

/** Files a note through POST /api/todos, waits until the JSON list shows it, and gives the stored note. */
export async function fileNote(request, ledger, { title, note = "Filed by a hidden test.", priority = "P1" }) {
  const response = await request.post(`${ledger.url}/api/todos`, { data: { title, note, priority } });
  expect(response.status(), `POST /api/todos for "${title}"`).toBe(201);
  const filed = (await response.json()).todo;
  await shownNotes(request, ledger);
  return filed;
}

/**
 * Changes the stored notes of an app as another process would: `change`
 * gets the stored notes and gives the new list, which replaces the state
 * file. Then one more note is filed through the API, which makes the app
 * read the file again. Gives the notes after that.
 *
 * The tests do not use the row buttons of the ledger page for this: a hidden
 * test must not depend on how each app numbers the requests of those buttons.
 */
async function rewriteNotes(request, ledger, change) {
  const notes = change(storedNotes(ledger)).map(stored);
  mkdirSync(path.dirname(ledger.file), { recursive: true });
  const rows = notes.map((note) => [note.id, String(note.completed), note.priority, note.title, note.note].join("\t"));
  writeFileSync(ledger.file, `${[STATE_HEADER, ...rows].join("\n")}\n`);
  const refresh = await fileNote(request, ledger, { title: unique("Refreshes the ledger") });
  const after = storedNotes(ledger);
  expect(after, "the app kept the notes that the test stored").toEqual([...notes, stored(refresh)]);
  return after;
}

/** Marks notes as complete, by their ids. */
export function completeNotes(request, ledger, ids) {
  return rewriteNotes(request, ledger, (notes) => notes.map((note) => (ids.includes(note.id) ? { ...note, completed: true } : note)));
}

/** Removes notes, by their ids. */
export function removeNotes(request, ledger, ids) {
  return rewriteNotes(request, ledger, (notes) => notes.filter((note) => !ids.includes(note.id)));
}

/**
 * Each element with the role `alert` that the app shows. Next.js keeps a
 * route announcer with that role on every page; it is not the app's.
 */
export function alerts(page) {
  return page.locator('[role="alert"]:not(#__next-route-announcer__)');
}
