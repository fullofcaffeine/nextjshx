/**
 * Compiler and framework identities owned by this NextJsHx CLI release.
 *
 * Applications never repeat these values in HXML or macro installers. Keeping
 * them in one tooling module ensures the synthesized Haxe plan and the plan
 * verifier agree by construction.
 */
export const NEXTJSHX_VERSION = "0.0.0-development";
export const HAXE_VERSION = "4.3.7";
export const NEXT_VERSION = "16.4.6";
export const REACT_VERSION = "19.2.8";
export const TYPESCRIPT_VERSION = "6.0.2";
export const GENES_TS_IDENTITY =
  "1.50.0+603ed8349775f86438a8b5be99cafa1a36544644";
export const NEXT_UPSTREAM_VERSION = "16.3.0-canary.87";
export const NEXT_UPSTREAM_COMMIT =
  "491f78099c3ea23be14e66c6d848b50204590e90";

/**
 * Next.js contracts that this CLI has reviewed, keyed by capability.
 *
 * Each entry names the exact Next release whose public behavior was reviewed
 * for that capability. Version gates in the adapter renderer and the dev
 * command read this table instead of repeating a version literal, so a Next
 * upgrade changes `NEXT_VERSION` once. Give a capability its own literal only
 * when a review deliberately keeps it on a different release.
 */
export const REVIEWED_NEXT_CAPABILITIES = Object.freeze({
  /** Root `proxy.ts` adapter shape and its exported `proxy` and `config`. */
  proxyConvention: NEXT_VERSION,
  /** First-position `"use cache"` directives on server pages and layouts. */
  cacheComponentsDirective: NEXT_VERSION,
  /** Stable route segment-config exports such as `runtime` and `revalidate`. */
  stableSegmentConfig: NEXT_VERSION,
  /** `"use cache"` directives on exported cached functions. */
  cachedFunctionDirective: NEXT_VERSION,
  /**
   * macOS dev default to webpack, because Turbopack file updates were not
   * reliable there for the reviewed release. An explicit bundler flag wins.
   */
  macosWebpackDevDefault: NEXT_VERSION,
});

export type ReviewedNextCapability = keyof typeof REVIEWED_NEXT_CAPABILITIES;

/** True only for the exact Next release reviewed for `capability`. */
export function reviewedNextSupports(
  capability: ReviewedNextCapability,
  nextVersion: string,
): boolean {
  return nextVersion === REVIEWED_NEXT_CAPABILITIES[capability];
}
