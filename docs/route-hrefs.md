# Typed route references

NextJsHx generates a discoverable `href()` companion on each Haxe-owned route
declaration. Application code uses the route type it already knows instead of
repeating a filesystem pattern or calling a central string router:

```haxe
final href = TodoPage.href({id: todo.id});
Navigation.redirect(href);
```

The public result is `nextjs.route.RouteHref<Pattern>`. It behaves as a Haxe
`String`, while genes-ts projects it to the exact
`import("next").Route<Pattern>` boundary so Next's own generated route types
remain an independent oracle. Construction is intentionally one-way: a typed
href can flow to a `String`, but an arbitrary `String` cannot flow back into a
`RouteHref`. Only the internal, parser-validated companion expansion can create
one.

```haxe
final checked:RouteHref<TodoPattern> = TodoPage.href({id: todo.id}); // accepted
final forged:RouteHref<TodoPattern> = "/todos/unchecked";            // Haxe error
```

## Haxe-native call shape

The generated companion owns a named, non-generic `@:structInit` params class.
That uses Haxe's editor support and nominal field set while keeping object-style
calls concise:

```haxe
@:structInit
class TodoPageParams {
  public final id:TodoId;

  public inline function new(id:TodoId) {
    this.id = id;
  }
}
```

Missing fields, extra fields, wrong domain types, and the wrong argument count
fail in Haxe before TypeScript is emitted. A safely String-backed abstract is
accepted directly. A differently represented domain abstract must use the
validated `@:next.routeCodec(Type)` contract described in
[route-patterns.md](route-patterns.md); its `encode` method runs before URL
encoding.

The route declaration's build macro injects the actual companion. The low-level
`nextjshx.route.RouteHrefMacro` is an internal generation seam and is not an
application-facing API.

## Expansion and encoding

The companion is inline and macro-backed. Static calls expand to a literal at
the caller:

```ts
return "/about";
```

No `AboutRoute` helper module, path parser, template marker, or page
implementation appears in generated runtime output. Dynamic calls import only
the shared segment check described below. Server and client Haxe
modules call the same companion and receive the same call-site expansion.

Every dynamic scalar is encoded with the platform `encodeURIComponent`
semantics. Required and optional catch-all arrays encode each element first and
then join the encoded segments with `/`; an authored slash inside a segment can
therefore never become a path separator. A codec-backed value is converted to
`String` by its validated codec and then encoded exactly once.

The internal macro uses `genes.TemplateLiteral.value` only after parsing the
closed route grammar and validating params. TypeScript therefore retains a
native template-literal expression and useful route shape:

```ts
const __nextRoute0Encoded0: string = RouteHrefSegment_Fields_.encodeSegment("id", id);
return `/todos/${__nextRoute0Encoded0}`;
```

Ordinary Haxe interpolation is the negative control: it becomes `+`
concatenation, widens to `string`, and fails Next's `Route<T>` check. Classic
Genes output receives equivalent parenthesized concatenation, preserving the
same value and evaluation order without exposing a helper call.

The only opaque-type construction is a private, erased representation coercion
inside `RouteHref`; application code cannot call it. It emits no cast or helper
in either target, and strict TypeScript checks the resulting literal or native
template against Next's independently generated `Route<T>` union.

### Values that cannot be routed

Some strings are valid for the param type but would send the user to a
different page. `encodeURIComponent` keeps `.` and `..` unchanged, and the
browser normalizes `/todos/..` to `/`. Percent-encoding does not help, because
the browser also normalizes `/todos/%2E%2E` to `/`. Next.js matches a dynamic
segment only when it holds at least one character, so `/todos/` does not reach
`todos/[id]`. An empty catch-all element does not survive either: Next
redirects `/docs/a//b` to `/docs/a/b`. A lone UTF-16 surrogate cannot be
URL-encoded at all. Static hrefs already reject such segments at compile time.
For dynamic values, the generated code calls the small runtime module
`nextjs.route.RouteHrefSegment`, which applies this rule:

| Route segment | Rejected value | Diagnostic |
| --- | --- | --- |
| `[id]` | `""`, `"."`, `".."` | `NXHX-ROUTE-HREF-VALUE-0001` |
| `[...slug]` | an empty array | `NXHX-ROUTE-HREF-VALUE-0002` |
| `[...slug]`, `[[...slug]]` | an element that is `""`, `"."` or `".."` | `NXHX-ROUTE-HREF-VALUE-0001` |
| any of them | a value or element with a lone surrogate, such as `"\uD800"` | `NXHX-ROUTE-HREF-VALUE-0003` |

