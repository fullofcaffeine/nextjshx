package todoapp.input;

import nextjs.codec.DecodeResult;
import nextjs.codec.Decoder;
import nextjs.codec.Derive;
import nextjs.raw.server.WebFormData;
import todoapp.domain.TodoId;
import todoapp.domain.TodoPriority;
import todoapp.mutations.TodoMutationId;

typedef TodoDraft = {
	@:codec.text(120) final title:String;
	@:codec.text(240) final note:String;
	final priority:TodoPriority;
}

typedef CreateTodo = {
	final mutationId:TodoMutationId;
} &
	TodoDraft;

typedef TodoTarget = {
	final mutationId:TodoMutationId;
	final id:TodoId;
}

/** The complete new order. The form repeats its `id` field once for each todo. */
typedef TodoOrder = {
	final mutationId:TodoMutationId;
	@:codec.nonEmpty @:codec.unique final id:Array<TodoId>;
}

/**
 * `Derive` writes each decoder from the declared type and its `@:codec.*`
 * rules. Unknown and wrong fields are rejected before an action, the store, or
 * authorization code can see the value.
 */
final draftJson:Decoder<TodoDraft> = Derive.json();

final draftMutationForm:WebFormData->DecodeResult<CreateTodo> = Derive.serverAction();
final idMutationForm:WebFormData->DecodeResult<TodoTarget> = Derive.serverAction();
final orderMutationForm:WebFormData->DecodeResult<TodoOrder> = Derive.serverAction();
