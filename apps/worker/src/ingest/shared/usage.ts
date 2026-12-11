import { errorFields } from '../../observability';

export interface Usage {
  usageComplete?: false;
  d1Statements: number;
  rowsRead: number;
  rowsWritten: number;
  fetches: number;
  r2Gets: number;
  r2Puts: number;
  bytesStored: number;
  dbSize: number;
  files: number;
  stations: number;
  /** The job committed a newly fetched and validated revision of its target to D1. */
  published?: true;
}

export const emptyUsage = (): Usage => ({
  d1Statements: 0,
  rowsRead: 0,
  rowsWritten: 0,
  fetches: 0,
  r2Gets: 0,
  r2Puts: 0,
  bytesStored: 0,
  dbSize: 0,
  files: 0,
  stations: 0,
});

export interface CronUsage extends Usage {
  operation: string;
  target?: number;
}

export async function measureD1<T extends D1Result | D1Result[]>(usage: Usage, request: Promise<T>): Promise<T> {
  try {
    const results = await request;
    for (const { meta } of Array.isArray(results) ? results : [results]) {
      usage.d1Statements++;
      usage.rowsRead += meta.rows_read;
      usage.rowsWritten += meta.rows_written;
      usage.dbSize = meta.size_after;
    }
    return results;
  } catch (error) {
    // A rejected D1 operation has no billing metadata. Keep counts from earlier operations.
    usage.usageComplete = false;
    throw error;
  }
}

export async function measureCron<T>(operation: string, work: (usage: CronUsage) => Promise<T>) {
  const started = Date.now();
  const usage: CronUsage = { operation, ...emptyUsage() };
  let outcome = 'failed';
  let error: ReturnType<typeof errorFields> | undefined;
  try {
    const result = await work(usage);
    outcome = 'ok';
    return result;
  } catch (thrown) {
    error = errorFields(thrown);
    throw thrown;
  } finally {
    try {
      console.log(JSON.stringify({ ...usage, outcome, elapsedMs: Date.now() - started, error }));
    } catch {
      // A logging failure must preserve the job's result and its original error.
    }
  }
}
