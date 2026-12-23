package todoapp.persistence;

import js.lib.Error;
import nextjs.codec.Decode;
import nextjs.codec.DecodeResult;
import nextjs.codec.Derive;
import nextjs.codec.ListRules;
import nextjs.codec.TextTable;
import todoapp.domain.Todo;
import todoapp.domain.TodoId;
import todoapp.domain.TodoPriority;
import todoapp.mutations.TodoMutationId;
import todoapp.mutations.TodoMutationState.TodoMutationOperation;

using StringTools;
using Lambda;

/**
 * Lists records from the fixed-schema file repository and tracked seed.
 *
 * Every read opens the file again, so independent Next workers observe the same
 * deterministic bytes instead of relying on process-local mutable state.
 * Repository operations are module functions because there is no store object
 * or class identity; call sites import only the operations they use.
 */
inline final DEFAULT_CONTROL_PATH = ".nextjshx";

inline final RUNS_PATH = ".nextjshx/runs";
inline final SEED_PATH = "data/seed.tsv";
var writeSequence = 0;

typedef TodoReceipt = {
	final operation:TodoMutationOperation;
	final mutation_id:TodoMutationId;
}

/** `Derive` writes the header, the reader, and the writer of each file from its record type. */
final todoTable:TextTable<Todo> = Derive.table();

final receiptTable:TextTable<TodoReceipt> = Derive.table();

function list():Array<Todo> {
	final state = statePath();
	final todos = read(NodeFiles.existsSync(state) ? state : SEED_PATH, todoTable);
	accept(ListRules.unique(todos.map(todo -> todo.id), "ids"));
	return todos;
}

/** Stable cache-key scope; every E2E run receives a separate value. */
function cacheScope():String {
	final runId = NodeProcess.env.NEXTJSHX_TODO_RUN_ID.orNull();
	if (runId == null || runId == "") {
		return "default";
	}
	if (!~/^[a-z0-9]+(?:-[a-z0-9]+)*$/.match(runId)) {
		throw new Error("NEXTJSHX_TODO_RUN_ID must be a lowercase URL-safe slug.");
	}
	return runId;
}

function find(id:TodoId):Null<Todo> {
	return list().find(todo -> todo.id == id);
}

function create(title:String, note:String, priority:TodoPriority):Todo {
	final todos = list();
	final todo:Todo = {
		id: nextId(title, todos),
		completed: false,
		priority: priority,
		title: title,
		note: note
	};
	todos.push(todo);
	persist(todos);
	return todo;
}

function toggle(id:TodoId):Bool {
	final todos = list();
	for (index in 0...todos.length) {
		final todo = todos[index];
		if (todo.id == id) {
			todos[index] = {
				id: todo.id,
				completed: !todo.completed,
				priority: todo.priority,
				title: todo.title,
				note: todo.note
			};
			persist(todos);
			return true;
		}
	}
	return false;
}

function remove(id:TodoId):Bool {
	final todos = list();
	final retained = todos.filter(todo -> todo.id != id);
	if (retained.length == todos.length) {
		return false;
	}
	persist(retained);
	return true;
}

/** Replaces the persisted order only when it is an exact permutation. */
function reorder(ids:Array<TodoId>):Bool {
	final current = list();
	if (ids.length != current.length) {
		return false;
	}
	final ordered:Array<Todo> = [];
	for (id in ids) {
		final match = current.find(todo -> todo.id == id);
		if (match == null || ordered.exists(todo -> todo.id == id)) {
			return false;
		}
		ordered.push(match);
	}
	persist(ordered);
	return true;
}

/** Whether this exact operation receipt was already committed. */
function wasApplied(operation:TodoMutationOperation, mutationId:TodoMutationId):Bool {
	return receipts().exists(receipt -> receipt.operation == operation && receipt.mutation_id == mutationId);
}

/**
 * Persists a successful replay receipt after the corresponding data write.
 *
 * The fixture uses one process and a synchronous store. A production database
 * must commit the domain write and an actor/tenant-scoped idempotency key in
 * one transaction; this sidecar is executable UX evidence, not that database.
 */
function rememberApplied(operation:TodoMutationOperation, mutationId:TodoMutationId):Void {
	if (!wasApplied(operation, mutationId)) {
		write(receiptPath(), receiptTable, receipts().concat([{operation: operation, mutation_id: mutationId}]));
	}
}

function receipts():Array<TodoReceipt> {
	final path = receiptPath();
	final found = NodeFiles.existsSync(path) ? read(path, receiptTable) : [];
	accept(ListRules.unique(found.map(receipt -> '${receipt.operation}\t${receipt.mutation_id}'), "receipts"));
	return found;
}

/**
 * Derives a stable unused ID from the title and current repository.
 *
 * Collisions receive an increasing suffix, so identical input and state
 * produce identical IDs without process-global randomness.
 */
function nextId(title:String, todos:Array<Todo>):TodoId {
	var base = ~/[^a-z0-9]+/g.replace(title.toLowerCase(), "-");
	while (base.startsWith("-")) {
		base = base.substr(1);
	}
	while (base.endsWith("-")) {
		base = base.substr(0, base.length - 1);
	}
	if (base == "") {
		base = "field-note";
	}
	if (base.length > 54) {
		base = base.substr(0, 54);
		while (base.endsWith("-")) {
			base = base.substr(0, base.length - 1);
		}
	}

	var candidate = base;
	var suffix = 2;
	while (todos.exists(todo -> todo.id == candidate)) {
		candidate = base + "-" + suffix;
		suffix++;
	}
	return accept(Decode.orReject(TodoId.parse(candidate), "id", "expected a valid generated id"));
}

function persist(todos:Array<Todo>):Void {
	write(statePath(), todoTable, todos);
}

/** A wrong line rejects the whole file, so the application never sees a part of it. */
function read<T>(path:String, table:TextTable<T>):Array<T> {
	return accept(table.decode(NodeFiles.readFileSync(path, "utf8")));
}

/**
 * Atomic replacement keeps test workers from observing a partial TSV file.
 * This remains a deterministic fixture store, not a concurrent production DB.
 */
function write<T>(path:String, table:TextTable<T>, records:Array<T>):Void {
	final encoded = accept(table.encode(records));
	NodeFiles.mkdirSync(controlPath(), {recursive: true, mode: 0x1C0});
	writeSequence++;
	final temporary = '$path.${NodeProcess.pid}.$writeSequence.tmp';
	NodeFiles.writeFileSync(temporary, encoded, {encoding: "utf8", mode: 0x180});
	NodeFiles.chmodSync(temporary, 0x180);
	NodeFiles.renameSync(temporary, path);
	NodeFiles.chmodSync(path, 0x180);
}

function controlPath():String {
	final scope = cacheScope();
	return scope == "default" ? DEFAULT_CONTROL_PATH : '$RUNS_PATH/$scope';
}

function statePath():String {
	return controlPath() + "/todoapp-state.tsv";
}

function receiptPath():String {
	return controlPath() + "/todoapp-mutations.tsv";
}

function accept<T>(result:DecodeResult<T>):T {
	return switch result {
		case Decoded(value): value;
		case Rejected(issues): throw new Error('Invalid todo persistence at ${issues[0].path}: ${issues[0].message}.');
	};
}
