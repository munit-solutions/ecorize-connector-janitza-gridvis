import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { createScheduler, type Job } from "./scheduler.js";

// A pino logger that keeps every line it is given, so a test can assert on what
// was logged and at which level.
const capturingLogger = () => {
  const lines: { level: number; msg: string; job?: string }[] = [];

  return {
    lines,
    logger: pino(
      { level: "debug" },
      {
        write: (line: string) => {
          lines.push(JSON.parse(line) as (typeof lines)[number]);
        },
      },
    ),
  };
};

// A job whose completion the test controls.
const controlledJob = (key: string) => {
  const { promise, resolve, reject } = Promise.withResolvers<undefined>();
  const run = vi.fn<Job["run"]>(async () => promise);

  return { job: { key, run }, run, resolve: () => resolve(undefined), reject };
};

// Lets every settled promise run its continuations.
const settle = async () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

describe("createScheduler", () => {
  it("runs an offered job with a logger bound to its key and a run id", async () => {
    const scheduler = createScheduler({
      logger: pino({ enabled: false }),
      signal: new AbortController().signal,
      concurrency: 1,
    });
    const { job, run, resolve } = controlledJob("mapping:ds_abc");

    scheduler.offer(job);
    resolve();
    await settle();

    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]![0].bindings()).toEqual({
      job: "mapping:ds_abc",
      run: expect.any(String) as string,
    });
  });

  it("adds the bindings of a job to every line it logs", async () => {
    const { logger, lines } = capturingLogger();
    const scheduler = createScheduler({
      logger,
      signal: new AbortController().signal,
      concurrency: 1,
    });
    const { job, run, resolve } = controlledJob("mapping:ds_abc");

    scheduler.offer({ ...job, bindings: { devid: 7, revision: 3 } });
    resolve();
    await settle();

    expect(run.mock.calls[0]![0].bindings()).toEqual(
      expect.objectContaining({ devid: 7, revision: 3 }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: "Job started",
        job: "mapping:ds_abc",
        devid: 7,
        revision: 3,
      }),
    );
  });

  it("runs no more jobs at once than the concurrency allows", async () => {
    const scheduler = createScheduler({
      logger: pino({ enabled: false }),
      signal: new AbortController().signal,
      concurrency: 1,
    });
    const first = controlledJob("mapping:ds_1");
    const second = controlledJob("mapping:ds_2");

    scheduler.offer(first.job);
    scheduler.offer(second.job);
    await settle();

    expect(first.run).toHaveBeenCalledOnce();
    expect(second.run).not.toHaveBeenCalled();

    first.resolve();
    await settle();

    expect(second.run).toHaveBeenCalledOnce();
  });

  it("drops an offer for a job that is still running rather than queueing it", async () => {
    const scheduler = createScheduler({
      logger: pino({ enabled: false }),
      signal: new AbortController().signal,
      concurrency: 1,
    });
    const running = controlledJob("mapping:ds_abc");
    const offeredWhileRunning = controlledJob("mapping:ds_abc");
    const offeredAfterwards = controlledJob("mapping:ds_abc");

    scheduler.offer(running.job);
    scheduler.offer(offeredWhileRunning.job);
    running.resolve();
    await settle();

    // The dropped offer carried a fetchFrom computed before the running job's
    // pushes landed; the next heartbeat offers the key again with a fresh one.
    expect(offeredWhileRunning.run).not.toHaveBeenCalled();

    scheduler.offer(offeredAfterwards.job);
    offeredAfterwards.resolve();
    await settle();

    expect(offeredAfterwards.run).toHaveBeenCalledOnce();
  });

  it("replaces a waiting job with the newer offer for the same key", async () => {
    const scheduler = createScheduler({
      logger: pino({ enabled: false }),
      signal: new AbortController().signal,
      concurrency: 1,
    });
    const running = controlledJob("mapping:ds_1");
    const stale = controlledJob("mapping:ds_2");
    const fresh = controlledJob("mapping:ds_2");

    scheduler.offer(running.job);
    scheduler.offer(stale.job);
    scheduler.offer(fresh.job);
    running.resolve();
    fresh.resolve();
    await settle();

    expect(stale.run).not.toHaveBeenCalled();
    expect(fresh.run).toHaveBeenCalledOnce();
  });

  it("lists the keys it holds, running and waiting, until they finish", async () => {
    const scheduler = createScheduler({
      logger: pino({ enabled: false }),
      signal: new AbortController().signal,
      concurrency: 1,
    });
    const running = controlledJob("mapping:ds_1");
    const waiting = controlledJob("mapping:ds_2");

    expect(scheduler.keys()).toEqual([]);

    scheduler.offer(running.job);
    scheduler.offer(waiting.job);
    await settle();

    expect(scheduler.keys()).toEqual(["mapping:ds_1", "mapping:ds_2"]);

    running.resolve();
    await settle();

    // The first finished and left; the second is now the one running.
    expect(scheduler.keys()).toEqual(["mapping:ds_2"]);

    waiting.resolve();
    await settle();

    expect(scheduler.keys()).toEqual([]);
  });

  it("logs a failed job and carries on with the next", async () => {
    const { logger, lines } = capturingLogger();
    const scheduler = createScheduler({
      logger,
      signal: new AbortController().signal,
      concurrency: 1,
    });
    const failing = controlledJob("mapping:ds_1");
    const next = controlledJob("mapping:ds_2");

    scheduler.offer(failing.job);
    scheduler.offer(next.job);
    failing.reject(new Error("GridVis GET /projects failed with status 503"));
    next.resolve();
    await settle();

    expect(next.run).toHaveBeenCalledOnce();
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: 50,
        msg: "Job failed",
        job: "mapping:ds_1",
        err: expect.objectContaining({
          message: "GridVis GET /projects failed with status 503",
        }) as unknown,
      }),
    );
  });

  it("discards waiting jobs on abort and drains the running one", async () => {
    const controller = new AbortController();
    const scheduler = createScheduler({
      logger: pino({ enabled: false }),
      signal: controller.signal,
      concurrency: 1,
    });
    const running = controlledJob("mapping:ds_1");
    const waiting = controlledJob("mapping:ds_2");
    const late = controlledJob("mapping:ds_3");

    scheduler.offer(running.job);
    scheduler.offer(waiting.job);
    controller.abort();
    scheduler.offer(late.job);

    let drained = false;
    const draining = (async () => {
      await scheduler.drained();
      drained = true;
    })();
    await settle();

    // Still waiting on the running job; nothing new has started.
    expect(drained).toBe(false);
    expect(waiting.run).not.toHaveBeenCalled();
    expect(late.run).not.toHaveBeenCalled();

    running.resolve();
    await draining;

    expect(waiting.run).not.toHaveBeenCalled();
    expect(late.run).not.toHaveBeenCalled();
  });

  it("reports a job cut short by shutdown as information, not failure", async () => {
    const controller = new AbortController();
    const { logger, lines } = capturingLogger();
    const scheduler = createScheduler({
      logger,
      signal: controller.signal,
      concurrency: 1,
    });
    const running = controlledJob("mapping:ds_1");

    scheduler.offer(running.job);
    controller.abort();
    running.reject(new Error("This operation was aborted"));
    await scheduler.drained();

    expect(lines).toContainEqual(
      expect.objectContaining({ level: 30, msg: "Job aborted by shutdown" }),
    );
    expect(lines).not.toContainEqual(
      expect.objectContaining({ msg: "Job failed" }),
    );
  });
});
