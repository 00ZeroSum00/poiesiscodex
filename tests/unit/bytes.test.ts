import { describe, expect, it } from "vitest";
import { formatBytes } from "@/shared/text/bytes.ts";

// File sizes in storage messages and the meter (ADR-124).
describe("formatBytes", () => {
  it("uses binary units with one decimal where it helps", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(100)).toBe("100 bytes");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(25 * 1024 ** 2)).toBe("25 MB");
    expect(formatBytes(10 * 1024 ** 3)).toBe("10 GB");
    expect(formatBytes(1.25 * 1024 ** 3)).toBe("1.3 GB");
    expect(formatBytes(512 * 1024 ** 3)).toBe("512 GB");
    expect(formatBytes(-5)).toBe("0 bytes");
  });
});
