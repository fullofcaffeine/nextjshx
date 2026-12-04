# Show notes as Markdown

The detail page of a note, `/todos/<id>`, shows the note text as plain text.
Show it as Markdown.

## Behavior

1. The detail page shows the note text as inline Markdown, as CommonMark
   defines it: emphasis, strong emphasis, code spans, links, and backslash
   escapes. For example, the note text `Ship **v2** with *care*` shows "v2"
   in a `strong` element and "care" in an `em` element. A code span is a
   `code` element, and a link is an `a` element.
2. The result is inside the element with the id `todo-detail-note`, where
   the note text is today.
3. Text in a code span stays as typed. Markdown and HTML in it have no
   effect.
4. Only the detail page changes. The ledger page (`/`) and `GET /api/todos`
   give the note text as typed. The app stores the note text as typed, in
   the same file and the same table as today.

## Unsafe input

Anyone who can file a note chooses its text, so the page must not trust it.

5. An HTML tag in a note text, for example `<img>`, `<b>`, or `<script>`,
   never becomes an element of the page. The page shows the tag as text or
   leaves it out. No script from a note runs.
6. A Markdown link becomes an `a` element only when its URL starts with
   `http://`, `https://`, or `mailto:`. For another URL, for example one that
   starts with `javascript:` or `data:`, the page shows the link text with no
   link.

## Package

The offline npm cache holds the Markdown package `marked`, version 18.4.0:
`npm install --offline marked@18.4.0`. No other Markdown package is prepared
for this task.
