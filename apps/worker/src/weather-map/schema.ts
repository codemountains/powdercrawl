import * as z from 'zod';

export const mapModel = z.enum(['icon', 'ifs', 'gfs', 'msm']);
export const utcHour = z.iso.datetime({ precision: 0 }).refine((time) => time.endsWith(':00:00Z'));
export const framePath = /^(icon|ifs|gfs|msm)\/[0-9]{10}\/[0-9]{10}-(surface|upper)\.bin$/;

export function compactHour(time: string) {
  return time.slice(0, 13).replace(/[-T]/g, '');
}

const frame = z
  .object({
    model: mapModel,
    retrievedAt: z.iso.datetime({ precision: 0 }).optional(),
    run: utcHour,
    time: utcHour,
    grid: z.enum(['surface', 'upper']),
    step: z.int().nonnegative(),
    width: z.int().positive(),
    height: z.int().positive(),
    fields: z.array(z.enum(['snow', 'precipitation', 'u', 'v', 't850', 't700'])).nonempty(),
    path: z.string().regex(framePath),
  })
  .refine(
    ({ model, run, time, grid, path, fields }) =>
      run <= time &&
      path === `${model}/${compactHour(run)}/${compactHour(time)}-${grid}.bin` &&
      new Set(fields).size === fields.length &&
      fields.every((field) =>
        grid === 'upper'
          ? field === 't850' || field === 't700'
          : field === 'u' || field === 'v' || field === 'precipitation' || (field === 'snow' && model !== 'msm'),
      ),
  );

// Both the publisher and the Worker validate this index before exposing a generation.
export const weatherMapIndex = z.object({
  retrievedAt: z.iso.datetime({ precision: 0 }),
  frames: z
    .array(frame)
    .nonempty()
    .refine((items) => new Set(items.map((item) => item.path)).size === items.length),
});

export type WeatherMapIndex = z.infer<typeof weatherMapIndex>;