An optional catch-all accepts an empty array and an absent value; both produce
the trailing-slash form described below. Dots inside a segment, such as
`v1.2..3` or `...`, are ordinary characters. The rule applies to the text that
a route codec returns, so a codec that encodes a blank title to `""` fails
too. `hrefWithQuery` applies the rule to its pathname params, and a Route
Handler `href` applies it as well.

#### When the check runs

A literal is known when Haxe compiles. A call that gets a literal that the rule
rejects throws each time it runs, so the check makes the literal a compile
error, with the same code:

```haxe
TodoPage.href({id: ".."});
// [NXHX-ROUTE-HREF-VALUE-0001] Route param "id" cannot be "..": Next.js does
// not route an empty, "." or ".." segment back to this page. Change the value
// to one that is not empty, "." or "..".
DocsPage.href({slug: []});
// [NXHX-ROUTE-HREF-VALUE-0002] Route param "slug" needs at least one segment ...
```

The check, `nextjshx.route.RouteHrefLiteralCheck`, runs after Haxe types the
program. It follows a value back to its literal only through code that cannot
change the value: a string local that is never assigned again, a params value
or array literal that no other code reads, a `final` field that a
`@:structInit` constructor stores unchanged, and a `static final` field or
module-level `final` whose initializer is a string literal. For such a field,
the error points at the read, not at the declaration. Any other value, such as
a function argument, a value read from storage, a `static var`, or a local that
is assigned again, keeps the runtime check.

The check reads no condition. A literal that reaches `href()` fails even when a
guard on the same value means that the call never runs:

```haxe
inline function todoLink(id:String):Null<RouteHref<TodoPattern>> {
  return id != "" ? TodoPage.href({id: id}) : null;
}

todoLink(""); // NXHX-ROUTE-HREF-VALUE-0001 at the ""
```

Haxe copies an inline function into each call, so the `""` reaches `href()`.
The page Suspense check of [Cache Components](cache-components.md) has the
same rule: it reports a request call in an `if (false)` branch. For a value
that needs a guard, call `hrefOrNull()`, described below. It applies the same
rule and returns `null` instead of throwing, so it needs no guard.

At run time, `href()` throws a JavaScript `Error` with the code and a fix
sentence. One bad stored id would then fail the whole render. For a value that
the program does not control, use the `hrefOrNull()` companion that each
dynamic page and Route Handler also gets. It applies the same rule, but returns
`null` instead of throwing:

```haxe
switch TodoPage.hrefOrNull({id: storedId}) {
  case null:
    <span>{label}</span>; // the stored id cannot be routed
  case href:
    <NextLink href={href}>{label}</NextLink>;
}
```

Its type is `Null<RouteHref<Pattern>>`, so the possible `null` is part of the
signature, and strict TypeScript sees `Route<Pattern> | null`. A static route
has no `hrefOrNull()`, because its `href()` cannot fail. The companion is
`extern inline`: Haxe expands it at each call and emits no method, so a page
that never calls it keeps its emitted module unchanged. TypeScript code that
calls a Haxe page therefore sees only `href()`. `hrefWithQuery()` has no
non-throwing form yet; its query part cannot fail, so call `hrefOrNull()` with
the same params first when they are untrusted.

#### Evidence

The route.hrefs lane asks the installed, pinned Next.js release instead of
restating its rules. `tests/route-hrefs/next-routing-oracle.mjs` loads Next's
own `getRouteRegex` and `getRouteMatcher` and checks that `/todos/` and `/docs`
reach no page. It checks that the WHATWG URL parser turns `/todos/..` into `/`,
and that Next's repeated-slash redirect removes an empty catch-all element. The
runtime test then runs on both the classic and the TypeScript output. For each
of a list of values, `hrefOrNull()` must return an href exactly when Next routes
the browser-normalized href back to the same page with the same value.

### Values that reach another route

The rule above covers values that no page can receive. These values build an
href that Next routes, but possibly to another page or response. The companions
do not reject them:

- **A value equal to a static sibling.** If `todos/new/page` exists,
  `TodoPage.href({id: "new"})` builds `/todos/new`, and Next serves the static
  page: a static segment wins over a dynamic one. Whether a sibling exists
  depends on the whole route graph, and the value is known only at run time.
  Keep such words out of the id type, for example with a domain abstract whose
  codec rejects them.
- **A value that ends in `.rsc`.** In minimal mode, which some hosting
  platforms use, Next removes a trailing `.rsc` from the pathname and answers
  with the React Server Components payload of the shorter path. An id
  `report.rsc` therefore requests the payload of `/todos/report`. The lane
  checks this with Next's own `RSCPathnameNormalizer`. If ids can end in
  `.rsc`, encode them in a codec.
