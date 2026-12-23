package codecs;

import genes.js.Async.await;
import genes.ts.Unknown;
import js.lib.Error;
import js.lib.Promise;
import nextjs.codec.DecodeIssueCode;
import nextjs.codec.DecodeResult;
import nextjs.codec.RequestDecoder;
import nextjs.raw.server.WebFormData;
import nextjs.raw.server.WebRequest;
import nextjs.raw.server.WebSearchParams;

/** Node runtime proof kept independent of the Next package resolver. */
class CodecRuntime {
	static function expectDecoded<T>(result:DecodeResult<T>):T {
		return switch result {
			case Decoded(value): value;
			case Rejected(issues): throw new Error("expected decoded value, received " + issues[0].code);
		};
	}

	static function expectRejected<T>(result:DecodeResult<T>, code:DecodeIssueCode, path:String):Void {
		switch result {
			case Decoded(_):
				throw new Error("expected rejected input");
			case Rejected(issues):
				assertEqual(issues[0].code, code, "decode issue code");
				assertEqual(issues[0].path, path, "decode issue path");
		}
	}

	static function assertEqual<T>(actual:T, expected:T, label:String):Void {
		if (actual != expected) {
			throw new Error(label + " mismatch");
		}
	}

	/** The derived decoders: one valid value, then one case for each way to reject. */
	static function runDerived():Void {
		final draft = expectDecoded(DerivedFixture.draftJson(json('{"priority":"P1","title":"Ship"}'), "$"));
		assertEqual(draft.title, "Ship", "derived JSON text");
		assertEqual(draft.priority.value(), "P1", "derived JSON closed value");
		for (rejected in [
			{body: '[]', code: DecodeIssueCode.ExpectedObject, path: "$"},
			{body: '{"title":"Ship"}', code: DecodeIssueCode.MissingField, path: "$.priority"},
			{body: '{"title":7,"priority":"P1"}', code: DecodeIssueCode.ExpectedString, path: "$.title"},
			{body: '{"title":null,"priority":"P1"}', code: DecodeIssueCode.ExpectedString, path: "$.title"},
			{body: '{"title":"","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":" a","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":"a\\nb","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":"longer","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":"a ","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":" ","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":"a\\tb","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":"a\\rb","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":"a\\u00a0","priority":"P1"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":" ","priority":"P9"}', code: DecodeIssueCode.InvalidValue, path: "$.title"},
			{body: '{"title":"Ship","priority":"P3"}', code: DecodeIssueCode.InvalidValue, path: "$.priority"},
			{body: '{"title":"Ship","priority":"P1","admin":true}', code: DecodeIssueCode.UnexpectedField, path: "$.admin"}
		]) {
			expectRejected(DerivedFixture.draftJson(json(rejected.body), "$"), rejected.code, rejected.path);
		}

		for (title in ["a", "a b", "12345"]) {
			assertEqual(expectDecoded(DerivedFixture.draftJson(json('{"priority":"P1","title":"' + title + '"}'), "$")).title, title, "accepted text");
		}

		// JSON keeps its own number and boolean types. A form has only text.
		final created = expectDecoded(DerivedFixture.createJson(json('{"id":"abc","done":true,"fields":3,"nextjs":true,"codecs":"public","title":"Ship","priority":"P0"}'),
			"$"));
		assertEqual(created.fields, 3, "derived JSON integer");
		expectRejected(DerivedFixture.createJson(json('{"id":"abc","done":"true","fields":3,"nextjs":true,"codecs":"public","title":"Ship","priority":"P0"}'),
			"$"),
			DecodeIssueCode.ExpectedBoolean, "$.done");

		final form = derivedForm();
		final decoded = expectDecoded(DerivedFixture.createForm(form));
		final id:String = decoded.id;
		assertEqual(id, "abc", "derived form domain value");
		assertEqual(decoded.done, true, "derived form boolean");
		assertEqual(decoded.fields, 3, "derived form integer");
		form.append("$ACTION_ID_fixture", "");
		expectDecoded(DerivedFixture.createAction(form));
		expectRejected(DerivedFixture.createForm(form), DecodeIssueCode.UnexpectedField, "form.$ACTION_ID_fixture");
		form.append("admin", "true");
		expectRejected(DerivedFixture.createAction(form), DecodeIssueCode.UnexpectedField, "form.admin");

		final repeated = derivedForm();
		repeated.append("title", "Again");
		expectRejected(DerivedFixture.createAction(repeated), DecodeIssueCode.ExpectedSingleValue, "form.title");
		// The form type adds fields to a shared type that comes first in the file, so its fields come first.
		final wrongTwice = derivedForm();
		wrongTwice.set("id", "ABC");
		wrongTwice.set("title", "longer");
		expectRejected(DerivedFixture.createAction(wrongTwice), DecodeIssueCode.InvalidValue, "form.title");
		final wrongId = derivedForm();
		wrongId.set("id", "ABC");
		expectRejected(DerivedFixture.createAction(wrongId), DecodeIssueCode.InvalidValue, "form.id");
		for (wrong in [
			{name: "title", value: "longer"},
			{name: "priority", value: "P3"},
			{name: "codecs", value: "internal"}
		]) {
			final wrongForm = derivedForm();
			wrongForm.set(wrong.name, wrong.value);
			expectRejected(DerivedFixture.createAction(wrongForm), DecodeIssueCode.InvalidValue, "form." + wrong.name);
		}
		switch DerivedFixture.createAction(wrongId) {
			case Rejected([issue]):
				assertEqual(issue.message, "expected a lowercase id", "derived domain message");
			case _:
				throw new Error("expected one issue");
		}
	}

