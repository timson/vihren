import type { ProfileType } from "../types";

const compactFmt = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1
});

const exactFmt = new Intl.NumberFormat("en");

/**
 * Formats a microsecond duration into human-readable units (µs / ms / s / m / h).
 */
export function formatDurationUs(us: number): string {
  if (!Number.isFinite(us) || us <= 0) return "0 µs";
  if (us < 1_000) {
    return `${Math.round(us)} µs`;
  }
  const ms = us / 1_000;
  if (ms < 1_000) {
    return `${ms >= 100 ? ms.toFixed(0) : ms.toFixed(1)} ms`;
  }
  const sec = ms / 1_000;
  if (sec < 60) {
    return `${sec >= 10 ? sec.toFixed(1) : sec.toFixed(2)} s`;
  }
  const min = sec / 60;
  if (min < 60) {
    return `${min >= 10 ? min.toFixed(1) : min.toFixed(2)} m`;
  }
  const hr = min / 60;
  return `${hr >= 10 ? hr.toFixed(1) : hr.toFixed(2)} h`;
}

/**
 * Formats bytes into human-readable units (B / KB / MB / GB / TB).
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  if (idx === 0) return `${Math.round(val)} B`;
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatProfileValueCompact(
  value: number,
  profileType: ProfileType = "cpu"
): string {
  if (!Number.isFinite(value)) return "0";
  if (profileType === "offcpu") return formatDurationUs(value);
  if (profileType === "allocation") return formatBytes(value);
  return compactFmt.format(value);
}

export function formatProfileValueDetailed(
  value: number,
  profileType: ProfileType = "cpu"
): string {
  if (!Number.isFinite(value)) return "0";
  if (profileType === "offcpu") return formatDurationUs(value);
  if (profileType === "allocation") return formatBytes(value);
  return exactFmt.format(value);
}

export function formatProfileUnitLabel(profileType: ProfileType = "cpu"): string {
  if (profileType === "offcpu") return "off-CPU";
  if (profileType === "allocation") return "allocated";
  return "samples";
}

export function getProfileTypeLabel(profileType: string): string {
  switch (profileType) {
    case "cpu":
      return "CPU";
    case "offcpu":
      return "Off-CPU";
    case "allocation":
      return "Alloc";
    default:
      return profileType.toUpperCase();
  }
}
