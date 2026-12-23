import { start } from "workflow/api";
import { HookConflictError } from "workflow/errors";
import { forecast } from "./forecast";

// The server assigns an opaque ticket to one owner's immutable forecast request.
// Reuse it if the caller never saw the response. Never accept a raw hook token.
export async function requestForecast(ticket: string) {
  try {
    const run = await start(forecast, [], {
      experimental_hook: {
        token: `forecast:${ticket}`,
        experimental_minRetention: "10m",
      },
    });
    return Response.json({ runId: run.runId }, { status: 202 });
  } catch (error) {
    if (HookConflictError.is(error) && error.conflictingRunId) {
      return Response.json({ runId: error.conflictingRunId }, { status: 202 });
    }
    // Don't make a second start with a new token on an ambiguous failure.
    return Response.json({ state: "start_unconfirmed" }, { status: 503 });
  }
}
