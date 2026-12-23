import {
  isValidMatric,
  isValidStudentName,
  normalizeMatric,
} from "./matric";

/**
 * Pure CSV parsing for the optional class roster upload.
 *
 * A lecturer exports a class list from wherever they keep it (a spreadsheet,
 * a departmental list) and uploads the CSV. The parser is deliberately
 * forgiving about the file's shape — header synonyms, quoted fields, CRLF,
 * a UTF-8 BOM from Excel, semicolon/tab delimiters from some Excel locales,
 * extra columns — and strict about the data: every row it returns is a
 * valid, de-duplicated student, and everything it rejected is reported
 * with a line number so the lecturer can fix the file.
 *
 * Nothing here touches the network or the database; the preview the
 * lecturer confirms is built from these results, and the manage-roster
 * Edge Function re-validates everything server-side before saving.
 */

/** Hard cap on roster size, enforced again in the Edge Function and SQL. */
export const MAX_ROSTER_STUDENTS = 2000;

export type RosterStudentInput = {
  /** Matric number as written in the file (trimmed). */
  matricNumber: string;
  /** Matching key: see normalizeMatric. */
  normalizedMatricNumber: string;
  fullName: string;
};

export type RosterCsvDuplicate = {
  normalizedMatricNumber: string;
  /** The row that was kept (the first occurrence). */
  kept: RosterStudentInput & { lineNumber: number };
  /** Later rows with the same normalized matric, in file order. */
  duplicates: (RosterStudentInput & { lineNumber: number })[];
  /** True when a duplicate row spells the name differently from the kept row. */
  nameConflict: boolean;
};

export type RosterCsvInvalidRow = {
  lineNumber: number;
  reason: string;
};

export type RosterCsvParseResult = {
  /** Valid, de-duplicated students, in file order. */
  rows: RosterStudentInput[];
  duplicates: RosterCsvDuplicate[];
  invalid: RosterCsvInvalidRow[];
  /** Data rows seen (valid + duplicates + invalid), excluding any header. */
  totalDataRows: number;
  headerDetected: boolean;
};

// Header synonyms, compared after lowercasing and stripping every
// non-alphanumeric character ("Matric No." -> "matricno").
const MATRIC_HEADERS = new Set([
  "matric",
  "matricnumber",
  "matricno",
  "matriculationnumber",
  "matriculationno",
  "regno",
  "regnumber",
  "registrationnumber",
  "registrationno",
  "studentid",
  "studentnumber",
  "studentno",
  "idnumber",
]);

const NAME_HEADERS = new Set([
  "name",
  "fullname",
  "studentname",
  "student",
  "nameofstudent",
  "surnameandfirstname",
  "surnamefirstname",
  "firstnameandsurname",
]);

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isMatricHeader(value: string): boolean {
  const header = normalizeHeader(value);
  return (
    MATRIC_HEADERS.has(header) ||
    header.includes("matric") ||
    header.includes("registration")
  );
}

function isNameHeader(value: string): boolean {
  const header = normalizeHeader(value);
  return NAME_HEADERS.has(header) || header.endsWith("name");
}

type CsvRecord = { fields: string[]; lineNumber: number };

/**
 * Splits CSV text into records. Handles quoted fields (including commas,
 * quotes escaped as "", and newlines inside quotes), CRLF/CR/LF line
 * endings, and a leading UTF-8 BOM. Each record carries the 1-based line
 * number it started on, for error reporting.
 */
function splitCsvRecords(text: string, delimiter: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  let lineNumber = 1;
  let recordStartLine = 1;
  let recordHasContent = false;

  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;

  const endField = () => {
    fields.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    records.push({ fields, lineNumber: recordStartLine });
    fields = [];
    recordHasContent = false;
  };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === "\n") lineNumber += 1;
        field += char;
      }
      continue;
    }
    if (char === '"' && field.trim() === "") {
      // Opening quote at the start of a field (allow leading spaces).
      field = "";
      inQuotes = true;
      recordHasContent = true;
    } else if (char === delimiter) {
      endField();
      recordHasContent = true;
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      lineNumber += 1;
      if (recordHasContent || fields.length > 0 || field.trim() !== "") {
        endRecord();
      } else {
        fields = [];
        field = "";
      }
      recordStartLine = lineNumber;
    } else {
      field += char;
      if (char.trim() !== "") recordHasContent = true;
    }
  }
  if (recordHasContent || fields.length > 0 || field.trim() !== "") {
    endRecord();
  }
  return records;
}

