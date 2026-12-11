import { randomUUID } from "node:crypto";
import type { Logger } from "pino";

export interface Job {
  key: string;
  // Added to every line the job logs, like the address of the mapping it syncs.
  bindings?: Record<string, unknown>;
  run: (logger: Logger, signal: AbortSignal) => Promise<void>;
}

export const createScheduler = ({
  logger,
  signal,
  concurrency,
}: {
  logger: Logger;
  signal: AbortSignal;
  concurrency: number;
}) => {
  const waiting = new Map<string, Job>();
  const running = new Map<string, Promise<void>>();

  signal.addEventListener("abort", () => waiting.clear());

  const run = async (job: Job) => {
    const jobLogger = logger.child({
      job: job.key,
      run: randomUUID(),
      ...job.bindings,
    });
    const startedAt = Date.now();

    jobLogger.debug("Job started");

    try {
      await job.run(jobLogger, signal);

      jobLogger.debug({ durationMs: Date.now() - startedAt }, "Job finished");
    } catch (error: unknown) {
      if (signal.aborted) {
        jobLogger.info(
          { durationMs: Date.now() - startedAt },
          "Job aborted by shutdown",
        );
      } else {
        jobLogger.error(
          { err: error, durationMs: Date.now() - startedAt },
          "Job failed",
        );
      }
    } finally {
      running.delete(job.key);
      startWaiting();
    }
  };

  const startWaiting = () => {
    while (!signal.aborted && running.size < concurrency) {
      const next = waiting.entries().next();

      if (next.done) return;

      const [key, job] = next.value;

      waiting.delete(key);
      running.set(key, run(job));
    }
  };

  return {
    keys: (): string[] => [...running.keys(), ...waiting.keys()],

    offer: (job: Job): void => {
      if (signal.aborted) return;

      if (running.has(job.key)) {
        logger.debug(
          { job: job.key },
          "Job offered while still running, dropped until the next heartbeat",
        );
        return;
      }

      if (waiting.has(job.key)) {
        logger.debug({ job: job.key }, "Waiting job replaced by a newer offer");
      }

      waiting.set(job.key, job);
      startWaiting();
    },

    drained: async (): Promise<void> => {
      await Promise.all(running.values());
    },
  };
};
