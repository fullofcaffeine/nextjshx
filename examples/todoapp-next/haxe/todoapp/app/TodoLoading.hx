package todoapp.app;

import genes.react.Element;

/**
 * `@:next.loading("todos/[id]")` owns `app/todos/[id]/loading.tsx`. Next shows
 * this fallback while the detail page streams; the Haxe layer only checks the
 * component and generated-file ownership. A module function is enough because
 * this fallback has no runtime class identity.
 *
 * The fallback sits in the page's own segment because the detail page calls
 * `connection()` at its top level. A loading file in the parent `todos`
 * segment covers a direct page load, but not a client navigation from one
 * note to another. Cache Components needs both, so NextJsHx reports a
 * parent-only fallback as `NXHX-CACHE-SUSPENSE-0008`.
 */
@:next.loading("todos/[id]")
function render():Element {
	return <main id="todo-loading" className="state-page" aria-busy={true} aria-live="polite">
		<p className="state-code">Consulting the field ledger</p>
		<div className="loading-rule"></div>
	</main>;
}
