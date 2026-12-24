export const MAX_TOKEN_COUNT = 2_000_000_000;

export function isReportedTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Clamp provider-reported token counts to a safe non-negative integer. */
export function normalizeTokenCount(value: unknown): number {
  return isReportedTokenCount(value) ? Math.min(MAX_TOKEN_COUNT, Math.trunc(value)) : 0;
}
