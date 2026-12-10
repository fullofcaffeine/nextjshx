import assert from "node:assert/strict";

import { nextRouteParams } from "./next-routing-oracle.mjs";

// The same assertions run on the classic Genes JavaScript output and on the
// TypeScript output that the lane compiles with tsc.
const TARGETS = [
  ["classic", "./.tmp/classic/route_href_fixture"],
  ["typescript", "./.tmp/typescript-runtime/route_href_fixture"],
];

const unroutableSegment = /\[NXHX-ROUTE-HREF-VALUE-0001\]/;
const emptyCatchAll = /\[NXHX-ROUTE-HREF-VALUE-0002\]/;
const loneSurrogate = /\[NXHX-ROUTE-HREF-VALUE-0003\]/;

// Values for the oracle comparison: dots, emptiness, encoding-sensitive text,
// a percent sign, paired and lone surrogates.
const SEGMENT_VALUES = ["", ".", "..", "...", " ", ". .", "v1.2..3", "a b/c?d#e", "%2E%2E", "new", "\u{1F600}", "\uD800", "a\uDC00"];
const CATCH_ALL_VALUES = [[], ["a"], ["a", ""], ["", "a"], ["a", "", "b"], ["a", "."], ["..", "b"], ["a b", "c/d"], ["\uD800"]];

let assertions = 0;

function equal(actual, expected) {
  assertions += 1;
  assert.equal(actual, expected);
}

function throws(action, pattern) {
  assertions += 1;
  assert.throws(action, pattern);
}

