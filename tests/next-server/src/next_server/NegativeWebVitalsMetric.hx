package next_server;

import nextjs.raw.webvitals.WebVitalsMetric;

class NegativeWebVitalsMetric {
	static function main():Void {}

	static function unit(metric:WebVitalsMetric):String {
		return switch metric.name {
			case CLS: "score";
			case FCP | INP | LCP: "ms";
		};
	}
}
