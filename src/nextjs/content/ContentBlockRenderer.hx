package nextjs.content;

import genes.react.Element;
import genes.ts.Undefinable;
import nextjs.codec.Decode;

/**
 * Default semantic HTML renderer for the complete portable block algebra.
 *
 * React needs a stable `key` on every element of a rendered list. Portable
 * blocks, paragraphs, and data points carry no id, and remote content may
 * repeat the same text, so text is not a safe key. The decoded document is
 * immutable and is never reordered in the browser, so each item's position in
 * the source payload is its stable identity: blocks use their decoder path
 * (`$[0]`, `$[1]`, ...) and nested items use their index inside the block.
 */
class ContentBlockRenderer {
	public static function render(blocks:Array<ContentBlock>):Element {
		final children = [
			for (index in 0...blocks.length)
				renderBlock(blocks[index], Decode.indexPath("$", index))
		];
		return <div className="portable-content">{children}</div>;
	}

	/**
	 * Renders one block. `render` passes `key`, the block's React key in its
	 * list; a block rendered on its own needs none.
	 *
	 * For React, only JavaScript `undefined` means no key: it turns a `null`
	 * key into the string `"null"`. So a missing `key` becomes `undefined`
	 * here, and the element of a block rendered on its own has no key
	 * (nxhx-s8y.1.52).
	 */
	public static function renderBlock(block:ContentBlock, ?key:String):Element {
		final reactKey = Undefinable.fromNullable(key);
		return switch block {
			case Heading(value): renderHeading(value, reactKey);
			case Prose(value):
				final paragraphs = [
					for (index in 0...value.paragraphs.length)
						<p key={index}>{value.paragraphs[index]}</p>
				];
				<section key={reactKey} className="content-prose">{paragraphs}</section>;
			case Callout(value):
				<aside key={reactKey} className="content-callout" data-tone={value.tone}>
					<strong>{value.title}</strong>
					<p>{value.body}</p>
				</aside>;
			case Quote(value):
				<blockquote key={reactKey} className="content-quote">
					<p>{value.text}</p>
					{value.attribution == null ? null : <cite>{value.attribution}</cite>}
				</blockquote>;
			case Code(value):
				<figure key={reactKey} className="content-code">
					{value.caption == null ? null : <figcaption>{value.caption}</figcaption>}
					<pre><code data-language={value.language}>{value.source}</code></pre>
				</figure>;
			case DataSeries(value): renderDataSeries(value, reactKey);
			case Media(value):
				<figure key={reactKey} className="content-media">
					<img src={value.src.value()} alt={value.alt} width={value.width} height={value.height}/>
					{value.caption == null ? null : <figcaption>{value.caption}</figcaption>}
				</figure>;
			case Metric(value):
				<figure key={reactKey} className="content-metric">
					<figcaption>{value.label}</figcaption>
					<strong>{value.value}</strong>
					{value.detail == null ? null : <p>{value.detail}</p>}
				</figure>;
		};
	}

	static function renderHeading(value:HeadingBlock, key:Undefinable<String>):Element {
		return switch value.level {
			case HeadingLevel.Section: <h2 key={key}>{value.text}</h2>;
			case HeadingLevel.Subsection: <h3 key={key}>{value.text}</h3>;
			case HeadingLevel.Detail: <h4 key={key}>{value.text}</h4>;
		};
	}

	static function renderDataSeries(value:DataSeriesBlock, key:Undefinable<String>):Element {
		var maximum = 0.0;
		for (point in value.points) {
			final magnitude = Math.abs(point.value);
			if (magnitude > maximum) {
				maximum = magnitude;
			}
		}
		final rows = [
			for (index in 0...value.points.length) {
				final point = value.points[index];
				final width = maximum == 0 ? "0%" : (Math.abs(point.value) / maximum * 100) + "%";
				<li key={index}>
					<span className="content-data-label">{point.label}</span>
					<span className="content-data-track"><span className="content-data-bar" style={{width: width}}></span></span>
					<strong>{point.value + " " + value.unit}</strong>
				</li>;
			}
		];
		return <figure key={key} className="content-data-series">
			<figcaption>{value.title}</figcaption>
			<ul>{rows}</ul>
		</figure>;
	}
}
