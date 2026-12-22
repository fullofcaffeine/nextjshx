// Prints the field names of a metric that Next's included web-vitals library
// reports. Next ships no declaration for the metric, so only this run can show
// that a Next release adds or removes a field.
const entry = { name: "https://example.test/", type: "navigate", responseStart: 1, activationStart: 0 };
globalThis.document = { visibilityState: "visible", prerendering: false, readyState: "complete" };
globalThis.addEventListener = () => {};
globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
performance.getEntriesByType = (type) => (type === "navigation" ? [entry] : []);

require("next/dist/compiled/web-vitals").onTTFB((metric) => {
  console.log(JSON.stringify(Object.keys(metric).sort()));
});
