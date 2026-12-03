# Common Ground — TypeScript twin

This is Common Ground, the commerce storefront from `examples/showcase-commerce`, written the
way a strong Next.js team would write it in plain TypeScript. It is the baseline for comparing
NextJsHx with ordinary Next.js, so it keeps the same routes, product data and images, page
metadata, visible text, and markup.

Stack: Next.js 16 App Router (static generation, typed routes, React Compiler), strict
TypeScript, next/image, and shadcn/ui components (Radix Dialog for the bag sheet) on Tailwind,
with lucide-react icons. `app/commerce.css` is the Haxe app's stylesheet, copied unchanged
except for its first lines: the Tailwind and theme setup is in `app/globals.css`. The catalogue
module is `server-only`. There is no zod: the app parses no input, and it only looks up the
route slug in the catalogue.

This is a standalone app with its own lockfile, not an npm workspace.

## How the markup was compared

The markup claim comes from one comparison, made when this twin was written. Both production
builds ran with `next start`, and `curl` saved four pages from each: `/`,
`/products/frame-window-farm`, `/products/soil-block-press`, and `/products/not-in-this-season`
(the 404 page). A short Python script, not kept in this repository, parsed each page into a tree
of elements and text, and then diffed the two trees line by line. The whole document was
compared. Before the diff, the script:

- Dropped every `<script>` element with its content. These hold the JavaScript chunk list and
  the React Server Components payload, which differ between the apps (see the deviations). On the
  home page, the twin's `<body>` ends in four of them: 10.8 of its 23.6 KB. So the claim covers
  the rendered elements and text, not the scripts.
- Dropped HTML comments: React's `<!--$-->` and `<!--/$-->` markers, and its empty text
  separator. The twin's `Bag{" "}` is two text nodes, so it renders `Bag<!-- --> <span`. The Haxe
  app writes one text run and renders `Bag <span`.
- Joined neighbouring text, turned each run of whitespace into one space, and dropped text that
  was only whitespace.
- Sorted the attributes of each element. Without this step, four buttons on the home page differ
  in attribute order: the three filter buttons and the bag button. The Haxe app's shared
  `examples/showcase-ui/src/components/ui/button.tsx` writes `aria-label`, `aria-haspopup`, and
  `aria-pressed` before `className`, so they come out before `class`. This twin's shadcn `Button`
  passes them on in `...props`, after `class`.

Result: the `<head>` differs by design (see the deviations). In the `<body>`, the only difference
is the footer note. The saved home and product pages of the twin give the same trees as its final
build, apart from the name of its CSS file.

## Run it

```sh
npm ci
npm run build && npm start   # http://localhost:3000
npm run typecheck            # next typegen && tsc --noEmit
npm run lint
```

## Test it

The twin runs the same commerce browser smoke as the Haxe app, on desktop and mobile. From the
repository root, after `npm ci` there:

```sh
npm --prefix benchmarks/commerce-ts run build
COMMERCE_APP_DIR=benchmarks/commerce-ts npm run test:showcase:commerce
```

With `COMMERCE_APP_DIR` set, the script only starts this build with its own Next and runs the
smoke. Without it, the script checks and builds the Haxe example.

## Deviations from the Haxe app

- Copy that names the implementation says TypeScript, not Haxe/NextJsHx: the site description
  and the footer note.
- The layout imports the CSS, so Next bundles it. The Haxe app links a prebuilt `/styles.css`.
- The favicon is `app/icon.svg`, not an inline data-URI link.
- "Add from the collection" is a `Link`, so it navigates on the client. The Haxe app uses a
  plain anchor, so the browser loads a new document.
- The storefront receives whole product records, so the home page's RSC payload also carries
  descriptions and specs. The Haxe app first maps them to a smaller cart model.
- Only the twin turns on the React Compiler (`reactCompiler: true`, with
  `babel-plugin-react-compiler`). The Haxe app does not use it.
- Only the twin guards the catalogue: `lib/catalog.ts` imports `server-only`. The Haxe app's
  `ProductCatalog` module has no such guard.

## Keep it honest

Change this app only to keep it equivalent to the Haxe app, and keep it equally idiomatic:
neither padded nor golfed.
