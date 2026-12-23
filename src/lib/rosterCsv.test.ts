import { describe, expect, it } from "vitest";
import {
  MAX_ROSTER_STUDENTS,
  diffRoster,
  parseRosterCsv,
  type RosterStudentInput,
} from "./rosterCsv";

function student(
  matricNumber: string,
  fullName: string,
): RosterStudentInput {
  return {
    matricNumber,
    normalizedMatricNumber: matricNumber.replace(/\s+/g, "").toUpperCase(),
    fullName,
  };
}

describe("parseRosterCsv header detection", () => {
  it("detects standard headers", () => {
    const result = parseRosterCsv(
      "Matric Number,Full Name\nCSC2021001,Adaeze Okafor\nCSC2021002,Bello Musa\n",
    );
    expect(result.headerDetected).toBe(true);
    expect(result.rows).toEqual([
      student("CSC2021001", "Adaeze Okafor"),
      student("CSC2021002", "Bello Musa"),
    ]);
    expect(result.invalid).toEqual([]);
    expect(result.duplicates).toEqual([]);
    expect(result.totalDataRows).toBe(2);
  });

  it("detects header synonyms and column order either way round", () => {
    const result = parseRosterCsv(
      "Student Name,Reg No\nAdaeze Okafor,U21/CSC/001\n",
    );
    expect(result.rows).toEqual([student("U21/CSC/001", "Adaeze Okafor")]);
  });

  it("detects registration number / name headers among extra columns", () => {
    const result = parseRosterCsv(
      "S/N,Registration Number,Name,Department\n1,CSC2021001,Adaeze Okafor,Computer Science\n",
    );
    expect(result.rows).toEqual([student("CSC2021001", "Adaeze Okafor")]);
  });

  it("falls back to matric,name order without a header", () => {
    const result = parseRosterCsv("CSC2021001,Adaeze Okafor\nCSC2021002,Bello Musa\n");
    expect(result.headerDetected).toBe(false);
    expect(result.rows).toHaveLength(2);
  });

  it("rejects a name-first file without headers instead of guessing", () => {
    expect(() =>
      parseRosterCsv("Adaeze Okafor,CSC2021001\nBello Musa,CSC2021002\n"),
    ).toThrow(/couldn't tell which column/);
  });

  it("rejects a half-recognised header", () => {
    expect(() =>
      parseRosterCsv("Matric Number,Department\nCSC2021001,Computer Science\n"),
    ).toThrow(/couldn't tell which column/);
  });

  it("rejects an empty file", () => {
    expect(() => parseRosterCsv("")).toThrow(/empty/);
    expect(() => parseRosterCsv("  \n\n")).toThrow(/empty/);
  });
});

describe("parseRosterCsv CSV mechanics", () => {
  it("handles quoted fields with commas and escaped quotes", () => {
    const result = parseRosterCsv(
      'Matric Number,Full Name\nCSC2021001,"Okafor, Adaeze"\nCSC2021002,"Bello ""BM"" Musa"\n',
    );
    expect(result.rows[0].fullName).toBe("Okafor, Adaeze");
    expect(result.rows[1].fullName).toBe('Bello "BM" Musa');
  });

  it("handles CRLF, a UTF-8 BOM, and blank lines", () => {
    const result = parseRosterCsv(
      "\uFEFFMatric Number,Full Name\r\nCSC2021001,Adaeze Okafor\r\n\r\nCSC2021002,Bello Musa\r\n",
    );
    expect(result.rows).toHaveLength(2);
    expect(result.totalDataRows).toBe(2);
  });

  it("handles semicolon-delimited Excel exports", () => {
    const result = parseRosterCsv(
      "Matric Number;Full Name\nCSC2021001;Adaeze Okafor\n",
    );
    expect(result.rows).toEqual([student("CSC2021001", "Adaeze Okafor")]);
  });

  it("normalizes matric numbers for matching but keeps the written form", () => {
    const result = parseRosterCsv(
      "Matric Number,Full Name\ncsc 2021/001,Adaeze Okafor\n",
    );
    expect(result.rows[0].matricNumber).toBe("csc 2021/001");
    expect(result.rows[0].normalizedMatricNumber).toBe("CSC2021/001");
  });

  it("collapses extra whitespace in names", () => {
    const result = parseRosterCsv(
      "Matric Number,Full Name\nCSC2021001,  Adaeze   Chiamaka  Okafor \n",
    );
    expect(result.rows[0].fullName).toBe("Adaeze Chiamaka Okafor");
  });
});

describe("parseRosterCsv duplicates and invalid rows", () => {
  it("keeps the first of duplicate normalized matrics and reports conflicts", () => {
    const result = parseRosterCsv(
      [
        "Matric Number,Full Name",
        "CSC2021001,Adaeze Okafor",
        "csc 2021 001,Adaeze Okafor",
        "CSC2021001,Adaeze Chiamaka Okafor",
        "CSC2021002,Bello Musa",
      ].join("\n"),
    );
    expect(result.rows).toHaveLength(2);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].normalizedMatricNumber).toBe("CSC2021001");
    expect(result.duplicates[0].kept.lineNumber).toBe(2);
    expect(result.duplicates[0].duplicates.map((row) => row.lineNumber)).toEqual([3, 4]);
    expect(result.duplicates[0].nameConflict).toBe(true);
  });

  it("reports missing and invalid rows with line numbers", () => {
    const result = parseRosterCsv(
      [
        "Matric Number,Full Name",
        ",No Matric",
        "CSC2021002,",
        "AB,Too Short Matric",
        "CSC2021004,Valid Student",
      ].join("\n"),
    );
    expect(result.rows).toEqual([student("CSC2021004", "Valid Student")]);
    expect(result.invalid.map((row) => row.lineNumber)).toEqual([2, 3, 4]);
    expect(result.invalid[0].reason).toMatch(/Missing matric/);
    expect(result.invalid[1].reason).toMatch(/Missing student name/);
    expect(result.totalDataRows).toBe(4);
  });

  it("enforces the roster size cap", () => {
    const lines = ["Matric Number,Full Name"];
    for (let i = 0; i < MAX_ROSTER_STUDENTS + 1; i += 1) {
      lines.push(`CSC${2021000 + i},Student ${i}`);
    }
    expect(() => parseRosterCsv(lines.join("\n"))).toThrow(/at most 2,000/);
  });
});

