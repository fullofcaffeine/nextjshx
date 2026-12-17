package client_components_negative;

import genes.react.React.useState;

/** genes.react accepts a module-level Hook; NextJsHx does not emit one yet and says so at the function. */
@:genes.reactHook
function useModuleCount(initial:Int):Int {
	return useState(initial).value;
}

class ModuleLevelHook {}
