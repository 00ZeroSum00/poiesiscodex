import { describe, expect, it } from "vitest";
import {
  bookLabel,
  formatSeriesNumber,
  novelUpdateSchema,
  seriesNumberSchema,
} from "@/shared/schemas/library.ts";

// Book numbers in a series (P17-02, LIB-015, ADR-137).

describe("seriesNumberSchema", () => {
  it("accepts 0, whole numbers, up to two decimals and 9999.99", () => {
    for (const n of [0, 1, 1.5, 2.25, 0.1, 9999.99]) {
      expect(seriesNumberSchema.parse(n)).toBe(n);
    }
  });

  it("rounds away floating-point noise", () => {
    expect(seriesNumberSchema.parse(0.1 + 0.2)).toBe(0.3);
  });

  it("refuses negatives, too large, three decimals and non-numbers, with a reason", () => {
    const message = (value: unknown) =>
      seriesNumberSchema.safeParse(value).error?.issues[0]?.message;
    expect(message(-1)).toBe("A book number can't be below 0.");
    expect(message(10_000)).toBe("A book number can't be above 9999.99.");
    expect(message(1.234)).toBe("A book number can have at most two decimals.");
    expect(message("2")).toBe("A book number must be a number.");
    expect(message(Number.NaN)).toBeDefined();
  });

  it("is optional and nullable in a novel update", () => {
    expect(novelUpdateSchema.parse({ expectedVersion: 1 }).seriesNumber).toBeUndefined();
    expect(novelUpdateSchema.parse({ expectedVersion: 1, seriesNumber: null }).seriesNumber).toBe(
      null,
    );
    expect(novelUpdateSchema.parse({ expectedVersion: 1, seriesNumber: 3 }).seriesNumber).toBe(3);
  });
});

describe("book labels", () => {
  it("writes numbers without trailing zeros", () => {
    expect(formatSeriesNumber(2)).toBe("2");
    expect(formatSeriesNumber(1.5)).toBe("1.5");
    expect(formatSeriesNumber(0.25)).toBe("0.25");
    expect(formatSeriesNumber(0)).toBe("0");
  });

  it("shows the author's number, or the place in the reading order", () => {
    expect(bookLabel({ number: null, position: 2, total: 3 })).toBe("Book 2 of 3");
    expect(bookLabel({ number: 1.5, position: 2, total: 3 })).toBe("Book 1.5");
    expect(bookLabel({ number: 0, position: 3, total: 3 })).toBe("Book 0");
  });
});
