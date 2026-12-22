package next_server;

import genes.react.Element;
import nextjs.raw.WebVitals;
import nextjs.raw.webvitals.WebVitalsMetric;

/** Strict fixture for `next/web-vitals`. */
@:keep
class WebVitalsConsumer {
	static function main():Void {
		consume(Reporter);
	}

	@:genes.reactComponent
	public static function Reporter(props:{}):Element {
		WebVitals.useReportWebVitals(report);
		return <span hidden={true} />;
	}

	public static function report(metric:WebVitalsMetric):Void {
		consume(switch metric.name {
			case CLS: metric.value;
			case FCP | INP | LCP | TTFB: metric.value / 1000;
		});
		if (metric.rating == WebVitalsRating.Poor && metric.navigationType != WebVitalsNavigationType.Prerender) {
			consume(metric.delta);
			consume(metric.entries.length);
			final url = metric.navigationURL;
			if (url != null) {
				consume(url.length);
			}
		}
	}

	static function consume<T>(_:T):Void {}
}
