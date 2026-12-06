import type { Usage } from './usage';

/** Waits for every job, including those still writing after another failed, then throws the first failure. */
export async function settleAll<T>(jobs: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(jobs);
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

/**
 * Runs a job and, when it fails, records the failure before rethrowing the original error.
 * The record receives the error message truncated for D1.
 */
export async function recordingFailure<T>(
  usage: Usage,
  job: () => Promise<T>,
  record: (detail: string) => Promise<unknown>,
): Promise<T> {
  try {
    return await job();
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    try {
      await record(detail);
    } catch {
      // Even when D1 cannot record the failure, surface the error that interrupted this job.
      usage.usageComplete = false;
    }
    throw error;
  }
}
