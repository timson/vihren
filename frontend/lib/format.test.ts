import { describe, it, expect } from "vitest";
import {
  formatBytes,
  formatDurationUs,
  formatProfileUnitLabel,
  formatProfileValueCompact,
  formatProfileValueDetailed,
  getProfileTypeLabel
} from "./format";

describe("formatDurationUs", () => {
  it("formats microseconds, milliseconds, seconds, minutes, and hours", () => {
    expect(formatDurationUs(0)).toBe("0 µs");
    expect(formatDurationUs(420)).toBe("420 µs");
    expect(formatDurationUs(1_500)).toBe("1.5 ms");
    expect(formatDurationUs(250_000)).toBe("250 ms");
    expect(formatDurationUs(3_450_000)).toBe("3.45 s");
    expect(formatDurationUs(45_000_000)).toBe("45.0 s");
    expect(formatDurationUs(180_000_000)).toBe("3.00 m");
    expect(formatDurationUs(5_400_000_000)).toBe("1.50 h");
  });
});

describe("formatBytes", () => {
  it("formats bytes cleanly across units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe("2.5 GB");
  });
});

describe("profile value helpers", () => {
  it("dispatches formatting by profileType", () => {
    expect(formatProfileValueCompact(5_000_000, "offcpu")).toBe("5.00 s");
    expect(formatProfileValueDetailed(5_000_000, "offcpu")).toBe("5.00 s");
    expect(formatProfileValueCompact(12345, "cpu")).toBe("12.3K");
    expect(formatProfileValueDetailed(12345, "cpu")).toBe("12,345");
    expect(formatProfileValueCompact(1024 * 1024, "allocation")).toBe("1.0 MB");
    expect(formatProfileUnitLabel("offcpu")).toBe("off-CPU");
    expect(formatProfileUnitLabel("cpu")).toBe("samples");
    expect(getProfileTypeLabel("offcpu")).toBe("Off-CPU");
    expect(getProfileTypeLabel("cpu")).toBe("CPU");
    expect(getProfileTypeLabel("allocation")).toBe("Alloc");
  });
});
