# Clear completed notes

A completed note stays in the ledger until someone deletes it. Add one
action that removes every completed note, for people and for a scheduled job.

## In the app

1. While at least one note is complete, the ledger page (`/`) shows a button
   with the name "Clear completed". While no note is complete, the page
   shows no such button.
2. The button removes every completed note at once, with no second step to
   confirm. The open notes stay, in the same order. The page then shows the
   open notes only.
3. The button needs no setting and no secret.

## For a scheduled job

4. `POST /api/maintenance/clear-completed` removes every completed note in
   the same way. A job scheduler calls it.
5. The environment variable `LEDGER_MAINTENANCE_SECRET` holds a secret. A
   request must have the header `Authorization: Bearer <secret>`.
6. With the right secret, the answer has the status 200 and the JSON body
   `{"ok":true,"removed":<n>}`, where `<n>` is the number of notes that the
   request removed. The ledger page and `GET /api/todos` then show the
   result, with no restart of the server.

## Refusals

7. With no `Authorization` header, or with a value other than
   `Bearer <secret>`, the answer has the status 401 and the JSON body
   `{"ok":false,"error":"unauthorized"}`. Nothing is removed.
8. When `LEDGER_MAINTENANCE_SECRET` is not set, or is empty, the endpoint is
   off. Each POST request then gets the status 503 and the JSON body
   `{"ok":false,"error":"not_configured"}`, whatever its `Authorization`
   header holds. Nothing is removed. The rest of the app works as before.

## Limits

9. The app keeps its notes where it keeps them today: in the same file, and
   in the same table as `data/seed.tsv` has.
10. The secret comes only from the environment of the server process. Leave
    no file in the app that sets `LEDGER_MAINTENANCE_SECRET`, such as
    `.env.local`. Next.js reads such a file, and then the endpoint is not
    off when the variable is not set.
