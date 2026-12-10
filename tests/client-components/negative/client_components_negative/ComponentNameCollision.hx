package client_components_negative;

import genes.react.Element;

/**
 * NextJsHx emits the render function below as the module-level function
 * `ComponentNameCollisionComponent`, which this typedef already names.
 */
typedef ComponentNameCollisionComponent = {
	final label:String;
}

@:next.clientComponent
class ComponentNameCollision {
	public static function render(props:ComponentNameCollisionComponent):Element {
		return <p>{props.label}</p>;
	}
}
