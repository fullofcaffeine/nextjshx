// A node:test reporter for the D8 hidden scenarios (docs/dx-benchmark.md#d8-runner).
// It prints one JSON line for each finished test: its outcome and its name.
// The runner counts the passed scenarios by class from these lines; a name
// that contains "[boundary]" is a boundary scenario. Suites are not counted,
// and a skipped or todo test does not pass.
//
//   node --test --test-reporter=./d8-scenario-reporter.mjs --test-reporter-destination=stdout <files>

export default async function* d8ScenarioReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { name, nesting, details = {}, skip, todo } = event.data;
    if (details.type === "suite") continue;
    const outcome = event.type === "test:pass" && skip === undefined && todo === undefined ? "pass" : "fail";
    yield `${JSON.stringify({ outcome, name, nesting })}\n`;
  }
}
