// Units in descending order, each at most once: 90s, 25m, 1h30m, 1h0m30s.
const UNITS = /^(?:(\d{1,6})h)?(?:(\d{1,6})m)?(?:(\d{1,6})s)?$/i;

/** Milliseconds from a nonempty duration with units. The caller validates the permitted range. */
export function parseDurationUnits(value: string): number | null {
  const units = UNITS.exec(value);
  if (!value || !units) return null;
  const [, hours = '0', minutes = '0', seconds = '0'] = units;
  return ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1_000;
}
