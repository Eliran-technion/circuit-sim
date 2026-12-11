const PREFIXES: readonly (readonly [number, string])[] = [
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'k'],
  [1, ''],
  [1e-3, 'm'],
  [1e-6, 'µ'],
  [1e-9, 'n'],
  [1e-12, 'p'],
];

/** Units that take SI prefixes. Others (°C, %, ...) are printed as plain numbers. */
const SCALABLE = new Set(['V', 'A', 'Ω', 'F', 'H', 's', 'W', 'Hz']);

function trim(value: number): string {
  return String(Number(value.toPrecision(3)));
}

/**
 * A number with its unit as a person would write it: 0.062 A becomes "62 mA".
 * Used for the real numbers that every issue message must contain (SPEC 10.1).
 */
export function formatQuantity(value: number, unit: string): string {
  if (!Number.isFinite(value)) return `${value} ${unit}`.trim();
  if (value === 0 || !SCALABLE.has(unit)) return `${trim(value)} ${unit}`.trim();
  const magnitude = Math.abs(value);
  const [factor, prefix] = PREFIXES.find(([candidate]) => magnitude >= candidate * 0.9995) ??
    PREFIXES[PREFIXES.length - 1] ?? [1, ''];
  return `${trim(value / factor)} ${prefix}${unit}`;
}

/** What a unit measures, for the `quantity` field of an issue. */
export function quantityName(unit: string): string {
  switch (unit) {
    case 'V':
      return 'voltage';
    case 'A':
      return 'current';
    case 'W':
      return 'power';
    case 'Ω':
      return 'resistance';
    case 'Hz':
      return 'frequency';
    case 's':
      return 'time';
    case '°C':
      return 'temperature';
    default:
      return 'value';
  }
}
