import {Register} from "../../genes/Register"

export class RouteHrefSegment_Fields_ {

	/**
	 * Encodes one value of a single dynamic segment such as `[id]`.
	 *
	 * Throws `NXHX-ROUTE-HREF-VALUE-0001` for an empty value, `.`, or `..`, and
	 * `NXHX-ROUTE-HREF-VALUE-0003` for a value with a lone surrogate.
	 */
	static encodeSegment(param: string, value: string): string {
		if (value == "" || value == "." || value == "..") {
			throw new globalThis.Error("[NXHX-ROUTE-HREF-VALUE-0001] Route param \"" + param + "\" cannot be \"" + value + "\": " + "Next.js does not route an empty, \".\" or \"..\" segment back to this page. " + "Validate the value before building the href, or use hrefOrNull() for an untrusted value.");
		};
		if (!RouteHrefSegment_Fields_.isWellFormed(value)) {
			throw new globalThis.Error("[NXHX-ROUTE-HREF-VALUE-0003] Route param \"" + param + "\" holds a lone UTF-16 surrogate, " + "which encodeURIComponent cannot encode. " + "Validate the value before building the href, or use hrefOrNull() for an untrusted value.");
		};
		return encodeURIComponent(value);
	}

	/**
	 * Whether every UTF-16 surrogate in the value is part of a pair.
	 *
	 * `encodeURIComponent` throws a `URIError` for a lone surrogate. The loop does
	 * the same test without the exception, and works where the newer
	 * `String.prototype.isWellFormed` is missing.
	 */
	static isWellFormed(value: string): boolean {
		let index: number = 0;
		while (index < value.length) {
			const code: number = value.charCodeAt(index);
			if (code >= 55296 && code <= 56319) {
				if (index + 1 >= value.length) {
					return false;
				};
				const next: number = value.charCodeAt(index + 1);
				if (next < 56320 || next > 57343) {
					return false;
				};
				index += 2;
			} else if (code >= 56320 && code <= 57343) {
				return false;
			} else {
				++index;
			};
		};
		return true;
	}
	static get __name__(): string {
		return "nextjs.route._RouteHrefSegment.RouteHrefSegment_Fields_"
	}
	get __class__(): Function {
		return RouteHrefSegment_Fields_
	}
}
Register.setHxClass("nextjs.route._RouteHrefSegment.RouteHrefSegment_Fields_", RouteHrefSegment_Fields_);


export const encodeSegment = RouteHrefSegment_Fields_.encodeSegment
