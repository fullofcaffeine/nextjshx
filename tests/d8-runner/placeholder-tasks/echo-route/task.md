PLACEHOLDER TASK. It tests the D8 runner and is not a D8 task.

Add an echo endpoint. A GET request to `/api/echo?text=<value>` answers with
status 200 and the JSON body `{"text":"<value>"}`. A request without a `text`
value answers with status 400.
