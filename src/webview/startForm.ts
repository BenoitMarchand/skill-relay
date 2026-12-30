import type { FromView, ViewState } from "../core";

/** What is left of the start form's description once the page gets this state. */
export function draftAfter(state: ViewState, draft: string): string {
  const described = state.kind === "workflows" ? state.run?.description : undefined;
  // The draft is in a Run now, so it isn't for the next one. Any other state says nothing about whether a Run was saved.
  return described !== undefined && described === draft.trim() ? "" : draft;
}

/** What the user typed in the start form goes before what a recommendation would start the Run with. */
export const withStartForm = (message: FromView, form: { ticket: string; description: string }): FromView =>
  message.type === "startRun"
    ? { ...message, ticket: form.ticket.trim() || message.ticket, description: form.description.trim() || message.description }
    : message;
