function numberSize(value: number): number {
  const serialized = String(value);
  const exponentStart = serialized.indexOf('e');
  if (exponentStart === -1) return serialized.length;

  const mantissa = serialized.slice(0, exponentStart);
  const sign = mantissa.startsWith('-') ? 1 : 0;
  const digits = mantissa.length - sign - Number(mantissa.includes('.'));
  const decimalIndex = 1 + Number(serialized.slice(exponentStart + 1));
  if (decimalIndex <= 0) return sign + 2 - decimalIndex + digits;
  if (decimalIndex >= digits) return sign + decimalIndex;
  return sign + digits + 1;
}

/** Counts the JSONB text representation of validated, normalized definition values. */
export function jsonbTextSize(value: unknown): number {
  if (typeof value === 'number') return numberSize(value);
  if (Array.isArray(value)) {
    return (
      2 +
      2 * Math.max(0, value.length - 1) +
      value.reduce<number>((size, item: unknown) => size + jsonbTextSize(item), 0)
    );
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value);
    return (
      2 +
      2 * Math.max(0, entries.length - 1) +
      entries.reduce((size, [key, item]) => size + jsonbTextSize(key) + 2 + jsonbTextSize(item), 0)
    );
  }
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}
