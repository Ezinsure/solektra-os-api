const KIGALI_OFFSET_MS = 2 * 60 * 60 * 1000;

export function kigaliStartOfDay(date = new Date()): Date {
  const shifted = new Date(date.getTime() + KIGALI_OFFSET_MS);
  const utcMidnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  return new Date(utcMidnight - KIGALI_OFFSET_MS);
}

export function parseKigaliDate(value: string, end = false): Date {
  const [year, month, day] = value.split("-").map(Number);
  const utc = Date.UTC(year, month - 1, day, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
  return new Date(utc - KIGALI_OFFSET_MS);
}

export function kigaliDateKey(date: Date): string {
  const shifted = new Date(date.getTime() + KIGALI_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}
