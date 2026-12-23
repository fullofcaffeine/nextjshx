package nextjs.codec;

/**
 * A text file with a header line and one record on each line. Tabs separate
 * the cells. `Derive.table()` writes the columns and both row functions from
 * the record type.
 */
class TextTable<T> {
	static final SEPARATOR = ~/[\t\r\n]/;

	final columns:Array<String>;
	final readRow:TextRow->DecodeResult<T>;
	final writeRow:T->Array<String>;

	public function new(columns:Array<String>, readRow:TextRow->DecodeResult<T>, writeRow:T->Array<String>) {
		this.columns = columns;
		this.readRow = readRow;
		this.writeRow = writeRow;
	}

	/** Reads all records, or rejects the whole text at the first wrong line. Lines end with LF or CRLF. */
	public function decode(text:String):DecodeResult<Array<T>> {
		final lines = text.split("\r\n").join("\n").split("\n");
		if (lines[lines.length - 1] == "") {
			lines.pop();
		}
		final header = columns.join("\t");
		if (lines.length == 0 || lines[0] != header) {
			return Decode.reject(DecodeIssueCode.InvalidValue, "line 1", "expected the header " + columns.join(", "));
		}
		final records:Array<T> = [];
		for (index in 1...lines.length) {
			final path = 'line ${index + 1}';
			final cells = lines[index].split("\t");
			if (cells.length != columns.length || lines[index].indexOf("\r") != -1) {
				return Decode.reject(DecodeIssueCode.InvalidValue, path, 'expected exactly ${columns.length} tab-separated cells');
			}
			switch readRow(new TextRow(columns, cells, path)) {
				case Decoded(record):
					records.push(record);
				case Rejected(issues):
					return Rejected(issues);
			}
		}
		return Decoded(records);
	}

	/** Writes all records, or rejects a record that `decode` would not read back. */
	public function encode(records:Array<T>):DecodeResult<String> {
		final lines = [columns.join("\t")];
		for (record in records) {
			final cells = writeRow(record);
			for (index in 0...cells.length) {
				if (SEPARATOR.match(cells[index])) {
					return Decode.reject(DecodeIssueCode.InvalidValue, Decode.fieldPath('line ${lines.length + 1}', columns[index]),
						"expected text without a tab or a line break");
				}
			}
			lines.push(cells.join("\t"));
		}
		final text = lines.join("\n") + "\n";
		return DecodeResultTools.map(decode(text), _ -> text);
	}
}
