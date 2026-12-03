package nextjs.route;

import js.lib.Error;

/*
 * Runtime checks for values that generated `href()` companions put into a path.
 *
 * Why: the type of a route param says "a String", but not every String can be
 * routed back to the same page. Next.js matches a dynamic segment only when it
 * holds at least one character, and URL normalization rewrites a `.` or `..`
 * segment to another path. Without these checks, `TodoRoute.href({id: ".."})`
 * would build `/todos/..`, which the browser resolves to `/`.
 *
 * What: generated companions call these functions instead of encoding values
 * directly. Each function rejects an unroutable value with a stable diagnostic
 * code and otherwise returns the encoded path text.
 *
 * How: static hrefs get the same rule at compile time (`NavigationHrefMacro`);
 * dynamic values are only known at run time, so the check runs here.
 */
/**
 * Encodes one value of a single dynamic segment such as `[id]`.
 *
 * Throws `NXHX-ROUTE-HREF-VALUE-0001` for an empty value, `.`, or `..`.
 */
function encodeSegment(param:String, value:String):String {
	if (value == "" || value == "." || value == "..") {
		throw new Error('[NXHX-ROUTE-HREF-VALUE-0001] Route param "$param" cannot be "$value": '
			+ 'Next.js does not route an empty, "." or ".." segment back to this page. '
			+ 'Validate the value before building the href.');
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
			+ 'a required catch-all route does not match an empty list.');
	}
	return parts.map(part -> encodeSegment(param, part)).join("/");
}
