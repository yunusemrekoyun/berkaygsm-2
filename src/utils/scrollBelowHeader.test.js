import { describe, expect, it } from "vitest";
import { getRevealScrollTop } from "./scrollBelowHeader.js";

describe("getRevealScrollTop", () => {
  it("does not scroll when the element is fully below the header and on screen", () => {
    expect(
      getRevealScrollTop({
        top: 300,
        bottom: 700,
        scrollY: 0,
        viewportHeight: 900,
        headerBottom: 176,
      }),
    ).toBeNull();
  });

  it("scrolls when the element sits under the fixed header", () => {
    // Banner at y=54 while the header ends at 176 (tablet checkout case).
    const target = getRevealScrollTop({
      top: 54,
      bottom: 110,
      scrollY: 200,
      viewportHeight: 1180,
      headerBottom: 176,
      align: "center",
    });
    expect(target).not.toBeNull();
    // After scrolling, the banner top must be below the header.
    const newTop = 54 - (target - 200);
    expect(newTop).toBeGreaterThanOrEqual(176);
    expect(newTop + 56).toBeLessThanOrEqual(1180);
  });

  it("places the element right below the header with a gap for start alignment", () => {
    const target = getRevealScrollTop({
      top: 1200,
      bottom: 1600,
      scrollY: 100,
      viewportHeight: 844,
      headerBottom: 160,
      gap: 16,
    });
    // New top = 1200 - (target - 100) = 160 + 16
    expect(1200 - (target - 100)).toBe(176);
  });

  it("never returns a negative scroll position", () => {
    expect(
      getRevealScrollTop({
        top: 20,
        bottom: 80,
        scrollY: 0,
        viewportHeight: 800,
        headerBottom: 160,
      }),
    ).toBe(0);
  });

  it("treats a missing header as zero height", () => {
    expect(
      getRevealScrollTop({ top: 10, bottom: 60, viewportHeight: 800 }),
    ).toBeNull();
  });
});