- **A lone surrogate in a query value.** `hrefWithQuery()` passes query values
  to `URLSearchParams`, which replaces a lone surrogate with U+FFFD instead of
  throwing. The pathname rule does not apply to query values.

## Topology-aware references

Generated references describe canonical request URLs, never adapter directory
syntax. These two declarations therefore produce the same URL shape for
different Next ownership roles:

```haxe
@:next.page("photo/[id]")
class PhotoPage { /* canonical hard-navigation owner */ }

@:next.page("@modal/(.)photo/[id]")
class InterceptedPhotoPage { /* soft-navigation modal view */ }

final destination = InterceptedPhotoPage.href({id: "42"});
```

`destination` is a typed `/photo/${string}` route. It contains neither
`@modal` nor `(.)`, so passing it to `NextLink` lets the Next runtime select the
intercepted view from the current route while a reload resolves the canonical
page. Route groups are erased in the same way. The parser retains all of that
filesystem topology in the adapter plan and CLI report; only URL construction
uses the resolved public segments.

## Same-zone and cross-zone intent

A generated `RouteHref` or `RouteHrefWithQuery` converts to `SameZoneHref` and
is accepted by semantic `NextLink`. For a deliberate literal that is not owned
by a Haxe route, make the transition intent explicit:

```haxe
<NextLink href={SameZone.href("/native-page")}>Native page</NextLink>
<a href={CrossZone.href("/documentation")}>Documentation zone</a>
```

Both constructors require one compile-time root-relative literal and reject a
protocol-relative path, traversal segment, whitespace, controls, backslashes,
or either quote. `CrossZoneHref` is deliberately rejected by semantic
`NextLink`; crossing a deployment zone needs a normal anchor and full-page
navigation. This prevents an innocuous-looking client transition from silently
depending on a router instance that does not own the destination.

## Optional catch-all compatibility

For `archive/[[...slug]]`, a present array produces `/archive/<segments>`. An
absent value produces `/archive/` on the pinned Next lane. Next's
runtime owns the route with or without that trailing slash, but its generated
typed-route definition currently represents only the empty-final-segment form:

```ts
`/archive/${OptionalCatchAllSlug<T>}`
```

Emitting the accepted form keeps every generated href checked by Next rather
than adding a cast or editing `.next` output. Bead `nxhx-ax5` tracks a reduced
Next.js-only investigation and, if still applicable upstream, a generalized
fix that also admits the bare base URL.

## Native-route inventory and parity

`nextjshx routes` combines the fresh Haxe adapter plan with a read-only scan of
native `page.*` and `route.*` files. Every row states its `haxe` or `native`
origin and exact ownership status. For example, a native
`app/(shop)/catalog/[sku]/page.tsx` remains unowned and is reported as public
`/catalog/[sku]`; the route group is not copied into the URL or claimed by a
Haxe manifest.

`nextjshx routes --check` requires all Haxe-owned outputs to match the manifest,
then invokes pinned Next typegen and strict TypeScript. Next therefore verifies
the combined Haxe/native route graph. Each reported pattern receives a private,
temporary concrete `Route<literal>` assignment so an effective Next config
that omits the route fails instead of receiving a false `accepted` label. The
probe is deleted after the strict compiler run. The CLI does not edit generated
Next type files or parse them as a stable public format. It reports canonical,
parallel, and intercepted topology separately, rejects duplicate canonical
owners, rejects duplicate view identities, and requires every intercepted view
to have a canonical page. Malformed or ambiguous topology, custom route
extensions, and other unmodeled native syntax fail closed rather than receiving
a guessed Haxe ref. The complete inventory rules and diagnostic example are in
[cli.md](cli.md#routes).

The fixture's negative control assigns `/not-in-next-route-graph` to its exact
`Route<...>` type. Haxe and ordinary TypeScript both accept the literal as a
string, but strict TypeScript rejects it after Next typegen because no native or
Haxe-owned convention file supplies that route. This is the failure the
temporary CLI probe prevents from being mislabeled as parity.

## Typed query composition

Pathname-only `href()` remains the default. A page with
`@:next.query(QueryType)` also receives `hrefWithQuery(...)`, which applies a
closed named record only after pathname validation succeeds. It returns
`RouteHrefWithQuery<Pattern>` and uses native `URLSearchParams` semantics; no
arbitrary map or prebuilt search string is accepted. Scalar, optional,
repeated, renamed, and domain-codec fields, plus positive and negative examples,
are documented in [route-queries.md](route-queries.md).

Native TypeScript/JavaScript routes remain native and are not implicitly
claimed or regenerated by pathname generation, typed query composition, or
inventory.
