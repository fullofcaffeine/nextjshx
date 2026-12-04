// A node:test reporter for the D8 hidden scenarios (docs/dx-benchmark.md#d8-runner).
// It writes one JSON line for each finished test: its outcome and its name.
// The runner matches the names with the scenarios that tasks.json declares.
// Suites are not counted, and a skipped or todo test does not pass. The runner
// sends the lines to a file, so output of the app under test cannot add one.
//
//   node --test --test-reporter=./d8-scenario-reporter.mjs --test-reporter-destination=<file> <files>

export default async function* d8ScenarioReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { name, nesting, details = {}, skip, todo } = event.data;
    if (details.type === "suite") continue;
    const outcome = event.type === "test:pass" && skip === undefined && todo === undefined ? "pass" : "fail";
    yield `${JSON.stringify({ outcome, name, nesting })}\n`;
  }
}
