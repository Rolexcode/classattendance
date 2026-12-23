import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, ListChecks, Trash2, TriangleAlert, Upload, X } from "lucide-react";
import {
  deleteCourseRoster,
  fetchCourseAttendanceStats,
  fetchCourseRoster,
  mergeCourseRoster,
  replaceCourseRoster,
  type CourseRoster,
} from "../lib/roster";
import {
  diffRoster,
  parseRosterCsv,
  type RosterCsvParseResult,
  type RosterDiff,
} from "../lib/rosterCsv";
import { rosterExportRows, type StudentAttendanceStat } from "../lib/rosterMatch";
import { downloadCsv, safeFilePart } from "../lib/csv";

type Props = {
  courseId: string;
  courseCode: string;
  /** Owner gets upload/replace/merge/delete/export; a delegate (HOC)
   *  gets a read-only view. The server enforces the same rule. */
  isOwner: boolean;
  notify: (message: string) => void;
};

type Preview = {
  filename: string;
  result: RosterCsvParseResult;
  diff: RosterDiff;
};

const PREVIEW_LIST_LIMIT = 20;
const TABLE_LIMIT = 200;

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatPercent(percent: number | null): string {
  if (percent === null) return "—";
  return `${Math.round(percent * 10) / 10}%`;
}

/**
 * Optional class list for one course. The lecturer uploads a CSV, reviews
 * a preview (valid / duplicate / invalid rows and the diff against the
 * current list), then confirms a replace or a merge. Attendance sessions
 * then show present / absent / unknown against this list; check-in itself
 * is never blocked by it.
 */
