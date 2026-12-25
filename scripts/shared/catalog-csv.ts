import { readFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import type * as z from 'zod';

export const csv = (rows: object[], columns: string[]) => stringify(rows, { header: true, columns });

export function table<T extends z.ZodRawShape>(path: string, schema: z.ZodObject<T>) {
  const [header, ...values]: string[][] = parse(readFileSync(path), { bom: true, skip_empty_lines: true });
  const keys = Object.keys(schema.shape);
  if (header?.length !== keys.length || header.some((key, i) => key !== keys[i]))
    throw Error(`Invalid columns in ${path}`);
  return values.map((values, index) => {
    const row = schema.safeParse(Object.fromEntries(header.map((k, i) => [k, values[i]])));
    if (!row.success) throw Error(`${path}:${index + 2} ${row.error.message}`);
    return row.data;
  });
}
