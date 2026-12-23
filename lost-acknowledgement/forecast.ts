import { getStepMetadata, sleep } from "workflow";
import { launch, inspect } from "./jobs";

export async function forecast() {
  "use workflow";
  const id = await submit();
  for (let poll = 0; poll < 3; poll++) {
    if (poll > 0) await sleep("30s");
    const result = await check(id);
    if (result) return { id, ...result };
  }
  // Exhausting the polling budget doesn't cancel the job.
  return { id, outcome: "pending" };
}

async function submit() {
  "use step";
  // Stable across retries of this step, distinct from the start hook token.
  return launch(getStepMetadata().stepId);
}
submit.maxRetries = 1;

async function check(id: string) {
  "use step";
  return inspect(id);
}
check.maxRetries = 1;
