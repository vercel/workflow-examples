import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { waitForSleep } from "@workflow/vitest";
import { expect, it, onTestFinished, vi } from "vitest";
import { getRun, start } from "workflow/api";
import { requestForecast } from "./request";

vi.mock("workflow/api", { spy: true });

const ready = { status: "succeeded", output: { trials: 100_000, stockouts: 49_415 } };

async function fixture(states: (object | 503)[], loseReply = false, receiptId = "run_demo") {
  const jobs = new Map<string, string>();
  const posts: string[] = [];
  const reads: string[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const key = req.headers["idempotency-key"];
    if (req.method === "POST" && req.url === "/v1/jobs/inventory/runs" && typeof key === "string") {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (jobs.has(key) && jobs.get(key) !== body) return res.writeHead(409).end();
      jobs.set(key, body);
      posts.push(key);
      // Record acceptance before dropping the socket.
      if (loseReply && posts.length === 1) return res.destroy();
      return res.end(JSON.stringify({ job: "inventory", id: receiptId, status: "queued" }));
    }
    if (req.method === "GET" && req.url === "/v1/runs/run_demo") {
      reads.push(req.url);
      const state = states.shift();
      if (state === 503) return res.writeHead(503).end();
      return res.end(JSON.stringify({ job: "inventory", id: "run_demo", ...state }));
    }
    res.writeHead(400).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing TCP port");
  vi.stubEnv("FORECAST_FIXTURE_PORT", String(address.port));
  return { jobs, posts, reads };
}

async function enqueue(ticket = randomUUID()) {
  const response = await requestForecast(ticket);
  expect(response.status).toBe(202);
  return getRun((await response.json()).runId);
}

it("recovers both the workflow and the job when both replies are lost", async () => {
  const { jobs, posts, reads } = await fixture([{ status: "running" }, ready], true);
  const ticket = randomUUID();
  const run = await enqueue(ticket);
  // Simulate the caller never receiving the first 202.
  expect((await enqueue(ticket)).runId).toBe(run.runId);
  const timer = await waitForSleep(run);
  expect(posts).toHaveLength(2);
  expect(posts[0]).toBeTruthy();
  expect(posts[0]).toBe(posts[1]);
  expect(jobs.size).toBe(1);
  expect(JSON.parse(jobs.get(posts[0])!)).toEqual({
    input: { seed: 41, trials: 100_000, stock: 300 },
  });
  expect(reads).toHaveLength(1);
  await run.wakeUp({ correlationIds: [timer] });
  expect(await run.returnValue).toEqual({ id: "run_demo", outcome: "report", stockouts: 49_415 });
  // The retained hook still owns the token after completion.
  expect((await enqueue(ticket)).runId).toBe(run.runId);
  expect(reads).toHaveLength(2);
  expect(posts).toHaveLength(2);
});

it("leaves an unconfirmed start for reconciliation", async () => {
  const spy = vi.mocked(start).mockClear().mockRejectedValueOnce(new Error("no response"));
  const response = await requestForecast(randomUUID());
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ state: "start_unconfirmed" });
  expect(spy).toHaveBeenCalledTimes(1);
});

it("stops before polling a malformed receipt or starting a second job", async () => {
  const { reads, posts } = await fixture([], false, "run/bad");
  const run = await enqueue();
  await expect(run.returnValue).rejects.toThrow(/Invalid job receipt/);
  expect(posts).toHaveLength(1);
  expect(reads).toHaveLength(0);
});

it("retries a read without submitting again", async () => {
  const { reads, posts } = await fixture([503, ready]);
  expect(await (await enqueue()).returnValue).toMatchObject({ outcome: "report" });
  expect(reads).toHaveLength(2);
  expect(posts).toHaveLength(1);
});

it.each([["failed", "failed"], ["succeeded", "result_unavailable"]])(
  "handles a %s job with no output",
  async (status, outcome) => {
    await fixture([{ status }]);
    expect(await (await enqueue()).returnValue).toEqual({ id: "run_demo", outcome });
  },
);

it("returns the receipt when polling ends before the job does", async () => {
  const { reads } = await fixture([{ status: "queued" }, { status: "retry_wait" }, { status: "running" }]);
  const run = await enqueue();
  for (let i = 0; i < 2; i++) {
    await run.wakeUp({ correlationIds: [await waitForSleep(run)] });
  }
  expect(await run.returnValue).toEqual({ id: "run_demo", outcome: "pending" });
  expect(reads).toHaveLength(3);
});
