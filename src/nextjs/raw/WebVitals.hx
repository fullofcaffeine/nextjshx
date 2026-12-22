package nextjs.raw;

import nextjs.raw.webvitals.WebVitalsMetric;

/** Direct public binding for `next/web-vitals`. */
extern class WebVitals {
	/**
	 * Calls `report` with each Web Vitals metric of the page. Use it in a
	 * Client Component.
	 *
	 * Pass a function that stays the same between renders, such as a static
	 * method. Next reports the available metrics again to each new function.
	 */
	@:genes.reactHook
	@:jsRequire("next/web-vitals", "useReportWebVitals")
	static function useReportWebVitals(report:WebVitalsMetric->Void):Void;
}
