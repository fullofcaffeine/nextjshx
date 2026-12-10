// An independent oracle for the href segment rule in nextjs.route.RouteHrefSegment.
//
// Why: the rule says which param values a generated href may hold. Its source
// of truth is how a browser and Next.js treat the resulting URL, not this
// repository's code. This module asks the installed, pinned `next` package
// and the platform URL parser, so a Next upgrade that changes the behavior
// fails the route.hrefs lane instead of silently drifting.
//
// What: `nextRouteParams` returns the params that Next passes to one page for
// one href, or `false` when the href reaches another route.
// `verifyNextRoutingFacts` asserts the facts that docs/route-hrefs.md states.

import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { NEXT_VERSION } from "../../scripts/compat/next-version.mjs";

const require = createRequire(import.meta.url);
const { getRouteRegex } = require("next/dist/shared/lib/router/utils/route-regex.js");
const { getRouteMatcher } = require("next/dist/shared/lib/router/utils/route-matcher.js");
const { getSortedRoutes } = require("next/dist/shared/lib/router/utils/sorted-routes.js");
const { normalizeRepeatedSlashes } = require("next/dist/shared/lib/utils.js");
const { RSCPathnameNormalizer } = require("next/dist/server/normalizers/request/rsc.js");

const BASE = "http://route-oracle.invalid";

/** The pathname that a browser requests for a root-relative href (WHATWG URL parsing). */
export function requestedPathname(href) {
  return new URL(href, BASE).pathname;
}

/**
 * The params that Next.js passes to `page` (for example "/todos/[id]") for
 * `href`, or `false` when the request does not reach that page.
 *
 * The browser first normalizes `.` and `..` segments. Next then redirects a
 * pathname with repeated slashes to the collapsed one before it matches.
 */
export function nextRouteParams(page, href) {
  const pathname = normalizeRepeatedSlashes(requestedPathname(href));
  return getRouteMatcher(getRouteRegex(page))(pathname);
}

/** Asserts the documented facts; returns how many it checked. */
export function verifyNextRoutingFacts() {
  const facts = [
    // The oracle is the pinned release, not whatever happens to be installed.
    () => assert.equal(require("next/package.json").version, NEXT_VERSION),
    // A dynamic segment needs at least one character.
    () => assert.equal(nextRouteParams("/todos/[id]", "/todos/"), false),
    () => assert.deepEqual(nextRouteParams("/todos/[id]", "/todos/v1.2..3"), { id: "v1.2..3" }),
    // A required catch-all needs at least one segment.
    () => assert.equal(nextRouteParams("/docs/[...slug]", "/docs"), false),
    () => assert.equal(nextRouteParams("/docs/[...slug]", "/docs/"), false),
    () => assert.deepEqual(nextRouteParams("/docs/[...slug]", "/docs/a/b"), { slug: ["a", "b"] }),
    // An optional catch-all is reached with or without the trailing slash.
    () => assert.deepEqual(nextRouteParams("/archive/[[...slug]]", "/archive/"), {}),
    () => assert.deepEqual(nextRouteParams("/archive/[[...slug]]", "/archive"), {}),
    // URL parsing resolves "." and "..", also when they are percent-encoded.
    () => assert.equal(requestedPathname("/todos/.."), "/"),
    () => assert.equal(requestedPathname("/todos/."), "/todos/"),
    () => assert.equal(requestedPathname("/todos/%2E%2E"), "/"),
    // An empty catch-all part does not survive Next's repeated-slash redirect.
    () => assert.equal(normalizeRepeatedSlashes("/docs/a//b"), "/docs/a/b"),
    // encodeURIComponent cannot encode a lone surrogate.
    () => assert.throws(() => encodeURIComponent("\uD800"), URIError),
    // Unguarded: a static sibling wins over the dynamic segment.
    () => assert.deepEqual(getSortedRoutes(["/todos/[id]", "/todos/new"]), ["/todos/new", "/todos/[id]"]),
    // Unguarded: in minimal mode, Next strips a trailing ".rsc" and serves an RSC payload.
    () => {
      const rsc = new RSCPathnameNormalizer();
      assert.equal(rsc.match("/todos/report.rsc"), true);
      assert.equal(rsc.normalize("/todos/report.rsc", true), "/todos/report");
    },
  ];
  for (const fact of facts) {
    fact();
  }
  return facts.length;
}
