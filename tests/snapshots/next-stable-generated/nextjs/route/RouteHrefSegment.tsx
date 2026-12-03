import {Register} from "../../genes/Register"

export class RouteHrefSegment_Fields_ {

	/**
	 * Encodes one value of a single dynamic segment such as `[id]`.
	 *
	 * Throws `NXHX-ROUTE-HREF-VALUE-0001` for an empty value, `.`, or `..`.
	 */
	static encodeSegment(param: string, value: string): string {
		if (value == "" || value == "." || value == "..") {
			throw new globalThis.Error("[NXHX-ROUTE-HREF-VALUE-0001] Route param \"" + param + "\" cannot be \"" + value + "\": " + "Next.js does not route an empty, \".\" or \"..\" segment back to this page. " + "Validate the value before building the href.");
		};
		return encodeURIComponent(value);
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