export default function RosterPanel({ courseId, courseCode, isOwner, notify }: Props) {
  const [roster, setRoster] = useState<CourseRoster | null>(null);
  const [stats, setStats] = useState<StudentAttendanceStat[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const loaded = await fetchCourseRoster(courseId);
      setRoster(loaded);
      if (loaded.students.length > 0) {
        try {
          setStats(await fetchCourseAttendanceStats(courseId, loaded.students));
        } catch {
          // Percentages are an extra; the class list itself still shows.
          setStats(null);
        }
      } else {
        setStats(null);
      }
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : "The class list could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, [courseId]);

  useEffect(() => {
    setPreview(null);
    setSearch("");
    void load();
  }, [load]);

  const students = roster?.students ?? [];
  const hasRoster = students.length > 0;
  const heldSessions = stats?.[0]?.heldSessions ?? null;

  const visibleStats = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all =
      stats ??
      students.map((student) => ({
        student,
        presentSessions: 0,
        heldSessions: 0,
        percent: null,
      }));
    if (!term) return all;
    return all.filter(
      (stat) =>
        stat.student.fullName.toLowerCase().includes(term) ||
        stat.student.normalizedMatricNumber.toLowerCase().includes(term),
    );
  }, [stats, students, search]);

  async function onFileChosen(file: File) {
    try {
      const text = await file.text();
      const result = parseRosterCsv(text);
      setPreview({
        filename: file.name,
        result,
        diff: diffRoster(students, result.rows),
      });
    } catch (error) {
      setPreview(null);
      notify(error instanceof Error ? error.message : "That file could not be read.");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function confirmSave(mode: "replace" | "merge") {
    if (!preview) return;
    setBusy(true);
    try {
      const save = mode === "replace" ? replaceCourseRoster : mergeCourseRoster;
      const result = await save({
        courseId,
        students: preview.result.rows,
        sourceFilename: preview.filename,
      });
      setPreview(null);
      notify(
        mode === "replace"
          ? `Class list saved: ${result.roster.student_count} students.`
          : `Class list updated: ${result.roster.student_count} students.`,
      );
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "The class list could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (
      !window.confirm(
        `Delete the class list for ${courseCode}? Attendance records are not ` +
          "affected, but sessions will no longer show absent or unknown students.",
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await deleteCourseRoster(courseId);
      setPreview(null);
      notify("Class list deleted.");
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : "The class list could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  function exportCsv() {
    if (!stats) return;
    downloadCsv(
      `${safeFilePart(courseCode)}_class-list_attendance.csv`,
      rosterExportRows(stats, courseCode),
    );
    notify(`Downloaded attendance for ${stats.length} students`);
  }

  return (
    <section className="panel roster-panel">
      <div className="panel-heading">
        <div>
          <div className="section-kicker">CLASS LIST (OPTIONAL)</div>
          <h2>Class list for {courseCode}</h2>
        </div>
        <span className="verified-label"><ListChecks size={15} /> Never blocks check-in</span>
      </div>
      <p className="field-hint">
        Upload your class list as a CSV and each attendance session will show who
        is present, who is absent, and any check-in whose matric number is not on
        the list. Students check in exactly as before — an unknown matric is
        flagged for you, never turned away.
        {!isOwner && " Only your lecturer can upload or change this list."}
      </p>

      {loading ? (
        <p className="field-hint">Loading class list…</p>
      ) : loadError ? (
        <div className="workspace-load-error" role="alert">
          <span>{loadError}</span>
          <button className="outline-button" onClick={() => void load()}>Try again</button>
        </div>
      ) : (
        <>
          {hasRoster ? (
            <p className="field-hint">
              <strong>{students.length}</strong> students on the list
              {roster?.roster?.source_filename
                ? ` · from ${roster.roster.source_filename}`
                : ""}
              {roster?.roster?.uploaded_at
                ? ` · uploaded ${formatDate(roster.roster.uploaded_at)}`
                : ""}
              {heldSessions !== null
                ? ` · ${heldSessions} session${heldSessions === 1 ? "" : "s"} held so far`
                : ""}
              .
            </p>
          ) : (
            <p className="field-hint">
              {isOwner
                ? "No class list yet. Your CSV needs two columns — matric number and full name — for example a header row \"Matric Number, Full Name\" with one student per row."
                : "Your lecturer has not uploaded a class list for this course yet."}
            </p>
          )}

          {isOwner && (
            <div className="roster-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void onFileChosen(file);
                }}
              />
              <button
                type="button"
                className="outline-button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} /> {hasRoster ? "Upload a new CSV" : "Upload class list CSV"}
              </button>
              {hasRoster && stats && (
                <button type="button" className="outline-button" disabled={busy} onClick={exportCsv}>
                  <Download size={15} /> Export attendance %
                </button>
              )}
              {hasRoster && (
                <button
                  type="button"
                  className="outline-button roster-delete"
                  disabled={busy}
                  onClick={() => void confirmDelete()}
                >
                  <Trash2 size={15} /> Delete class list
                </button>
              )}
            </div>
          )}

          {isOwner && preview && (
            <div className="roster-preview" role="status">
              <div className="roster-preview-heading">
                <strong>Preview: {preview.filename}</strong>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Cancel upload"
                  disabled={busy}
                  onClick={() => setPreview(null)}
                >
                  <X size={16} />
                </button>
              </div>
              <p className="field-hint">
                <strong>{preview.result.rows.length}</strong> valid students
                {preview.result.duplicates.length > 0 &&
                  ` · ${preview.result.duplicates.length} duplicate matric${preview.result.duplicates.length === 1 ? "" : "s"} (first kept)`}
                {preview.result.invalid.length > 0 &&
                  ` · ${preview.result.invalid.length} invalid row${preview.result.invalid.length === 1 ? "" : "s"} (skipped)`}
                {!preview.result.headerDetected && " · no header row detected"}
                .
              </p>
              {hasRoster && (
                <p className="field-hint">
                  Compared with the current list:{" "}
                  <strong>{preview.diff.added.length}</strong> added,{" "}
                  <strong>{preview.diff.removed.length}</strong> removed (replace only),{" "}
                  <strong>{preview.diff.renamed.length}</strong> renamed,{" "}
                  <strong>{preview.diff.unchanged}</strong> unchanged.
                </p>
              )}

              {preview.result.duplicates.length > 0 && (
                <details className="roster-preview-details">
                  <summary>Duplicate matric numbers</summary>
                  <ul>
                    {preview.result.duplicates.slice(0, PREVIEW_LIST_LIMIT).map((duplicate) => (
                      <li key={duplicate.normalizedMatricNumber}>
                        {duplicate.kept.matricNumber} — kept "{duplicate.kept.fullName}"
                        (line {duplicate.kept.lineNumber}), skipped{" "}
                        {duplicate.duplicates
                          .map((row) => `"${row.fullName}" (line ${row.lineNumber})`)
                          .join(", ")}
                        {duplicate.nameConflict && (
                          <span className="flag-badge">
                            <TriangleAlert size={12} /> Names differ
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {preview.result.duplicates.length > PREVIEW_LIST_LIMIT && (
                    <p className="field-hint">
                      …and {preview.result.duplicates.length - PREVIEW_LIST_LIMIT} more.
                    </p>
                  )}
                </details>
              )}

              {preview.result.invalid.length > 0 && (
                <details className="roster-preview-details">
                  <summary>Invalid rows (will be skipped)</summary>
                  <ul>
                    {preview.result.invalid.slice(0, PREVIEW_LIST_LIMIT).map((row) => (
                      <li key={row.lineNumber}>
                        Line {row.lineNumber}: {row.reason}
                      </li>
                    ))}
                  </ul>
                  {preview.result.invalid.length > PREVIEW_LIST_LIMIT && (
                    <p className="field-hint">
                      …and {preview.result.invalid.length - PREVIEW_LIST_LIMIT} more.
                    </p>
                  )}
                </details>
              )}

              {hasRoster && preview.diff.renamed.length > 0 && (
                <details className="roster-preview-details">
                  <summary>Renamed students</summary>
                  <ul>
                    {preview.diff.renamed.slice(0, PREVIEW_LIST_LIMIT).map((row) => (
                      <li key={row.normalizedMatricNumber}>
                        {row.matricNumber}: "{row.previousName}" → "{row.newName}"
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {preview.result.rows.length === 0 ? (
                <p role="alert" className="roster-preview-error">
                  No valid students in that file, so there is nothing to save.
                  Fix the rows above and upload it again.
                </p>
              ) : (
                <div className="roster-actions">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy}
                    onClick={() => void confirmSave("replace")}
                  >
                    {busy
                      ? "Saving..."
                      : hasRoster
                        ? `Replace class list (${preview.result.rows.length} students)`
                        : `Save class list (${preview.result.rows.length} students)`}
                  </button>
                  {hasRoster && (
                    <button
                      type="button"
                      className="outline-button"
                      disabled={busy}
                      onClick={() => void confirmSave("merge")}
                    >
                      Merge into current list (keep everyone)
                    </button>
                  )}
                  <button
                    type="button"
                    className="outline-button"
                    disabled={busy}
                    onClick={() => setPreview(null)}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}

          {hasRoster && (
            <>
              <div className="toolbar" style={{ margin: "14px 0" }}>
                <div className="search-box">
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search name or matric number"
                    style={{ border: 0, height: "auto", padding: 0 }}
                  />
                </div>
              </div>
              <div className="course-table-wrap roster-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>STUDENT</th>
                      <th>MATRIC NUMBER</th>
                      <th>PRESENT</th>
                      <th>ATTENDANCE</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleStats.slice(0, TABLE_LIMIT).map((stat) => (
                      <tr key={stat.student.normalizedMatricNumber}>
                        <td><strong>{stat.student.fullName}</strong></td>
                        <td>{stat.student.matricNumber}</td>
                        <td>
                          {stats
                            ? `${stat.presentSessions} / ${stat.heldSessions}`
                            : "—"}
                        </td>
                        <td>{stats ? formatPercent(stat.percent) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {visibleStats.length > TABLE_LIMIT && (
                <p className="field-hint">
                  Showing the first {TABLE_LIMIT} of {visibleStats.length} students.
                  Search to narrow the list{isOwner ? ", or export the CSV for everyone" : ""}.
                </p>
              )}
              {visibleStats.length === 0 && (
                <p className="field-hint">No student matches that search.</p>
              )}
              {!stats && (
                <p className="field-hint">
                  Attendance percentages could not be loaded just now; the class
                  list itself is up to date.
                </p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
