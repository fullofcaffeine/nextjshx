// How a hidden test tells the D8 runner that a tool of its own failed.
//
// Why: the runner counts a scenario that did not pass as failed, for the
// agent's app. When the grading browser does not start, no scenario can pass,
// and that is not the app's fault. The runner gives the hidden tests the path
// of a file in D8_HARNESS_FAULT_FILE. A run in which that file exists gets the
// defect `harness-fault`, and the design reviewer decides on a rerun. The
// file is in the hidden tests' scratch folder, which the app cannot write.

import { appendFileSync, existsSync } from "node:fs";
import process from "node:process";

const faultFile = () => process.env.D8_HARNESS_FAULT_FILE ?? "";

/** Writes the reason to the runner's fault file. Gives false when no runner asked for one. */
export function reportHarnessFault(reason) {
  if (faultFile() === "") return false;
  appendFileSync(faultFile(), `${reason}\n`);
  return true;
}

/** Whether a hidden test of this run reported a fault before. */
export function harnessFaultReported() {
  return faultFile() !== "" && existsSync(faultFile());
}
