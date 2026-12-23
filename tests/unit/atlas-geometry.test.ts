import { describe, expect, it } from "vitest";
import {
  doubleArea,
  fromPixels,
  labelPoint,
  pointsProblem,
  toPixels,
} from "@/shared/atlas/geometry.ts";

// Map geometry (P14-04, ADR-129): points are fractions of the image, so they are the same
// whatever size the map is shown at or however far it is zoomed (MP§11 P14 gate).

describe("map points", () => {
  it("stay on the same spot of the picture at any display size or zoom", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0.123456789, y: 0.987654321 },
      { x: 0.5, y: 0.25 },
    ];
    // Natural size, phone, wide screen, and zoomed in 8×.
    const sizes = [
      [4000, 2500],
      [390, 244],
      [1440, 900],
      [32000, 20000],
    ] as const;
    for (const point of points) {
      for (const [width, height] of sizes) {
        const shown = toPixels(point, width, height);
        // The spot is the same fraction of the picture at every size…
        expect(shown.x / width).toBeCloseTo(point.x, 12);
        expect(shown.y / height).toBeCloseTo(point.y, 12);
        // …and reading it back gives the stored point.
        const back = fromPixels(shown.x, shown.y, width, height);
        expect(back.x).toBeCloseTo(point.x, 12);
        expect(back.y).toBeCloseTo(point.y, 12);
      }
    }
  });

  it("keeps a click outside the picture on its edge", () => {
    expect(fromPixels(-20, 1300, 1000, 1000)).toEqual({ x: 0, y: 1 });
  });

  it("names every shape that isn't a marker or a region", () => {
    const tri = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.5, y: 0.9 },
    ];
    expect(pointsProblem("marker", [{ x: 0.5, y: 0.5 }])).toBeNull();
    expect(pointsProblem("region", tri)).toBeNull();
    expect(pointsProblem("marker", tri)).toBe("A marker is one point.");
    expect(pointsProblem("region", tri.slice(0, 2))).toBe("A region needs at least 3 points.");
    expect(
      pointsProblem(
        "region",
        Array.from({ length: 201 }, (_, i) => ({ x: (i % 2) * 0.5, y: i / 201 })),
      ),
    ).toBe("A region can have at most 200 points.");
    expect(
      pointsProblem("region", [
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0.2 },
        { x: 0.4, y: 0.4 },
      ]),
    ).toBe("A region's points can't all lie on one line.");
    expect(pointsProblem("marker", [{ x: 1.01, y: 0.5 }])).toBe("Every point must be on the map.");
    expect(pointsProblem("marker", [{ x: Number.NaN, y: 0.5 }])).toBe(
      "Every point needs a position.",
    );
  });

  it("measures area and places labels at the centre", () => {
    const square = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(Math.abs(doubleArea(square))).toBeCloseTo(2, 12);
    expect(labelPoint(square)).toEqual({ x: 0.5, y: 0.5 });
    expect(labelPoint([{ x: 0.2, y: 0.3 }])).toEqual({ x: 0.2, y: 0.3 });
  });
});
