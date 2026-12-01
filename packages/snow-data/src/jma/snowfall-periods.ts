export const snowfallHours = [3, 6, 12, 24, 48, 72] as const;
export type SnowfallHours = (typeof snowfallHours)[number];

// sndall stores current value, current quality, daily max and daily max quality for each period.
export function snowfallOffset(hours: SnowfallHours) {
  const index = snowfallHours.indexOf(hours);
  if (index === -1) throw new RangeError('Unsupported snowfall period');
  return 4 * index;
}
