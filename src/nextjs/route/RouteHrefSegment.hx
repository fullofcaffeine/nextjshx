package nextjs.route;

import js.lib.Error;

/*
 * Runtime checks for values that generated `href()` companions put into a path.
 *
 * Why: the type of a route param says "a String", but not every String can be
 * routed back to the same page. Next.js matches a dynamic segment only when it
 * holds at least one character, and URL normalization rewrites a `.` or `..`
 * segment to another path. Without these checks, `TodoRoute.href({id: ".."})`
 * would build `/todos/..`, which the browser resolves to `/`. A lone UTF-16
 * surrogate cannot be URL-encoded at all: `encodeURIComponent` throws an
 * uncoded `URIError` for it.
 *
 * What: generated `href()` companions call `encodeSegment` and
 * `encodeCatchAll`. Each rejects an unroutable value with a stable diagnostic
 * code and otherwise returns the encoded path text. Generated `hrefOrNull()`
 * companions call `encodeSegmentOrNull` and `encodeCatchAllOrNull`, which
 * apply the same rule but return `null` instead of throwing.
 *
 * How: static hrefs get the same rule at compile time (`NavigationHrefMacro`),
 * and so does a dynamic value that is a literal in the source
 * (`nextjshx.route.RouteHrefLiteralCheck`). Other dynamic values are only
 * known at run time, so the check runs here.
 */
/**
 * Encodes one value of a single dynamic segment such as `[id]`.
 *
 * Throws `NXHX-ROUTE-HREF-VALUE-0001` for an empty value, `.`, or `..`, and
 * `NXHX-ROUTE-HREF-VALUE-0003` for a value with a lone surrogate.
 */
function encodeSegment(param:String, value:String):String {
	if (isEmptyOrDots(value)) {
		throw new Error('[NXHX-ROUTE-HREF-VALUE-0001] Route param "$param" cannot be "$value": '
			+ 'Next.js does not route an empty, "." or ".." segment back to this page. '
			+ 'Validate the value before building the href, or use hrefOrNull() for an untrusted value.');
	}
	if (!isWellFormed(value)) {
		throw new Error('[NXHX-ROUTE-HREF-VALUE-0003] Route param "$param" holds a lone UTF-16 surrogate, '
			+ 'which encodeURIComponent cannot encode. '
			+ 'Validate the value before building the href, or use hrefOrNull() for an untrusted value.');
	}
	return StringTools.urlEncode(value);
}

/**
 * Encodes the parts of a catch-all segment such as `[...slug]` or `[[...slug]]`.
 *
 * Every part follows `encodeSegment`. A required catch-all also needs at least
 * one part and otherwise throws `NXHX-ROUTE-HREF-VALUE-0002`; an optional
 * catch-all accepts an empty list, which Next spells as a trailing slash.
 */
function encodeCatchAll(param:String, parts:Array<String>, required:Bool):String {
	if (required && parts.length == 0) {
		throw new Error('[NXHX-ROUTE-HREF-VALUE-0002] Route param "$param" needs at least one segment: '
			+ 'a required catch-all route does not match an empty list. '
			+ 'Validate the value before building the href, or use hrefOrNull() for an untrusted value.');
	}
	return parts.map(part -> encodeSegment(param, part)).join("/");
}

/** Encodes one value like `encodeSegment`, or returns `null` where `encodeSegment` throws. */
function encodeSegmentOrNull(value:String):Null<String> {
	return isEmptyOrDots(value) || !isWellFormed(value) ? null : StringTools.urlEncode(value);
}

/** Encodes the parts like `encodeCatchAll`, or returns `null` where `encodeCatchAll` throws. */
function encodeCatchAllOrNull(parts:Array<String>, required:Bool):Null<String> {
	if (required && parts.length == 0) {
		return null;
	}
	final encoded:Array<String> = [];
	for (part in parts) {
		final segment = encodeSegmentOrNull(part);
		if (segment == null) {
			return null;
		}
		encoded.push(segment);
	}
	return encoded.join("/");
}

/** Whether Next.js cannot route the value back as one segment (see the module comment). */
private inline function isEmptyOrDots(value:String):Bool {
	return value == "" || value == "." || value == "..";
}

/**
 * Whether every UTF-16 surrogate in the value is part of a pair.
 *
 * `encodeURIComponent` throws a `URIError` for a lone surrogate. The loop does
 * the same test without the exception, and works where the newer
 * `String.prototype.isWellFormed` is missing.
 */
private function isWellFormed(value:String):Bool {
	var index = 0;
	while (index < value.length) {
		final code = StringTools.fastCodeAt(value, index);
		if (code >= 0xD800 && code <= 0xDBFF) {
			if (index + 1 >= value.length) {
				return false;
			}
			final next = StringTools.fastCodeAt(value, index + 1);
			if (next < 0xDC00 || next > 0xDFFF) {
				return false;
			}
			index += 2;
		} else if (code >= 0xDC00 && code <= 0xDFFF) {
			return false;
		} else {
			index++;
		}
	}
	return true;
}
