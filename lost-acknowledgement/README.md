# Lost acknowledgement

A server accepts a forecast request, but its response never reaches the
caller. Retrying can start a second forecast. The same problem can happen
inside a step. This example tests both boundaries in one local workflow.

## Run the example

From this directory with Node.js 24 and pnpm, run

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm test --reporter=verbose
```

Installation downloads dependencies. The [tests](forecast.integration.test.ts)
use the Workflow Vitest plugin and a temporary HTTP server on loopback. No
account, API key, deployment or hosted job is needed.

## Follow the two retries

1. [The handler](request.ts) calls `start()` and returns HTTP 202 without
   waiting for the forecast. The test discards that response and repeats the
   same request. The start hook rejects the duplicate with `HookConflictError`,
   which identifies the existing run. A different error leaves the start
   unconfirmed.
2. [The submit step](forecast.ts) sends an idempotency key derived from
   `getStepMetadata().stepId`. The server accepts the job and drops the
   connection. The step retries once with the same key and input. Look for
   two POSTs but only one accepted key.
3. The workflow sleeps between status checks. The test wakes a specific
   timer and checks the report. A transient read failure retries only the
   read. After three pending reads the workflow returns the job ID for
   later lookup. The job can still finish.

## Limits

Workflow 5.8.0 calls the start options `experimental_hook` and
`experimental_minRetention`. Ten minutes is a minimum from the start.
The test repeats the request after completion, inside that window.
Use an opaque ticket bound to one authenticated owner's immutable request.
Check access again before returning a result. Keep a durable request record
if callers can retry beyond hook retention.

[The job adapter](jobs.ts) uses the Primitive Systems SDK with its internal
retries disabled. Swap this module to try another service. It must retain
the submission key across retries and reject changed input. A retry can
start the first job if the original request never arrived. If a late start
would be unsafe, disable automatic submission retries and reconcile first.

The fixture models those guarantees for a synthetic calculation. It does
not measure hosted behavior. See [Workflow idempotency](https://workflow-sdk.dev/docs/foundations/idempotency)
and [integration testing](https://workflow-sdk.dev/docs/testing).
