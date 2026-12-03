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

## Keep it honest

Change this app only to keep it equivalent to the Haxe app, and keep it equally idiomatic:
neither padded nor golfed.
