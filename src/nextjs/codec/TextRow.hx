package nextjs.codec;

/** The cells of one `TextTable` line, by column name. */
class TextRow {
	final columns:Array<String>;
	final cells:Array<String>;
	final path:String;

	@:allow(nextjs.codec.TextTable)
	private function new(columns:Array<String>, cells:Array<String>, path:String) {
		this.columns = columns;
		this.cells = cells;
		this.path = path;
	}

	public function required<T>(name:String, decoder:TextDecoder<T>):DecodeResult<T> {
		return decoder(cells[columns.indexOf(name)], Decode.fieldPath(path, name));
	}
}