function encodedOrNull(value) {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Whether Next routes `/todos/<encoded value>` back to `todos/[id]` with the same value. */
function segmentRoundTrips(value) {
  const encoded = encodedOrNull(value);
  if (encoded === null) {
    return false;
  }
  const params = nextRouteParams("/todos/[id]", `/todos/${encoded}`);
  return params !== false && params.id === value;
}

/** Whether Next routes the encoded parts back to `page` with the same list. */
function partsRoundTrip(page, base, parts) {
  const encoded = parts.map(encodedOrNull);
  if (encoded.includes(null)) {
    return false;
  }
  const params = nextRouteParams(page, `${base}/${encoded.join("/")}`);
  return params !== false && JSON.stringify(params.slug ?? []) === JSON.stringify(parts);
}

function verifyTarget({ ClientConsumer, RuntimeConsumer, ServerConsumer }) {
  equal(RuntimeConsumer.root(), "/");
  equal(RuntimeConsumer.about(), "/about");
  equal(RuntimeConsumer.todo("a b/c?d#e"), "/todos/a%20b%2Fc%3Fd%23e");
  equal(RuntimeConsumer.order(42), "/orders/42");
  equal(RuntimeConsumer.member("team a", "member/b"), "/teams/team%20a/members/member%2Fb");
  equal(RuntimeConsumer.docs(["a b", "c/d", "?e"]), "/docs/a%20b/c%2Fd/%3Fe");
  equal(RuntimeConsumer.archiveAbsent(), "/archive/");
  equal(RuntimeConsumer.archive(["2026", "Q 3"]), "/archive/2026/Q%203");
  equal(ServerConsumer.todo("shared value"), "/todos/shared%20value");
  equal(ClientConsumer.todo("shared value"), "/todos/shared%20value");
  equal(
    RuntimeConsumer.search("a b+~&=é", 7, true, "all", ["haxe next", "a+b"]),
    "/search/products?exact=true&page=7&q=a+b%2B%7E%26%3D%C3%A9&scope=all&tag=haxe+next&tag=a%2Bb",
  );
  equal(RuntimeConsumer.searchWithoutOptional("haxe query"), "/search/all%20items?exact=false&page=1&q=haxe+query");
  equal(RuntimeConsumer.sparse(), "/about");

  // Next.js matches a dynamic segment only when it is non-empty, and URL
  // normalization turns "." and ".." into another path. Such values must fail
  // at href construction instead of linking to a different page.
  for (const value of ["", ".", ".."]) {
    throws(() => RuntimeConsumer.todo(value), unroutableSegment);
    throws(() => RuntimeConsumer.member("team", value), unroutableSegment);
    throws(() => RuntimeConsumer.docs(["a", value]), unroutableSegment);
    throws(() => RuntimeConsumer.archive([value, "b"]), unroutableSegment);
  }
  throws(() => RuntimeConsumer.docs([]), emptyCatchAll);
  // An optional catch-all may be present and empty: Next spells it /archive/.
  equal(RuntimeConsumer.archive([]), "/archive/");
  // Dots inside a segment are ordinary characters.
  equal(RuntimeConsumer.todo("v1.2..3"), "/todos/v1.2..3");
  // The runtime error names the non-throwing companion as the fix.
  throws(() => RuntimeConsumer.todo(".."), /use hrefOrNull\(\) for an untrusted value/);

  // hrefWithQuery applies the same rule to its pathname params.
  throws(() => RuntimeConsumer.searchSection(""), unroutableSegment);
  throws(() => RuntimeConsumer.searchSection(".."), unroutableSegment);
  equal(RuntimeConsumer.searchSection("a b"), "/search/a%20b?exact=false&page=1&q=haxe");

  // A Route Handler href follows the same rule.
  equal(RuntimeConsumer.todoApi("a b"), "/api/todos/a%20b");
  throws(() => RuntimeConsumer.todoApi(".."), unroutableSegment);
  equal(RuntimeConsumer.todoApiOrNull("a b"), "/api/todos/a%20b");
  equal(RuntimeConsumer.todoApiOrNull(".."), null);

  // The rule applies to a codec's output: this codec trims a blank title to "".
  equal(RuntimeConsumer.note("  Plan B "), "/notes/Plan%20B");
  throws(() => RuntimeConsumer.note("   "), /\[NXHX-ROUTE-HREF-VALUE-0001\] Route param "title" cannot be "":/);
  equal(RuntimeConsumer.noteOrNull("  Plan B "), "/notes/Plan%20B");
  equal(RuntimeConsumer.noteOrNull("   "), null);

  // encodeURIComponent throws an uncoded URIError for a lone surrogate; the
  // companions report a code instead, and hrefOrNull returns null.
  throws(() => RuntimeConsumer.todo("\uD800"), loneSurrogate);
  throws(() => RuntimeConsumer.todo("a\uDC00"), loneSurrogate);
  throws(() => RuntimeConsumer.docs(["a", "\uD800"]), loneSurrogate);
  equal(RuntimeConsumer.todoOrNull("\uD800"), null);
  equal(RuntimeConsumer.docsOrNull(["\uD800"]), null);
  equal(RuntimeConsumer.todo("\u{1F600}"), "/todos/%F0%9F%98%80");

  // A literal "..." compiles and routes. A local that starts as "" but is
  // assigned again is not a compile-time literal, and neither is a static var,
  // so the runtime check judges them.
  equal(RuntimeConsumer.literalDots(), "/todos/...");
  equal(RuntimeConsumer.reassigned("x"), "/todos/x");
  throws(() => RuntimeConsumer.reassigned(""), unroutableSegment);
  equal(RuntimeConsumer.staticVar("x"), "/todos/x");
  throws(() => RuntimeConsumer.staticVar(""), unroutableSegment);

  // hrefOrNull: null where href throws, the same href otherwise.
  equal(RuntimeConsumer.memberOrNull("team a", ""), null);
  equal(RuntimeConsumer.memberOrNull("", "b"), null);
  equal(RuntimeConsumer.memberOrNull("team a", "b"), "/teams/team%20a/members/b");
  equal(RuntimeConsumer.docsOrNull([]), null);
  equal(RuntimeConsumer.docsOrNull(["a b", "c/d"]), "/docs/a%20b/c%2Fd");
  equal(RuntimeConsumer.archiveAbsentOrNull(), "/archive/");
  equal(RuntimeConsumer.archiveOrNull([]), "/archive/");
  equal(RuntimeConsumer.archiveOrNull(["."]), null);
  equal(RuntimeConsumer.archiveOrNull(["2026"]), "/archive/2026");

  // The oracle: a value is accepted exactly when the pinned Next release
  // routes the browser-normalized href back to the same page and value.
  for (const value of SEGMENT_VALUES) {
    const routable = segmentRoundTrips(value);
    equal(RuntimeConsumer.todoOrNull(value) !== null, routable);
    if (routable) {
      equal(RuntimeConsumer.todo(value), RuntimeConsumer.todoOrNull(value));
    } else {
      throws(() => RuntimeConsumer.todo(value), /\[NXHX-ROUTE-HREF-VALUE-000[13]\]/);
    }
  }
  for (const parts of CATCH_ALL_VALUES) {
    const routable = partsRoundTrip("/docs/[...slug]", "/docs", parts);
    equal(RuntimeConsumer.docsOrNull(parts) !== null, routable);
    if (routable) {
      equal(RuntimeConsumer.docs(parts), RuntimeConsumer.docsOrNull(parts));
    } else {
      throws(() => RuntimeConsumer.docs(parts), /\[NXHX-ROUTE-HREF-VALUE-000[123]\]/);
    }
    equal(RuntimeConsumer.archiveOrNull(parts) !== null, partsRoundTrip("/archive/[[...slug]]", "/archive", parts));
  }
}

let perTarget = null;
for (const [name, directory] of TARGETS) {
  const before = assertions;
  const [{ ClientConsumer }, { RuntimeConsumer }, { ServerConsumer }] = await Promise.all([
    import(`${directory}/ClientConsumer.js`),
    import(`${directory}/RuntimeConsumer.js`),
    import(`${directory}/ServerConsumer.js`),
  ]);
  verifyTarget({ ClientConsumer, RuntimeConsumer, ServerConsumer });
  const count = assertions - before;
  assert(perTarget === null || perTarget === count, `${name} ran ${count} assertions, not ${perTarget}`);
  perTarget = count;
}

console.log(
  `route-hrefs-runtime: OK: ${perTarget} path/query, handler, codec, hrefOrNull, unroutable-value, and Next-oracle assertions on each of ${TARGETS.map(([name]) => name).join(" and ")}`,
);
