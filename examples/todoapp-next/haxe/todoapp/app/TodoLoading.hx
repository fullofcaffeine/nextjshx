package todoapp.app;

import genes.react.Element;

/**
 * `@:next.loading("todos/[id]")` owns `app/todos/[id]/loading.tsx`. Next shows
 * this fallback while the detail page streams; the Haxe layer only checks the
 * component and generated-file ownership. A module function is enough because
 * this fallback has no runtime class identity.
 *
 * The fallback sits in the page's own folder because the detail page calls
 * `connection()` at its top level. With Cache Components, Next checks a
 * navigation at every depth, including the one where the note's segment stays
 * mounted and only the page renders again (for example, a new query string).
 * A loading file in the parent `todos` folder sits above that segment, so
 * NextJsHx reports it as `NXHX-CACHE-SUSPENSE-0008`.
 */
@:next.loading("todos/[id]")
function render():Element {
	return <main id="todo-loading" className="state-page" aria-busy={true} aria-live="polite">
		<p className="state-code">Consulting the field ledger</p>
		<div className="loading-rule"></div>
	</main>;
}