	/** Lists in JSON and in a form: order, empty lists, both rules, and the index in the path. */
	static function runDerivedLists():Void {
		final order = expectDecoded(DerivedFixture.orderJson(json('{"ids":["b","a"],"priorities":["P1","P1"],"tags":[]}'), "$"));
		assertEqual(order.ids.join(","), "b,a", "derived JSON list");
		assertEqual(order.priorities.length, 2, "a list without the unique rule");
		for (rejected in [
			{body: '{"ids":[],"priorities":[],"tags":[]}', code: DecodeIssueCode.MissingField, path: "$.ids"},
			{body: '{"priorities":[],"tags":[]}', code: DecodeIssueCode.MissingField, path: "$.ids"},
			{body: '{"ids":"a","priorities":[],"tags":[]}', code: DecodeIssueCode.ExpectedArray, path: "$.ids"},
			{body: '{"ids":["a","b","a"],"priorities":[],"tags":[]}', code: DecodeIssueCode.InvalidValue, path: "$.ids[2]"},
			{body: '{"ids":["a","B"],"priorities":[],"tags":[]}', code: DecodeIssueCode.InvalidValue, path: "$.ids[1]"},
			{body: '{"ids":["a"],"priorities":["P9"],"tags":[]}', code: DecodeIssueCode.InvalidValue, path: "$.priorities[0]"},
			{body: '{"ids":["a"],"priorities":[],"tags":["longer"]}', code: DecodeIssueCode.InvalidValue, path: "$.tags[0]"}
		]) {
			expectRejected(DerivedFixture.orderJson(json(rejected.body), "$"), rejected.code, rejected.path);
		}

		final form = new WebFormData();
		expectRejected(DerivedFixture.orderForm(form), DecodeIssueCode.MissingField, "form.ids");
		form.append("ids", "b");
		form.append("ids", "a");
		final decoded = expectDecoded(DerivedFixture.orderForm(form));
		assertEqual(decoded.ids.join(","), "b,a", "derived form list");
		assertEqual(decoded.tags.length, 0, "an absent form list is empty");
		form.append("ids", "b");
		expectRejected(DerivedFixture.orderForm(form), DecodeIssueCode.InvalidValue, "form.ids[2]");
	}

	/** A text table reads back what it writes, and rejects each kind of wrong line with its position. */
	static function runDerivedTable():Void {
		final header = "id\tdone\tcount\taudience\ttitle";
		final table = DerivedFixture.recordTable;
		final text = '$header\na\ttrue\t-2\tpublic\tone\nb\tfalse\t3\tpublic\ttwo\n';
		final records = expectDecoded(table.decode(text));
		assertEqual(records.length, 2, "text table records");
		assertEqual(records[0].count, -2, "text table Int cell");
		assertEqual(records[0].done, true, "text table Bool cell");
		assertEqual(expectDecoded(table.encode(records)), text, "text table round trip");
		assertEqual(expectDecoded(table.encode([])), header + "\n", "empty text table");
		assertEqual(expectDecoded(table.decode(text.split("\n").join("\r\n"))).length, 2, "CRLF text table");
		assertEqual(expectDecoded(table.decode(header)).length, 0, "header without a line end");
		for (rejected in [
			{text: "", code: DecodeIssueCode.InvalidValue, path: "line 1"},
			{text: "id\tdone\n", code: DecodeIssueCode.InvalidValue, path: "line 1"},
			{text: '$header\n\n', code: DecodeIssueCode.InvalidValue, path: "line 2"},
			{text: '$header\na\ttrue\t1\tpublic\n', code: DecodeIssueCode.InvalidValue, path: "line 2"},
			{text: '$header\na\ttrue\t1\tpublic\tone\tx\n', code: DecodeIssueCode.InvalidValue, path: "line 2"},
			{text: '$header\na\ttrue\t1\tpublic\to\rn\n', code: DecodeIssueCode.InvalidValue, path: "line 2"},
			{text: '$header\na\ttrue\t1\tpublic\tone\nb\tyes\t1\tpublic\tone\n', code: DecodeIssueCode.ExpectedBoolean, path: "line 3.done"},
			{text: '$header\na\ttrue\t1\tP7\tone\n', code: DecodeIssueCode.InvalidValue, path: "line 2.audience"}
		]) {
			expectRejected(table.decode(rejected.text), rejected.code, rejected.path);
		}

		// The type of `title` is String, so the writer must check the text. The last title would add a complete second record.
		for (title in ["", "longer", " one", "a\tb", "x\nb\ttrue\t1\tpublic\ty"]) {
			expectRejected(table.encode([
				records[0],
				{
					id: records[1].id,
					done: false,
					count: 3,
					audience: records[1].audience,
					title: title
				}
			]), DecodeIssueCode.InvalidValue, "line 3.title");
		}
	}

