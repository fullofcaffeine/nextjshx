package client_components_negative;

import genes.react.Element;

/**
 * Not a negative case: build-erased-abstract.hxml must generate this module.
 * genes-ts erases the abstract to `string`, so it gives the JavaScript module
 * no binding, and the module-level function `ErasedAbstractNameComponent`
 * that NextJsHx requests for the render function below does not collide
 * with it.
 */
abstract ErasedAbstractNameComponent(String) from String to String {}

typedef ErasedAbstractNameProps = {
	final label:ErasedAbstractNameComponent;
}

@:next.clientComponent
class ErasedAbstractName {
	public static function render(props:ErasedAbstractNameProps):Element {
		final label:String = props.label;
		return <p>{label}</p>;
	}
}
