const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000 } as const;

const DURATION_PATTERN = /^(\d+)(s|m|h)$/;

export function parseDuration(text: string): number | null {
  const match = DURATION_PATTERN.exec(text.trim());
  if (match === null) {
    return null;
  }
  return Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
}

export function formatDuration(ms: number): string {
  if (ms % UNIT_MS.h === 0) {
    return `${ms / UNIT_MS.h}h`;
  }
  if (ms % UNIT_MS.m === 0) {
    return `${ms / UNIT_MS.m}m`;
  }
  return `${Math.ceil(ms / UNIT_MS.s)}s`;
}