describe("diffRoster", () => {
  it("reports added, removed, renamed and unchanged", () => {
    const existing = [
      student("CSC2021001", "Adaeze Okafor"),
      student("CSC2021002", "Bello Musa"),
      student("CSC2021003", "Chidi Eze"),
    ];
    const incoming = [
      student("CSC2021001", "Adaeze Okafor"),
      student("CSC2021002", "Bello A. Musa"),
      student("CSC2021004", "Damilola Adeyemi"),
    ];
    const diff = diffRoster(existing, incoming);
    expect(diff.added).toEqual([student("CSC2021004", "Damilola Adeyemi")]);
    expect(diff.removed).toEqual([student("CSC2021003", "Chidi Eze")]);
    expect(diff.renamed).toEqual([
      {
        matricNumber: "CSC2021002",
        normalizedMatricNumber: "CSC2021002",
        previousName: "Bello Musa",
        newName: "Bello A. Musa",
      },
    ]);
    expect(diff.unchanged).toBe(1);
  });

  it("treats a case-only name change as unchanged", () => {
    const diff = diffRoster(
      [student("CSC2021001", "Adaeze Okafor")],
      [student("CSC2021001", "ADAEZE OKAFOR")],
    );
    expect(diff.renamed).toEqual([]);
    expect(diff.unchanged).toBe(1);
  });

  it("diffs against an empty roster as all-added", () => {
    const incoming = [student("CSC2021001", "Adaeze Okafor")];
    const diff = diffRoster([], incoming);
    expect(diff.added).toEqual(incoming);
    expect(diff.removed).toEqual([]);
  });
});
