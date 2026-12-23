import { describe, expect, it } from "vitest";
import { isValidMatric, isValidStudentName, normalizeMatric } from "./matric";

// The check-in SQL (migrations 0009/0010/0011) computes:
//   upper(regexp_replace(trim(p_matric_number), '\s+', '', 'g'))
// These cases pin the TypeScript mirror to that behaviour, because roster
// matching only works if both sides normalize identically.
describe("normalizeMatric (mirrors check-in SQL)", () => {
  it("uppercases", () => {
    expect(normalizeMatric("csc2021001")).toBe("CSC2021001");
  });

  it("trims leading and trailing whitespace", () => {
    expect(normalizeMatric("  CSC2021001  ")).toBe("CSC2021001");
  });

  it("removes internal whitespace of every kind", () => {
    expect(normalizeMatric("CSC 2021 001")).toBe("CSC2021001");
    expect(normalizeMatric("CSC\t2021\n001")).toBe("CSC2021001");
    expect(normalizeMatric("CSC 2021 / 001")).toBe("CSC2021/001");
  });

  it("keeps slashes and hyphens, like the SQL does", () => {
    expect(normalizeMatric("u21/csc/001")).toBe("U21/CSC/001");
    expect(normalizeMatric("2021-csc-001")).toBe("2021-CSC-001");
  });

  it("makes differently-typed forms of one matric equal", () => {
    expect(normalizeMatric(" csc 2021/001 ")).toBe(normalizeMatric("CSC2021/001"));
  });

  it("returns empty for whitespace-only input", () => {
    expect(normalizeMatric("   ")).toBe("");
  });
});

describe("isValidMatric / isValidStudentName (check-in length limits)", () => {
  it("accepts trimmed matric lengths 3-40", () => {
    expect(isValidMatric("AB1")).toBe(true);
    expect(isValidMatric("  AB1  ")).toBe(true);
    expect(isValidMatric("A".repeat(40))).toBe(true);
  });

  it("rejects matric lengths outside 3-40", () => {
    expect(isValidMatric("AB")).toBe(false);
    expect(isValidMatric("A".repeat(41))).toBe(false);
    expect(isValidMatric("")).toBe(false);
    expect(isValidMatric("   ")).toBe(false);
  });

  it("accepts trimmed name lengths 2-120", () => {
    expect(isValidStudentName("Adaeze Okafor")).toBe(true);
    expect(isValidStudentName("A".repeat(120))).toBe(true);
    expect(isValidStudentName("A")).toBe(false);
    expect(isValidStudentName("A".repeat(121))).toBe(false);
  });
});
