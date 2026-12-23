import { describe, expect, it } from "vitest";
import {
  GREGORIAN,
  calendarProblems,
  compareDates,
  dateProblem,
  dateSpan,
  daysInMonth,
  eraYearOf,
  formatDate,
  formatRange,
  rangeProblem,
  yearFromEra,
  type Calendar,
  type StoryDate,
} from "@/shared/chronology/calendar.ts";

// Calendar and date engine (ADR-128, EXN-003): Gregorian checked against the platform's own
// date arithmetic; custom calendars at month, year and era boundaries; ranges, ordering,
// formatting and the era round trip.

const d = (year: number, month: number | null = null, day: number | null = null): StoryDate => ({
  year,
  month,
  day,
});

/** Days since 1 January of year 0, from the platform (proleptic Gregorian, UTC). */
function platformDay(year: number, month: number, day: number): number {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  const zero = new Date(0);
  zero.setUTCFullYear(0, 0, 1);
  return Math.round((at.getTime() - zero.getTime()) / 86_400_000);
}

/** A synthetic fantasy calendar: 3 months, 100 days a year, two eras after a backward one. */
const SHIRE: Calendar = {
  id: "c1",
  name: "Reckoning of the Vale",
  gregorian: false,
  months: [
    { name: "Thawmoon", days: 30 },
    { name: "Highsun", days: 40 },
    { name: "Frostfall", days: 30 },
  ],
  eras: [
    { name: "Before the Founding", label: "BF", startYear: null, backward: true },
    { name: "First Age", label: "FA", startYear: 1, backward: false },
    { name: "Second Age", label: "of the Second Age", startYear: 501, backward: false },
  ],
};

describe("Gregorian", () => {
  it("matches the platform's day count for thousands of dates, BCE included", () => {
    let seed = 7;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648);
    for (let i = 0; i < 5000; i++) {
      const year = (next() % 8001) - 4000;
      const month = (next() % 12) + 1;
      const day = (next() % daysInMonth(GREGORIAN, year, month)) + 1;
      expect(dateSpan(GREGORIAN, d(year, month, day)).first, `${year}-${month}-${day}`).toBe(
        platformDay(year, month, day),
      );
    }
    expect(dateSpan(GREGORIAN, d(0, 1, 1)).first).toBe(0);
  });

  it("knows leap years, including century rules", () => {
    expect(daysInMonth(GREGORIAN, 2024, 2)).toBe(29);
    expect(daysInMonth(GREGORIAN, 1900, 2)).toBe(28);
    expect(daysInMonth(GREGORIAN, 2000, 2)).toBe(29);
    expect(daysInMonth(GREGORIAN, 0, 2)).toBe(29); // 1 BCE
    expect(dateProblem(GREGORIAN, d(1900, 2, 29))).toBe("February has 28 days that year.");
    expect(dateProblem(GREGORIAN, d(2000, 2, 29))).toBeNull();
    const year2000 = dateSpan(GREGORIAN, d(2000));
    expect(year2000.last - year2000.first + 1).toBe(366);
  });

  it("writes BCE for year 0 and before, nothing after year 1 CE", () => {
    expect(formatDate(GREGORIAN, d(1888, 3, 12))).toBe("12 March 1888");
    expect(formatDate(GREGORIAN, d(0))).toBe("1 BCE");
    expect(formatDate(GREGORIAN, d(-43, 3, 15))).toBe("15 March 44 BCE");
    expect(eraYearOf(GREGORIAN, 1)).toEqual({ era: 1, eraYear: 1 });
    expect(yearFromEra(GREGORIAN, 0, 44)).toBe(-43);
  });
});

