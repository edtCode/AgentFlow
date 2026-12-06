export function usdMicros(value: unknown) {
  if (
    typeof value !== 'string' &&
    (typeof value !== 'number' || !Number.isSafeInteger(value))
  )
    return 'Unknown';
  if (!/^-?\d+$/.test(String(value))) return 'Unknown';
  const amount = BigInt(value);
  const absolute = amount < 0n ? -amount : amount;
  const fraction = String(absolute % 1_000_000n)
    .padStart(6, '0')
    .replace(/0{1,4}$/, '');
  return `${amount < 0n ? '−' : ''}$${(absolute / 1_000_000n).toLocaleString('en-US')}.${fraction}`;
}

export function date(value?: string | null) {
  if (!value || Number.isNaN(Date.parse(value))) return '—';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function duration(value: unknown, unavailable = 'Unknown') {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value))
  )
    return unavailable;
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms < 0) return unavailable;
  const [scaled, unit] =
    ms < 1000
      ? [ms, 'ms']
      : ms < 60_000
        ? [ms / 1000, 's']
        : ms < 3_600_000
          ? [ms / 60_000, 'min']
          : [ms / 3_600_000, 'h'];
  return `${scaled.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`;
}

export function label(value: string) {
  return value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (first) => first.toUpperCase());
}
