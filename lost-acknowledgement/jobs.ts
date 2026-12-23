import { Jobs, JobsError } from "@primitivesystemsdev/sdk";
import { FatalError, RetryableError } from "workflow";

// The only provider-specific module. The client targets a loopback fixture.
function client() {
  const port = process.env.FORECAST_FIXTURE_PORT;
  if (!port || !/^\d{1,5}$/.test(port)) throw new FatalError("Missing test fixture");
  return new Jobs({
    apiKey: "local-test",
    baseUrl: `http://127.0.0.1:${port}`,
    retries: 0, // One retry policy, owned by the workflow.
    timeoutMs: 2_000,
  });
}

function classify(error: unknown): never {
  if (error instanceof JobsError && [0, 503].includes(error.status)) {
    throw new RetryableError("No reply or unavailable", { retryAfter: "1s" });
  }
  throw new FatalError("Check the request before retrying");
}

export async function launch(key: string) {
  const job = await client().runs.create("inventory", {
    idempotencyKey: key,
    input: { seed: 41, trials: 100_000, stock: 300 },
  }).catch(classify);
  if (job?.job !== "inventory" || typeof job.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(job.id)) {
    throw new FatalError("Invalid job receipt");
  }
  return job.id;
}

export async function inspect(id: string) {
  const job = await client().runs.get(id).catch(classify);
  if (job?.id !== id || job.job !== "inventory") throw new FatalError("Wrong job");
  switch (job.status) {
    case "running": case "queued": case "starting": case "retry_wait": case "cancel_requested":
      return null;
    case "failed": case "cancelled": case "timed_out":
      return { outcome: job.status };
    case "succeeded": {
      const output = job.output as { trials?: unknown; stockouts?: unknown } | null;
      const count = output?.stockouts;
      if (output?.trials !== 100_000 || typeof count !== "number" ||
          !Number.isInteger(count) || count < 0 || count > output.trials) {
        return { outcome: "result_unavailable" };
      }
      return { outcome: "report", stockouts: count };
    }
    default: throw new FatalError("Unknown status");
  }
}