	static function derivedForm():WebFormData {
		final form = new WebFormData();
		form.append("id", "abc");
		form.append("done", "true");
		form.append("fields", "3");
		form.append("nextjs", "true");
		form.append("codecs", "public");
		form.append("title", "Ship");
		form.append("priority", "P1");
		return form;
	}

	static function json(text:String):Unknown {
		return Unknown.fromBoundary(haxe.Json.parse(text));
	}

	@:async
	static function run():Promise<Void> {
		runDerived();
		runDerivedLists();
		runDerivedTable();
		final validRequest = new WebRequest("https://example.test/api/todos", {
			method: "POST",
			headers: {"content-type": "application/json"},
			body: '{"title":"Ship typed codecs","completed":false}'
		});
		final todo = expectDecoded(await(RequestDecoder.json(validRequest, CodecFixture.decodeTodo)));
		assertEqual(todo.title, "Ship typed codecs", "decoded JSON title");

		final malformed = new WebRequest("https://example.test/api/todos", {
			method: "POST",
			headers: {"content-type": "application/json"},
			body: "{not-json"
		});
		expectRejected(await(RequestDecoder.json(malformed, CodecFixture.decodeTodo)), DecodeIssueCode.InvalidJson, "$");

		final wrongType = new WebRequest("https://example.test/api/todos", {
			method: "POST",
			headers: {"content-type": "application/json"},
			body: '{"title":7,"completed":false}'
		});
		expectRejected(await(RequestDecoder.json(wrongType, CodecFixture.decodeTodo)), DecodeIssueCode.ExpectedString, "$.title");

		final extraField = new WebRequest("https://example.test/api/todos", {
			method: "POST",
			headers: {"content-type": "application/json"},
			body: '{"title":"Ship","completed":false,"admin":true}'
		});
		expectRejected(await(RequestDecoder.json(extraField, CodecFixture.decodeTodo)), DecodeIssueCode.UnexpectedField, "$.admin");

		final missingField = new WebRequest("https://example.test/api/todos", {
			method: "POST",
			headers: {"content-type": "application/json"},
			body: '{"title":"Ship"}'
		});
		expectRejected(await(RequestDecoder.json(missingField, CodecFixture.decodeTodo)), DecodeIssueCode.MissingField, "$.completed");

		final form = new WebFormData();
		form.append("title", "Ship form decoding");
		form.append("completed", "true");
		final formRequest = new WebRequest("https://example.test/api/todos", {method: "POST", body: form});
		final formTodo = expectDecoded(await(RequestDecoder.form(formRequest, CodecFixture.decodeForm)));
		assertEqual(formTodo.completed, true, "decoded form boolean");

		final malformedFormRequest = new WebRequest("https://example.test/api/todos", {
			method: "POST",
			headers: {"content-type": "application/json"},
			body: "{}"
		});
		expectRejected(await(RequestDecoder.form(malformedFormRequest, CodecFixture.decodeForm)), DecodeIssueCode.InvalidFormData, "form");

		final duplicateForm = new WebFormData();
		duplicateForm.append("title", "First");
		duplicateForm.append("title", "Second");
		duplicateForm.append("completed", "false");
		expectRejected(CodecFixture.decodeForm(duplicateForm), DecodeIssueCode.ExpectedSingleValue, "form.title");

		final fileForm = new WebFormData();
		fileForm.appendEntry("title", new js.html.Blob(["not text"], {type: "text/plain"}), "title.txt");
		fileForm.append("completed", "false");
		expectRejected(CodecFixture.decodeForm(fileForm), DecodeIssueCode.ExpectedText, "form.title");

		final query = expectDecoded(CodecFixture.decodeQuery(new WebSearchParams("page=2&tag=haxe&tag=next")));
		assertEqual(query.tags.join(","), "haxe,next", "decoded repeated query values");
		expectRejected(CodecFixture.decodeQuery(new WebSearchParams("page=2&scope=admin")), DecodeIssueCode.UnexpectedField, "query.scope");
		expectRejected(CodecFixture.decodeQuery(new WebSearchParams("page=2147483648")), DecodeIssueCode.ExpectedInteger, "query.page");
		assertEqual(expectDecoded(CodecFixture.decodeQuery(new WebSearchParams("page=2147483647"))).page, 2147483647, "maximum signed query integer");
		assertEqual(expectDecoded(CodecFixture.decodeQuery(new WebSearchParams("page=-2147483648"))).page, -2147483648, "minimum signed query integer");
	}

	static function main():Void {
		run().then(_ -> TestConsole.log("codecs-runtime: OK: JSON, form, and query boundaries"));
	}
}
