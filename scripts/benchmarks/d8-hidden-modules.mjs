// The test library of the D8 hidden tests (docs/dx-benchmark.md#task-sets).
//
// Why: a sealed task set lives outside the repository, so Node cannot resolve
// `@playwright/test` from its files: no node_modules folder is above them.
// The runner preloads this module in the Node of the hidden tests
// (`node --import`), and Playwright's workers inherit that option.
//
// What: `@playwright/test` and `playwright`, with their subpaths, resolve as
// from the repository root. That is the copy that runs the tests: Playwright
// refuses a second copy of itself, and the grading must not use a copy that a
// task set brings. Every other specifier resolves as before. No sandbox
// profile changes: the hidden-test profile already reads the repository.

import { register } from "node:module";
import { isMainThread } from "node:worker_threads";

const FROM_ROOT = new URL("../../package.json", import.meta.url).href;
export const PROVIDED_PACKAGES = Object.freeze(["@playwright/test", "playwright"]);

const provided = (specifier) => PROVIDED_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));

/** The resolve hook: a provided package resolves from the repository root. */
export async function resolve(specifier, context, nextResolve) {
  return nextResolve(specifier, provided(specifier) ? { ...context, parentURL: FROM_ROOT } : context);
}

// Preloaded with --import, this module registers itself as the resolve hook.
// Node then loads it again in its hooks thread, where it only gives the hook.
if (isMainThread) register(import.meta.url);
