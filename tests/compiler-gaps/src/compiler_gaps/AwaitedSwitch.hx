package compiler_gaps;

import genes.js.Async.await;
import js.lib.Promise;

/** An answer without arguments, so a switch reads only its case number. */
enum Decision {
	Allowed;
	Denied;
}

@:keep
function allowed():Decision {
	return Allowed;
}

@:keep
function denied():Decision {
	return Denied;
}

/**
 * Switches directly on an awaited enum. The case number must come from the
 * resolved value. If it comes from the Promise, no case matches and a denied
 * decision is reported as allowed.
 */
@:keep
@:async
function decide(load:() -> Promise<Decision>):Promise<String> {
	switch await(load()) {
		case Allowed:
			null;
		case Denied:
			return "denied";
	}
	return "allowed";
}