/**
 * Picks the delimiter from the first non-empty line: whichever of comma,
 * semicolon or tab appears most often outside quotes. Excel in some
 * locales exports semicolon CSV; a plain comma file is unaffected.
 */
function detectDelimiter(text: string): string {
  const firstLine = text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .find((line) => line.trim() !== "");
  if (!firstLine) return ",";
  let best = ",";
  let bestCount = 0;
  for (const candidate of [",", ";", "\t"]) {
    let count = 0;
    let inQuotes = false;
    for (const char of firstLine) {
      if (char === '"') inQuotes = !inQuotes;
      else if (char === candidate && !inQuotes) count += 1;
    }
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

function cleanName(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

const DETECT_ERROR =
  "We couldn't tell which column is the matric number and which is the " +
  "student name. Add a header row like \"Matric Number, Full Name\" at the " +
  "top of the file, or use two columns in that order (matric number first, " +
  "then full name).";

/**
 * Parses roster CSV text into valid students plus a full report of
 * duplicates and invalid rows. Throws only when the file as a whole
 * cannot be used: empty, columns undetectable, or over the size cap.
 */
export function parseRosterCsv(text: string): RosterCsvParseResult {
  if (text.trim() === "") {
    throw new Error("That file is empty. Choose a CSV with one student per row.");
  }

  const records = splitCsvRecords(text, detectDelimiter(text)).filter(
    (record) => record.fields.some((field) => field.trim() !== ""),
  );
  if (records.length === 0) {
    throw new Error("That file is empty. Choose a CSV with one student per row.");
  }

  const first = records[0];
  const matricColumn = first.fields.findIndex(isMatricHeader);
  const nameColumn = first.fields.findIndex(
    (field, index) => index !== matricColumn && isNameHeader(field),
  );

  let headerDetected = false;
  let matricIndex = 0;
  let nameIndex = 1;
  let dataRecords = records;

  if (matricColumn >= 0 && nameColumn >= 0) {
    headerDetected = true;
    matricIndex = matricColumn;
    nameIndex = nameColumn;
    dataRecords = records.slice(1);
  } else if (matricColumn >= 0 || nameColumn >= 0) {
    // Half a header is worse than none: guessing the other column could
    // silently import the wrong data.
    throw new Error(DETECT_ERROR);
  } else {
    // No header: fall back to "matric number, full name" column order,
    // but only when the first row actually looks like that — a matric
    // containing a digit, and a name containing a letter. A name-first
    // file fails here with a clear message instead of importing garbage.
    const [firstMatric = "", firstName = ""] = first.fields;
    const looksLikeMatric = /\d/.test(firstMatric) && isValidMatric(firstMatric);
    const looksLikeName = /[A-Za-z]/.test(firstName) && isValidStudentName(firstName);
    if (first.fields.length < 2 || !looksLikeMatric || !looksLikeName) {
      throw new Error(DETECT_ERROR);
    }
  }

  if (dataRecords.length > MAX_ROSTER_STUDENTS) {
    throw new Error(
      `That file has ${dataRecords.length.toLocaleString()} rows. ` +
        `A class list can hold at most ${MAX_ROSTER_STUDENTS.toLocaleString()} students. ` +
        "Split the class or remove extra rows, then try again.",
    );
  }

  const rows: RosterStudentInput[] = [];
  const keptByNormalized = new Map<string, RosterStudentInput & { lineNumber: number }>();
  const duplicateByNormalized = new Map<string, RosterCsvDuplicate>();
  const invalid: RosterCsvInvalidRow[] = [];

  for (const record of dataRecords) {
    const matricNumber = (record.fields[matricIndex] ?? "").trim();
    const fullName = cleanName(record.fields[nameIndex] ?? "");

    if (matricNumber === "" && fullName === "") {
      invalid.push({ lineNumber: record.lineNumber, reason: "Row is empty." });
      continue;
    }
    if (matricNumber === "") {
      invalid.push({ lineNumber: record.lineNumber, reason: "Missing matric number." });
      continue;
    }
    if (!isValidMatric(matricNumber)) {
      invalid.push({
        lineNumber: record.lineNumber,
        reason: `Matric number "${matricNumber}" is not between 3 and 40 characters.`,
      });
      continue;
    }
    if (fullName === "") {
      invalid.push({ lineNumber: record.lineNumber, reason: "Missing student name." });
      continue;
    }
    if (!isValidStudentName(fullName)) {
      invalid.push({
        lineNumber: record.lineNumber,
        reason: `Student name "${fullName}" is not between 2 and 120 characters.`,
      });
      continue;
    }

    const student: RosterStudentInput & { lineNumber: number } = {
      matricNumber,
      normalizedMatricNumber: normalizeMatric(matricNumber),
      fullName,
      lineNumber: record.lineNumber,
    };

    const kept = keptByNormalized.get(student.normalizedMatricNumber);
    if (kept) {
      let duplicate = duplicateByNormalized.get(student.normalizedMatricNumber);
      if (!duplicate) {
        duplicate = {
          normalizedMatricNumber: student.normalizedMatricNumber,
          kept,
          duplicates: [],
          nameConflict: false,
        };
        duplicateByNormalized.set(student.normalizedMatricNumber, duplicate);
      }
      duplicate.duplicates.push(student);
      if (student.fullName.toLowerCase() !== kept.fullName.toLowerCase()) {
        duplicate.nameConflict = true;
      }
      continue;
    }

    keptByNormalized.set(student.normalizedMatricNumber, student);
    rows.push({
      matricNumber: student.matricNumber,
      normalizedMatricNumber: student.normalizedMatricNumber,
      fullName: student.fullName,
    });
  }

  return {
    rows,
    duplicates: [...duplicateByNormalized.values()],
    invalid,
    totalDataRows: dataRecords.length,
    headerDetected,
  };
}

export type RosterDiff = {
  /** In the upload, not on the current class list. */
  added: RosterStudentInput[];
  /** On the current class list, not in the upload. */
  removed: RosterStudentInput[];
  /** Same matric, different name spelling. */
  renamed: {
    matricNumber: string;
    normalizedMatricNumber: string;
    previousName: string;
    newName: string;
  }[];
  /** Same matric and same name. */
  unchanged: number;
};

/**
 * Compares an upload against the current class list for the preview.
 * "Removed" only takes effect on a replace; a merge keeps those students.
 */
export function diffRoster(
  existing: RosterStudentInput[],
  incoming: RosterStudentInput[],
): RosterDiff {
  const existingByNormalized = new Map(
    existing.map((student) => [student.normalizedMatricNumber, student]),
  );
  const incomingNormalized = new Set(
    incoming.map((student) => student.normalizedMatricNumber),
  );

  const added: RosterStudentInput[] = [];
  const renamed: RosterDiff["renamed"] = [];
  let unchanged = 0;

  for (const student of incoming) {
    const previous = existingByNormalized.get(student.normalizedMatricNumber);
    if (!previous) {
      added.push(student);
    } else if (previous.fullName.toLowerCase() !== student.fullName.toLowerCase()) {
      renamed.push({
        matricNumber: student.matricNumber,
        normalizedMatricNumber: student.normalizedMatricNumber,
        previousName: previous.fullName,
        newName: student.fullName,
      });
    } else {
      unchanged += 1;
    }
  }

  const removed = existing.filter(
    (student) => !incomingNormalized.has(student.normalizedMatricNumber),
  );

  return { added, removed, renamed, unchanged };
}
