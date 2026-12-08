import { describe, expect, it } from "vitest";
import { formatTrPhoneForInput } from "./phoneMask.js";

// Simulates typing into a field that re-formats the value on every keystroke.
function typeKeys(keys, start = "") {
  let value = start;
  for (const key of keys) value = formatTrPhoneForInput(value + key);
  return value;
}

function backspaceAll(start) {
  let value = start;
  const seen = [];
  for (let i = 0; i < 30 && value; i += 1) {
    value = formatTrPhoneForInput(value.slice(0, -1));
    seen.push(value);
  }
  return { value, seen };
}

describe("formatTrPhoneForInput", () => {
  it.each(["+90 532 123 45 67", "905321234567", "05321234567", "5321234567"])(
    "typing %s key by key gives a clean number",
    (keys) => {
      expect(typeKeys(keys)).toBe("+90 532 123 45 67");
    }
  );

  it("keeps the country code prefix while it is being typed", () => {
    expect(formatTrPhoneForInput("9")).toBe("+9");
    expect(formatTrPhoneForInput("+90")).toBe("+90");
  });

  it("can be cleared with backspace", () => {
    const { value, seen } = backspaceAll("+90 532 123 45 67");
    expect(value).toBe("");
    expect(seen).not.toContain("+90 9");
  });

  it("clears the leftover prefix after deleting from +90", () => {
    expect(formatTrPhoneForInput("+9")).toBe("");
    expect(formatTrPhoneForInput("+")).toBe("");
  });

  it("formats pasted numbers", () => {
    expect(formatTrPhoneForInput("+905321234567")).toBe("+90 532 123 45 67");
    expect(formatTrPhoneForInput("0532 123 45 67")).toBe("+90 532 123 45 67");
  });
});
