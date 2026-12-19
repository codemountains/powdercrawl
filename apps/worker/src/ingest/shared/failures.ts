import type { Usage } from './usage';

export async function settleAll<T>(jobs: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(jobs);
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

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
      usage.usageComplete = false;
    }
    throw error;
  }
}
