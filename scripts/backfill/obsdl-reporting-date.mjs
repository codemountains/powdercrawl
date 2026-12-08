// GitHub supplies the cron expression. The run's original creation time is stable across queued jobs and reruns.
export function obsdlReportingDate(schedule, createdAt) {
  const match = /^20 (18|20) \* \* \*$/.exec(schedule);
  if (!match) throw new RangeError('Unknown obsdl schedule: ' + schedule);
  const created = new Date(createdAt);
  if (!Number.isFinite(created.getTime())) throw new RangeError('Invalid workflow creation time: ' + createdAt);

  const slot = new Date(created);
  slot.setUTCHours(Number(match[1]), 20, 0, 0);
  if (slot > created) slot.setUTCDate(slot.getUTCDate() - 1);
  // At both evening UTC slots, the UTC calendar date equals the preceding JST reporting date.
  return slot.toISOString().slice(0, 10);
}

if (import.meta.main) console.log(obsdlReportingDate(process.argv[2], process.argv[3]));
