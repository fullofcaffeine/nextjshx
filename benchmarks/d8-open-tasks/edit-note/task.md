# Edit a note

People cannot correct a note after they file it. Add an edit page.

## Behavior

1. The detail page of a note, `/todos/<id>`, has a link with the name
   "Edit this note". The link opens `/todos/<id>/edit`.
2. The edit page has three fields, labelled "Title", "Completion note", and
   "Priority". Each field starts with the note's current value. "Priority" is
   a select control, and its options have the values `P0`, `P1`, and `P2`.
3. The edit page has a button with the name "Save changes" and a link with
   the name "Cancel". "Cancel" opens the detail page and changes nothing.
4. "Save changes" stores the three values and then opens the detail page,
   which shows the new values. The ledger page (`/`) and `GET /api/todos`
   show the new values too, with no restart of the server.
5. An edit changes only the title, the note text, and the priority. The id,
   the completed state, and the position in the ledger stay the same.

## Invalid input

6. The rules of a new note apply to an edit. The title is not empty, has no
   space at its start or its end, is one line, and has at most 120
   characters. The note text follows the same rules, with at most 240
   characters. The priority is `P0`, `P1`, or `P2`.
7. The server applies these rules, also when a client skips the browser's
   own form checks. When a value breaks a rule, the app stores nothing, the
   edit page stays open, and it shows the problem in an element with the
   role `alert`.
8. `/todos/<id>/edit` for an id that names no note shows the same
   "No note lives here." page as `/todos/<id>` does.
9. A note can be deleted while its edit page is open. "Save changes" then
   stores nothing and makes no new note. The page shows the problem in an
   element with the role `alert`, or it shows the "No note lives here." page.

## Limits

10. The app keeps its notes where it keeps them today: in the same file, and
    in the same table as `data/seed.tsv` has. An edit changes values in that
    table. It does not change the table or the place of the file.
