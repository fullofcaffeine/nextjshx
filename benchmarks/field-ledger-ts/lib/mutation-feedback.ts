import { useSyncExternalStore } from "react";

export type MutationPhase = "ready" | "succeeded" | "rejected" | "transport-failure";

export type MutationIssue = { path: string; message: string };

export type MutationFeedback = {
  phase: MutationPhase;
  message: string;
  issues: MutationIssue[];
  /** The server may have committed the change; retrying with the same input is safe. */
  retryable: boolean;
};

/** The parts of a next-safe-action hook result that the ledger's mutation feedback reads. */
type ActionState = {
  hasSucceeded: boolean;
  hasErrored: boolean;
  result: {
    data?: { message: string };
    validationErrors?: { formErrors: string[]; fieldErrors: Partial<Record<string, string[]>> };
  };
};

/**
 * Maps a mutation hook's state onto the ledger's feedback copy.
 *
 * A thrown error (lost connection, unexpected response) or a server error leaves the outcome
 * unknown, so it becomes a retryable transport failure rather than a rejection.
 */
export function describeMutation(
  action: ActionState,
  copy: { ready: string; rejected: string },
): MutationFeedback {
  const { data, validationErrors } = action.result;
  if (action.hasSucceeded && data) {
    return { phase: "succeeded", message: data.message, issues: [], retryable: false };
  }
  if (validationErrors) {
    const issues = Object.entries(validationErrors.fieldErrors).flatMap(([field, messages = []]) =>
      messages.map((message) => ({ path: `form.${field}`, message })),
    );
    const message = validationErrors.formErrors[0] ?? copy.rejected;
    return { phase: "rejected", message, issues, retryable: false };
  }
  if (action.hasErrored) {
    return {
      phase: "transport-failure",
      message: "The network did not confirm this change. Reconnect and retry safely.",
      issues: [],
      retryable: true,
    };
  }
  return { phase: "ready", message: copy.ready, issues: [], retryable: false };
}

/** Adds a fresh idempotency key to a submission. */
export function withMutationId(formData: FormData) {
  formData.set("mutationId", crypto.randomUUID());
  return formData;
}

/** Re-sends the last input with its original mutation id, so the server applies it at most once. */
export function retry<Input>(action: {
  input: Input | undefined;
  execute: (input: Input) => void;
}) {
  if (action.input !== undefined) action.execute(action.input);
}

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export function useOnline() {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}
