package nextjs.raw.webvitals;

import js.html.PerformanceEntry;

@:ts.type("'CLS' | 'FCP' | 'INP' | 'LCP' | 'TTFB'")
enum abstract WebVitalsName(String) to String {
	final CLS = "CLS";
	final FCP = "FCP";
	final INP = "INP";
	final LCP = "LCP";
	final TTFB = "TTFB";
}

@:ts.type("'good' | 'needs-improvement' | 'poor'")
enum abstract WebVitalsRating(String) to String {
	final Good = "good";
	final NeedsImprovement = "needs-improvement";
	final Poor = "poor";
}

/** How the browser started the navigation that the metric measures. */
@:ts.type("'navigate' | 'reload' | 'back-forward' | 'back-forward-cache' | 'prerender' | 'restore' | 'soft-navigation'")
enum abstract WebVitalsNavigationType(String) to String {
	final Navigate = "navigate";
	final Reload = "reload";
	final BackForward = "back-forward";
	final BackForwardCache = "back-forward-cache";
	final Prerender = "prerender";
	final Restore = "restore";
	final SoftNavigation = "soft-navigation";
}

/**
 * One reported metric.
 *
 * Next ships no TypeScript declaration for this object. The fields come from
 * Next's documentation and from the library that Next includes.
 */
typedef WebVitalsMetric = {
	/** Identifies the metric in the current page load. */
	final id:String;

	final name:WebVitalsName;

	/** Milliseconds, but a score without a unit for `CLS`. */
	final value:Float;

	/** The change since the previous report of this metric. */
	final delta:Float;

	final rating:WebVitalsRating;
	final entries:Array<PerformanceEntry>;
	final navigationType:WebVitalsNavigationType;
	final navigationId:Float;

	/** For a soft navigation, the interaction that started it. */
	@:ts.optional
	@:optional final navigationInteractionId:Float;

	/** The page may have a different URL when the metric arrives. */
	@:ts.optional
	@:optional final navigationURL:String;

	@:ts.optional
	@:optional final navigationStartTime:Float;
}
