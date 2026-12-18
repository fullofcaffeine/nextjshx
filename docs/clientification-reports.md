# Component-boundary reports

`nextjshx boundaries` explains where Haxe component capabilities begin and,
after a compatible production build, which final browser chunks Next associated
with each generated Client Component adapter.

```sh
nextjshx build
nextjshx boundaries
nextjshx boundaries --json > boundary-report.json
```

The report joins two independent evidence sources:

- `haxe-known`: exact classified owners, source ranges, generated adapters,
  component property signatures, typed direct dependencies, and generated
  Client Component or Server Function references;
- `next-observed`: exact client-reference manifest entries and static chunk
  bytes from a completed production build made by the configured Next version;
- `unavailable`: evidence that could not be established, with the reason.

Those labels matter. Haxe cannot see native TypeScript imports or arbitrary
third-party transitive edges. Next owns that final graph. Conversely, a Next
client-reference manifest records bundler output, not Haxe source intent. The
command reports both without turning either partial view into a false
whole-program proof.

## Positive: keep the boundary at the interactive leaf

```haxe
@:next.page("catalogue")
class CataloguePage {
	public static function render(props:PageProps<NoParams, SearchParams>):Element {
		final Toggle = CatalogueToggle.client();
		return <main>
			{LargeCatalogue.render()}
			<Toggle label="Compare" />
		</main>;
	}
}
```

`LargeCatalogue` remains a Server Component on this route. Only
`CatalogueToggle` and its client dependencies hydrate.

## Negative control: clientify the whole view

```haxe
import genes.react.React.useState;

@:next.clientComponent
class CatalogueDashboard {
	public static function render(props:CatalogueDashboardProps):Element {
		final count = useState(0);
		return <main>
			{LargeCatalogue.render()}
			<button onClick={() -> count.update(value -> value + 1)}>
				{props.label + ": " + count.value}
			</button>
		</main>;
	}
}
```

This is valid, but the boundary sends the otherwise static catalogue module to
the browser. The focused fixture renders the same catalogue and counter through
both designs. With the pinned toolchain, it observes 17,097 client bytes for
the leaf and 20,542 for the high boundary. Exact names and byte counts may
change when Next or the source changes; the invariant is that the negative
control is larger and its `haxe-known` dependencies include the substantial
shared view. `npm run test:clientification-boundaries` fails when it observes
byte counts other than these two, so a change that moves them must update this
paragraph too.

The remediation is concrete: move the Client Component boundary to the
smallest interactive leaf. When an interactive shell needs server-rendered
content, pass it through a serializable `ReactNode` slot instead of importing
its implementation into the client subtree.

## Optional warning budgets

Budgets are warnings, not type or security proofs:

```json
{
  "boundaries": {
    "maxDirectDependencies": 8,
    "maxObservedClientBytes": 65536
  }
}
```

`maxDirectDependencies` counts project-local, Haxe-visible direct dependencies.
`maxObservedClientBytes` applies to the largest single page load of that
generated adapter. Next writes one client-reference manifest for each page,
and it lists the static chunks that the browser loads for the adapter on that
page. The report adds up the distinct chunks of each page on its own and keeps
the largest total. `chunks` lists the chunks of that page load, and
`manifests` names each page manifest that lists exactly those chunks. Shared
runtime chunks are included because this is an observed loading closure, not
an attribution estimate.

The chunks of different pages are not added together. Two pages can put the
same component code in different chunk files: one page can load the
component's own chunk, and another page a larger chunk that also holds that
code. A sum over all pages would count that code twice, and no page load
would be that large.

With `experimental.turbopackChunking.generateComponentChunks`, Next lists a
merged chunk as `[url, paths, sizes]`. The file at `url` holds the code of all
its component chunks and is what a first load of that page fetches, so the
report counts that one file and not the components. With the pinned Next
release, a build with component chunks and a build without them load the same
files on each page, so they give the same number. A test checks this with
real manifests of both builds.

No byte warning is produced when the build is absent, incomplete,
version-incompatible, or does not expose the adapter. When any page manifest
lists the adapter but one of its chunks is in an unknown form, or is not a
regular file inside `.next`, the adapter gets no byte count and its reason
starts with `NXHX-BOUNDARY-CHUNKS-0007`. That page could be the largest, and a
partial count would be smaller than what the browser loads.

## Determinism and CI safety

Machine output uses sorted arrays and project-relative paths; `projectRoot` is
the portable `"."`. The reader requires `.next/BUILD_ID`, verifies the recorded
Next version, rejects evidence when Haxe, generated, App Router, or
toolchain inputs are newer than that build, reads regular files only, and reads
client-reference manifests as data, never by running them. It also rejects
evidence when one of these inputs, or an entry in an input folder, is a symbolic
link, because the age of a link says nothing about the files behind it. The
reason names the link by its path from the project. It shows no path outside the
workspace, because such a path can hold private folder names.

With the pinned Next release, Turbopack writes each manifest as a small
JavaScript file that declares tables of shared strings and chunk lists and
builds the object with two small helper functions. The reader accepts only
this template, line by line, and evaluates the table references and helper
calls itself. A manifest in any other shape, for example the single JSON
assignment of earlier Next releases, a webpack manifest, or a template from a
later Next release, makes all byte evidence `unavailable` with
`NXHX-BOUNDARY-MANIFEST-0006`, which names the file and the first place where
it left the template. The same code covers a manifest file that is larger
than 32 MiB, nests deeper than 32 levels, or decodes past one of two bounds:
2,000,000 values, or 32 Mi string characters. Both bounds count each shared
list again at every place that uses it, as a JSON copy would, and the
character bound also counts each string of the shared string table, with its
prefix joined. So reading one manifest file builds at most those values and
characters, and the checks of its chunk paths read at most those characters.
Each file has its own bounds; the reader holds the chunk paths that it keeps
from all files until the report is done.

These bounds leave wide room for real apps. With the pinned Next release, the
largest manifest of the showcase and Field Ledger builds uses under 0.03% of
each bound. The cost grows with the Client Component references on one page
and the chunks that each one lists. Next stops adding client chunks to a group
at about 40 by default (`maxChunkCountPerGroup`). At that cap, generated pages
cost about 106 values and 3,700 characters per reference: a page with 4,000
references uses 21% of the value bound and 44% of the character bound. Only a
page with about 9,000 references, or a raised chunk cap, reaches a bound, and
then the evidence is unavailable with `NXHX-BOUNDARY-MANIFEST-0006`.

`all-client-adapters-observed` means every generated Client Component adapter
in this Haxe plan had a matching entry; it does not mean the native or
third-party module graph is otherwise complete.

Run the proof with:

```sh
npm run test:clientification-boundaries
```

Keep `npm run test:environment-boundaries` as a separate gate. Known request,
server-only, client-only, shared-pure, and raw implementation violations fail
in Haxe where visible, while its native-only poison-import control must still
fail in `next build`.
