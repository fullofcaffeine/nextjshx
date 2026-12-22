import { useReportWebVitals } from "next/web-vitals";

// Control: without next-web-vitals.d.ts, strict TypeScript refuses Next's own
// declaration. When this file passes, Next ships the types: remove the
// workaround and compare the Haxe WebVitalsMetric with Next's Metric.
useReportWebVitals(() => {});
