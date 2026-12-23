package todoapp.input;

import nextjs.codec.Decode;
import nextjs.codec.DecodeIssueCode;
import nextjs.codec.DecodeResult;
import nextjs.codec.Decoder;
import nextjs.codec.Derive;
import nextjs.codec.FormDataDecoder;
import nextjs.raw.server.WebFormData;
import todoapp.domain.TodoId;
import todoapp.domain.TodoPriority;
import todoapp.mutations.TodoMutationId;

using nextjs.codec.DecodeResultTools;

typedef TodoDraft = {
	@:codec.text(120) final title:String;
	@:codec.text(240) final note:String;
	final priority:TodoPriority;
}

typedef CreateTodo = {
	final mutationId:TodoMutationId;
} &
	TodoDraft;

typedef TodoMutationInput<Payload> = {
	final mutationId:TodoMutationId;
	final payload:Payload;
}

/** The draft from a JSON body, and the same draft from a Server Action form. */
final draftJson:Decoder<TodoDraft> = Derive.json();

final draftMutationForm:WebFormData->DecodeResult<CreateTodo> = Derive.serverAction();

function idMutationForm(formData:WebFormData):DecodeResult<TodoMutationInput<TodoId>> {
	return FormDataDecoder.serverAction(formData, ["mutationId", "id"], fields -> {
		return fields.required("mutationId", mutationIdText).flatMap(mutationId -> {
			return fields.required("id", todoIdText).map(id -> {mutationId: mutationId, payload: id});
		});
	});
}

/**
 * Decodes an ordered action payload and rejects empty or duplicate IDs.
 *
 * FormData cardinality and reserved Server Action fields are handled by the
 * shared boundary helper; the result is closed before persistence or
 * authorization code can observe it.
 */
function orderMutationForm(formData:WebFormData):DecodeResult<TodoMutationInput<Array<TodoId>>> {
	return FormDataDecoder.serverAction(formData, ["mutationId", "id"], fields -> {
		return fields.required("mutationId", mutationIdText).flatMap(mutationId -> {
			return fields.many("id", todoIdText).flatMap(ids -> {
				if (ids.length == 0) {
					return Decode.reject(DecodeIssueCode.MissingField, "form.id", "at least one ordered todo id is required");
				}
				final seen:Array<String> = [];
				for (index in 0...ids.length) {
					final id:String = ids[index];
					if (seen.indexOf(id) != -1) {
						return Decode.reject(DecodeIssueCode.InvalidValue, 'form.id[$index]', 'todo id "$id" occurs more than once');
					}
					seen.push(id);
				}
				return Decoded({mutationId: mutationId, payload: ids});
			});
		});
	});
}

function todoIdText(value:String, path:String):DecodeResult<TodoId> {
	final id = TodoId.parse(value);
	return id == null ? Decode.reject(DecodeIssueCode.InvalidValue, path, "expected a lowercase URL-safe todo id") : Decoded(id);
}

function mutationIdText(value:String, path:String):DecodeResult<TodoMutationId> {
	final id = TodoMutationId.parse(value);
	return id == null ? Decode.reject(DecodeIssueCode.InvalidValue, path, "expected a bounded mutation replay id") : Decoded(id);
}
