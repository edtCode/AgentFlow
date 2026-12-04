/** Locale-independent ordering for durable fingerprints and fan-in data. */
export const compareStrings = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;
