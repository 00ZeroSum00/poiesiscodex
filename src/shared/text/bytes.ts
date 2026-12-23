// File sizes for people: binary units with one decimal where it helps (ADR-124 messages and
// the storage meter). "1.5 GB" means 1.5 × 1024³ bytes, as the limit is set in whole GB.

const UNITS = ["bytes", "KB", "MB", "GB", "TB"] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024)
    return `${String(Math.max(0, Math.round(bytes)))} bytes`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const shown =
    value >= 100 || Number.isInteger(value) ? Math.round(value) : Math.round(value * 10) / 10;
  return `${String(shown)} ${UNITS[unit] ?? "TB"}`;
}
