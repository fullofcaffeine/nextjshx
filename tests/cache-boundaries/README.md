# Cache boundary fixture

This fixture proves the semantic Cache Components surface against the pinned
Next.js runtime. Haxe owns cached-function declarations, a module-cached page,
typed `cacheLife`/`cacheTag` calls, and tag invalidation. Generated adapters keep
Next's native directives and runtime behavior; there is no NextJsHx cache store.

The positive runtime reads the request query outside the ordinary cached scope
and passes one decoded string into `CacheFunction.ref(CachedCounter.read)`. The
negative control calls `next/headers` from that ordinary scope and must fail
with `NXHX-CACHE-REQUEST-0006` before an adapter plan is published.
A second boundary negative calls the cached implementation directly and must
fail with `NXHX-BOUNDARY-IMPORT-0002`, proving that consumers cannot bypass the
generated directive wrapper.

Two segment-config negatives reproduce the pinned Next release's late Cache Components
build failures for explicit `dynamicParams` and `revalidate` exports. The Haxe
surface moves both to `NXHX-SEGMENT-CACHE-COMPONENTS-0002` source diagnostics,
before publication, strict TypeScript, or Turbopack.

Four Suspense negatives await `connection()` in a page render without a
loading file in the page's own folder: one has the loading file in the parent
folder, one has a `<Suspense>` layout in its own folder, one has only a stale
generated loading adapter on disk, and one is a URL segment inside a slot with
the loading file of the folder that holds the slot. Next's production build
accepts these shapes and only `next dev` reports them, so the Haxe surface must
fail first with `NXHX-CACHE-SUSPENSE-0008` at the call. One more build has two
of these pages and must report both, each at its own call, in the order of the
page names. Three accepted shapes
must compile: a page directly in a slot folder covered by the loading file of
the folder that holds the slot, a page with a handwritten loading file, and a
page that sets `instant: false`, whose adapter keeps Next's `instant = false`
export. The same page must fail with `NXHX-SEGMENT-CONFIG-0001` when Cache
Components are off, because `instant` only works with them.

The stale generated adapter is real output of the CLI renderer, made from the
plan of the slot case. So if the renderer's header changes and the Haxe check
does not follow, the stale adapter counts and the stale case fails.

The positive app has `BlockingPage`, which sets `instant: false` and awaits
`connection()` outside every Suspense boundary, with no loading file. Next's
production build rejects such a page unless it exports `instant = false`, so
the build proves end to end that the adapter keeps the export. The production
server must then render the page.

`DeadBranchPage` and `ClosureCallPage` are for `npm run test:compiler-server`,
which builds through a Haxe compilation server. The compiler steps after
typing change their typed render, so a check that read the typed code of a
kept page again would not give the verdict of a fresh build.

Run the complete proof with:

```bash
npm run test:cache-boundaries
```
