// Next's web-vitals declaration imports this module, but Next ships no
// declaration for it, so strict library checks fail with TS7016.
declare module "next/dist/compiled/web-vitals" {
  export type Metric = {
    id: string;
    name: "CLS" | "FCP" | "INP" | "LCP" | "TTFB";
    value: number;
    delta: number;
    rating: "good" | "needs-improvement" | "poor";
    entries: PerformanceEntry[];
    navigationType:
      | "navigate"
      | "reload"
      | "back-forward"
      | "back-forward-cache"
      | "prerender"
      | "restore"
      | "soft-navigation";
    navigationId: number;
    navigationInteractionId?: number;
    navigationURL?: string;
    navigationStartTime?: number;
  };
}