describe("custom calendars", () => {
  it("counts fixed-length years with no leap days, across year 0", () => {
    expect(dateSpan(SHIRE, d(0, 1, 1)).first).toBe(0);
    expect(dateSpan(SHIRE, d(1, 1, 1)).first).toBe(100);
    expect(dateSpan(SHIRE, d(-1, 3, 30)).first).toBe(-1);
    expect(dateSpan(SHIRE, d(7, 2, 1)).first).toBe(730);
    expect(daysInMonth(SHIRE, 4, 2)).toBe(40);
  });

  it("gives a year, a month and a day their own spans", () => {
    expect(dateSpan(SHIRE, d(3))).toEqual({ first: 300, last: 399 });
    expect(dateSpan(SHIRE, d(3, 2))).toEqual({ first: 330, last: 369 });
    expect(dateSpan(SHIRE, d(3, 2, 5))).toEqual({ first: 334, last: 334 });
  });

  it("refuses days and months the calendar doesn't have", () => {
    expect(dateProblem(SHIRE, d(3, 4))).toBe("That month is not in this calendar.");
    expect(dateProblem(SHIRE, d(3, 1, 31))).toBe("Thawmoon has 30 days.");
    expect(dateProblem(SHIRE, d(3, null, 5))).toBe("Choose a month for this day.");
    expect(dateProblem(SHIRE, d(2_000_000))).toMatch(/within 1,000,000/);
    expect(dateProblem(SHIRE, d(3.5))).toMatch(/whole number/);
  });

  it("refuses years before a calendar whose first era counts forwards", () => {
    const forward: Calendar = { ...SHIRE, eras: SHIRE.eras.slice(1) };
    expect(dateProblem(forward, d(0))).toBe("This calendar starts in year 1 of First Age.");
    expect(eraYearOf(forward, 0)).toBeNull();
    expect(formatDate(forward, d(0))).toBe("year 0");
  });

  it("names eras and converts both ways at every boundary", () => {
    expect(eraYearOf(SHIRE, 0)).toEqual({ era: 0, eraYear: 1 });
    expect(eraYearOf(SHIRE, 1)).toEqual({ era: 1, eraYear: 1 });
    expect(eraYearOf(SHIRE, 500)).toEqual({ era: 1, eraYear: 500 });
    expect(eraYearOf(SHIRE, 501)).toEqual({ era: 2, eraYear: 1 });
    for (const year of [-1000, -1, 0, 1, 2, 499, 500, 501, 502, 9999]) {
      const counted = eraYearOf(SHIRE, year);
      expect(counted).not.toBeNull();
      if (counted) expect(yearFromEra(SHIRE, counted.era, counted.eraYear)).toBe(year);
    }
    // Year 501 of the First Age is the Second Age: refused rather than mislabelled.
    expect(yearFromEra(SHIRE, 1, 501)).toBeNull();
    expect(yearFromEra(SHIRE, 1, 0)).toBeNull();
    expect(yearFromEra(SHIRE, 7, 1)).toBeNull();
  });

  it("formats with the era's label, or none", () => {
    expect(formatDate(SHIRE, d(12, 2, 9))).toBe("9 Highsun 12 FA");
    expect(formatDate(SHIRE, d(512, 3))).toBe("Frostfall 12 of the Second Age");
    expect(formatDate(SHIRE, d(-4))).toBe("5 BF");
    expect(formatDate(SHIRE, d(12), "approximate")).toBe("c. 12 FA");
    expect(formatDate(SHIRE, d(12), "uncertain")).toBe("12 FA (?)");
  });
});

describe("ranges and order", () => {
  it("accepts an end in the same period as the start, refuses one before it", () => {
    expect(rangeProblem(SHIRE, d(12, 2, 9), d(12))).toBeNull();
    expect(rangeProblem(SHIRE, d(12, 2), d(12, 2, 1))).toBeNull();
    expect(rangeProblem(SHIRE, d(12, 2, 9), d(11))).toBe("The end is before the start.");
    expect(rangeProblem(SHIRE, d(12), d(12, 9))).toBe("That month is not in this calendar.");
    expect(formatRange(SHIRE, d(12), d(15), "approximate")).toBe("c. 12 FA – 15 FA");
    expect(formatRange(SHIRE, d(12), null)).toBe("12 FA");
  });

  it("sorts by first day, the more precise period first", () => {
    const dates = [d(12, 3), d(12), d(-2), d(12, 1, 1), d(11, 3, 30), d(12, 1)];
    const sorted = [...dates].sort((a, b) => compareDates(SHIRE, a, b));
    expect(sorted.map((x) => formatDate(SHIRE, x))).toEqual([
      "3 BF",
      "30 Frostfall 11 FA",
      "1 Thawmoon 12 FA",
      "Thawmoon 12 FA",
      "12 FA",
      "Frostfall 12 FA",
    ]);
  });
});

describe("checking a calendar definition", () => {
  it("accepts the built-in and a well-formed custom calendar", () => {
    expect(calendarProblems(GREGORIAN)).toEqual([]);
    expect(calendarProblems(SHIRE)).toEqual([]);
  });

  it("names every problem", () => {
    expect(
      calendarProblems({
        months: [
          { name: "Ash", days: 0 },
          { name: "ash", days: 10 },
          { name: "", days: 101 },
        ],
        eras: [
          { name: "Dawn", label: "", startYear: 10, backward: false },
          { name: "Dusk", label: "", startYear: 5, backward: false },
          { name: "Night", label: "", startYear: null, backward: true },
        ],
      }),
    ).toEqual([
      "Month 1 has 1 to 100 days.",
      "Two months are called “ash”.",
      "Month 3 needs a name.",
      "Month 3 has 1 to 100 days.",
      "Eras must be in order: “Dusk” starts before the era above it ends.",
      "Only the first era can count backwards (“Night”).",
    ]);
    expect(
      calendarProblems({
        months: [],
        eras: [{ name: "Before", label: "", startYear: null, backward: true }],
      }),
    ).toEqual([
      "A calendar has 1 to 24 months.",
      "“Before” counts backwards, so another era must follow it.",
    ]);
    expect(
      calendarProblems({
        months: [{ name: "One", days: 10 }],
        eras: [{ name: "Age", label: "", startYear: null, backward: false }],
      }),
    ).toEqual(["“Age” needs a start year."]);
  });
});
