/** An unexpected source field, before any interpretation for display. */
export interface JmaIssue {
  stationId: string;
  element: string;
  reason: 'range' | 'quality' | 'format';
  raw: unknown;
}
