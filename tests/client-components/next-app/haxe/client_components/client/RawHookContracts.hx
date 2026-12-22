package client_components.client;

import js.lib.Promise;
import nextjs.raw.react.DependencyList;
import nextjs.raw.react.React;
import nextjs.raw.types.UndefinedValue;

/** Positive evidence that the faithful raw tuple API remains precisely typed. */
@:keep
class RawHookContracts {
	@:genes.reactHook
	public static function useRawState(initial:Int):Int {
		final state = React.useState(initial);
		state.second(3);
		state.second(previous -> previous + 1);
		return state.first;
	}

	@:genes.reactHook
	public static function useUndefinedState():UndefinedValue {
		final state = React.useState();
		return state.first;
	}

	/** A list outside a Hook call keeps its closed, read-only type. */
	public static function dependencyList(value:Int):DependencyList<Int> {
		return [value];
	}

	@:genes.reactHook
	public static function useRawMemo(value:Int):Int {
		return React.useMemo(() -> value * 2, [value]);
	}

	@:genes.reactHook
	public static function useRawCallback(value:Int):Int {
		final increment = React.useCallback((amount:Int) -> value + amount, [value]);
		return increment(2);
	}

	@:genes.reactHook
	public static function useRawIdentity():String {
		return React.useId();
	}

	@:genes.reactHook
	public static function useRawRef(initial:Int):Int {
		final reference = React.useRef(initial);
		reference.current += 1;
		return reference.current;
	}

	@:genes.reactHook
	public static function useRawExternalStore():Bool {
		return React.useSyncExternalStore(listener -> {
			listener();
			return () -> {};
		}, () -> true, () -> true);
	}

	@:genes.reactHook
	public static function useRawActionState(initial:Int):Int {
		final action = React.useActionState((state:Int, amount:Int) -> Promise.resolve(state + amount), initial);
		action.second(2);
		return action.first + (action.third ? 1 : 0);
	}

	@:genes.reactHook
	public static function useRawOptimistic(initial:Int):Int {
		final optimistic = React.useOptimistic(initial, (current:Int, amount:Int) -> current + amount);
		optimistic.second(2);
		return optimistic.first;
	}

	@:genes.reactHook
	public static function useRawOptimisticReplacement(initial:Int):Int {
		final optimistic = React.useOptimistic(initial);
		optimistic.second(3);
		optimistic.second(previous -> previous + 1);
		return optimistic.first;
	}
}
