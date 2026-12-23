import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, RefreshCw, Search, TriangleAlert, X } from "lucide-react";
import {
  describeFlags,
  fetchAllSessionAttendance,
  listSessionAttendance,
  type AttendanceListRow,
} from "../lib/attendance";
import { fetchCourseRoster } from "../lib/roster";
import type { RosterStudentInput } from "../lib/rosterCsv";
import { matchSessionAttendance } from "../lib/rosterMatch";
import { downloadCsv, safeFilePart } from "../lib/csv";

const PAGE_SIZE = 50;

type RosterTab = "present" | "absent" | "unknown";

type Props = {
  sessionId: string;
  courseId: string;
  /** Owner-only extras (absent-list download). Delegates see the same
   *  present/absent/unknown tabs read-only. */
  isOwner: boolean;
  courseCode: string;
  courseTitle: string;
  dateLabel: string;
  timeLabel: string;
  status: string;
  expectedStudents: number;
  onClose: () => void;
  notify: (message: string) => void;
};

export default function SessionAttendanceList({
  sessionId,
  courseId,
  isOwner,
  courseCode,
  courseTitle,
  dateLabel,
  timeLabel,
  status,
  expectedStudents,
  onClose,
  notify,
}: Props) {
  const [rows, setRows] = useState<AttendanceListRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [tick, setTick] = useState(0);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  // null = roster not loaded yet; [] = course has no class list, in which
  // case this component behaves exactly as it did before rosters existed.
  const [rosterStudents, setRosterStudents] = useState<RosterStudentInput[] | null>(null);
  const [allRows, setAllRows] = useState<AttendanceListRow[] | null>(null);
  const [tab, setTab] = useState<RosterTab>("present");

  const hasRoster = rosterStudents !== null && rosterStudents.length > 0;

  // Wait a moment after typing before searching, and go back to page one.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
      setPage(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    fetchCourseRoster(courseId)
      .then((roster) => {
        if (!cancelled) setRosterStudents(roster.students);
      })
      .catch(() => {
        // A roster load failure must never break the attendance list.
        if (!cancelled) setRosterStudents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  // In roster mode the full check-in list is fetched once per refresh tick;
  // searching/paging/filtering then happens locally without refetching.
  const loadedTickRef = useRef<string>("");

  const load = useCallback(async () => {
    if (hasRoster && loadedTickRef.current === `${sessionId}:${tick}`) return;
    setError("");
    try {
      if (hasRoster) {
        // Matching needs every check-in, not one server page.
        setAllRows(await fetchAllSessionAttendance(sessionId));
        loadedTickRef.current = `${sessionId}:${tick}`;
      } else {
        const result = await listSessionAttendance(sessionId, { page, pageSize: PAGE_SIZE, search, flaggedOnly });
        setRows(result.rows);
        setTotal(result.total);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "We couldn't load this list.");
    } finally {
      setLoading(false);
    }
  }, [sessionId, page, search, flaggedOnly, hasRoster, tick]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  // While attendance is open, refresh the list by itself every 15 seconds.
  useEffect(() => {
    if (status !== "Active") return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 15000);
    return () => window.clearInterval(timer);
  }, [status]);

  const match = useMemo(
    () =>
      hasRoster && allRows
        ? matchSessionAttendance(rosterStudents ?? [], allRows)
        : null,
    [hasRoster, rosterStudents, allRows],
  );

  const term = search.trim().toLowerCase();
  const matchesSearch = (...values: string[]) =>
    term === "" || values.some((value) => value.toLowerCase().includes(term));

  const visiblePresent = (match?.present ?? []).filter(
    (entry) =>
      matchesSearch(entry.student.fullName, entry.student.matricNumber, entry.checkIn.student_name) &&
      (!flaggedOnly || entry.checkIn.verification_status === "flagged"),
  );
  const visibleAbsent = (match?.absent ?? []).filter((student) =>
    matchesSearch(student.fullName, student.matricNumber),
  );
  const visibleUnknown = (match?.unknown ?? []).filter(
    (row) =>
      matchesSearch(row.student_name, row.matric_number) &&
      (!flaggedOnly || row.verification_status === "flagged"),
  );

  const rosterListLength =
    tab === "present"
      ? visiblePresent.length
      : tab === "absent"
        ? visibleAbsent.length
        : visibleUnknown.length;
  const listLength = hasRoster ? rosterListLength : total;
  const pageCount = Math.max(1, Math.ceil(listLength / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);

  async function download() {
    setDownloading(true);
    try {
      const all = hasRoster && allRows ? allRows : await fetchAllSessionAttendance(sessionId);
      const presentByNormalized = new Map(
        (match?.present ?? []).map((entry) => [
          entry.student.normalizedMatricNumber,
          entry,
        ]),
      );
      const csvRows: unknown[][] = [
        ["Course", "Course title", "Date", "No.", "Student name", "Matric number", "Time checked in",
          "Distance from lecturer (m)", "GPS accuracy (m)", "Check", "Flag reason",
          ...(hasRoster ? ["Class list", "Name on class list"] : [])],
        ...all.map((row, index) => {
          const entry = presentByNormalized.get(row.normalized_matric_number);
          return [
            courseCode,
            courseTitle,
            dateLabel,
            index + 1,
            row.student_name,
            row.matric_number,
            new Date(row.submitted_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
            row.distance_from_lecturer_m === null ? "" : Math.round(row.distance_from_lecturer_m),
            row.student_accuracy_m === null ? "" : Math.round(row.student_accuracy_m),
            row.verification_status === "flagged" ? "Flagged" : "OK",
            describeFlags(row.flag_reasons),
            ...(hasRoster
              ? [
                  entry
                    ? entry.nameMismatch
                      ? "On class list — name differs"
                      : "On class list"
                    : "Not on class list",
                  entry?.student.fullName ?? "",
                ]
              : []),
          ];
        }),
      ];
      downloadCsv(`${safeFilePart(courseCode)}_${safeFilePart(dateLabel)}_attendance.csv`, csvRows);
      notify(`Downloaded ${all.length} check-in${all.length === 1 ? "" : "s"}`);
    } catch (downloadError) {
      notify(downloadError instanceof Error ? downloadError.message : "The list could not be downloaded.");
    } finally {
      setDownloading(false);
    }
  }

  function downloadAbsent() {
    if (!match) return;
    const csvRows: unknown[][] = [
      ["Course", "Course title", "Date", "No.", "Student name", "Matric number", "Status"],
      ...match.absent.map((student, index) => [
        courseCode,
        courseTitle,
        dateLabel,
        index + 1,
        student.fullName,
        student.matricNumber,
        "Absent",
      ]),
    ];
    downloadCsv(`${safeFilePart(courseCode)}_${safeFilePart(dateLabel)}_absent.csv`, csvRows);
    notify(`Downloaded ${match.absent.length} absent student${match.absent.length === 1 ? "" : "s"}`);
  }

  const firstShown = listLength === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const lastShown = Math.min(listLength, (safePage + 1) * PAGE_SIZE);
  const hasNext = (safePage + 1) * PAGE_SIZE < listLength;
  const checkedInCount = hasRoster ? (allRows?.length ?? 0) : total;
  const rosterLoading = hasRoster && allRows === null && !error;

  function checkCell(row: AttendanceListRow, extra?: React.ReactNode) {
    return (
      <td>
        {row.verification_status === "flagged"
          ? <span className="flag-badge" title={describeFlags(row.flag_reasons)}><TriangleAlert size={12} /> Flagged</span>
          : <span className="row-ok">OK</span>}
        {row.verification_status === "flagged" && <small className="row-subtle">{describeFlags(row.flag_reasons)}</small>}
        {extra}
      </td>
    );
  }

  function distanceCell(row: AttendanceListRow) {
    return (
      <td>
        {row.distance_from_lecturer_m === null ? "—" : `${Math.round(row.distance_from_lecturer_m)}m`}
        {row.student_accuracy_m !== null && <small className="row-subtle">±{Math.round(row.student_accuracy_m)}m GPS</small>}
      </td>
    );
  }

  function checkInRow(
    row: AttendanceListRow,
    index: number,
    nameCell: React.ReactNode,
    checkExtra?: React.ReactNode,
  ) {
    return (
      <tr key={row.id}>
        <td>{safePage * PAGE_SIZE + index + 1}</td>
        <td>{nameCell}</td>
        <td>{row.matric_number}</td>
        <td>{new Date(row.submitted_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</td>
        {distanceCell(row)}
        {checkCell(row, checkExtra)}
      </tr>
    );
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal" style={{ width: "min(100%, 760px)" }}>
        <div className="modal-header">
          <div>
            <div className="section-kicker">ATTENDANCE LIST</div>
            <h2>{courseCode}</h2>
            <p>{courseTitle} · {dateLabel} · {timeLabel}</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close"><X size={19} /></button>
        </div>

        <p style={{ margin: "0 0 14px", fontSize: 13, color: "#36435b" }}>
          {hasRoster && match ? (
            <>
              <strong>{match.present.length}</strong> of {rosterStudents?.length} on the class list present
              {" · "}<strong>{match.absent.length}</strong> absent
              {match.unknown.length > 0 && <> · <strong>{match.unknown.length}</strong> not on class list</>}
            </>
          ) : (
            <>
              <strong>{total}</strong> checked in{expectedStudents > 0 ? ` of about ${expectedStudents} expected` : ""}
            </>
          )}
          {status === "Active" ? " · updates every 15 seconds" : ""}
        </p>
        <p className="flag-explainer">
          Distance is measured from where you activated the session. A flagged check-in was still recorded;
          the reason is shown under it (for example the same GPS reading as another student, a location that
          looks typed in, or a matric number that someone else also tried). It is a prompt to check, not proof.
          {hasRoster && " A check-in marked \"Not on class list\" was still recorded — the matric number simply is not on the uploaded class list."}
        </p>

        {hasRoster && match && (
          <div className="roster-tabs" role="tablist" aria-label="Class list match">
            {(
              [
                ["present", `Present (${match.present.length})`],
                ["absent", `Absent (${match.absent.length})`],
                ["unknown", `Unknown (${match.unknown.length})`],
              ] as [RosterTab, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                className={`roster-tab ${tab === value ? "active" : ""}`}
                onClick={() => { setTab(value); setPage(0); }}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="toolbar" style={{ margin: "0 0 14px", flexWrap: "wrap" }}>
          <div className="search-box">
            <Search size={16} />
            <input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search name or matric number"
              style={{ border: 0, height: "auto", padding: 0 }}
            />
          </div>
          {(!hasRoster || tab !== "absent") && (
            <label className="flag-filter">
              <input type="checkbox" checked={flaggedOnly} onChange={(event) => { setFlaggedOnly(event.target.checked); setPage(0); }} />
              Flagged only
            </label>
          )}
          <button type="button" className="outline-button" onClick={() => setTick((value) => value + 1)}>
            <RefreshCw size={14} /> Refresh
          </button>
          {hasRoster && tab === "absent" && isOwner ? (
            <button
              type="button"
              className="primary-button"
              disabled={!match || match.absent.length === 0}
              onClick={downloadAbsent}
            >
              <Download size={14} /> Download absent list
            </button>
          ) : (
            <button type="button" className="primary-button" disabled={downloading || checkedInCount === 0} onClick={() => void download()}>
              <Download size={14} /> {downloading ? "Preparing..." : "Download list"}
            </button>
          )}
        </div>

        {error && <p role="alert" style={{ color: "#b42318", fontSize: 12 }}>{error}</p>}

        <div className="course-table-wrap">
          <table>
            <thead>
              {hasRoster && tab === "absent" ? (
                <tr><th>NO.</th><th>STUDENT</th><th>MATRIC NUMBER</th><th>STATUS</th></tr>
              ) : (
                <tr><th>NO.</th><th>STUDENT</th><th>MATRIC NUMBER</th><th>TIME</th><th>DISTANCE</th><th>CHECK</th></tr>
              )}
            </thead>
            <tbody>
              {!hasRoster &&
                rows.map((row, index) =>
                  checkInRow(row, index, <strong>{row.student_name}</strong>),
                )}
              {hasRoster && tab === "present" &&
                visiblePresent
                  .slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)
                  .map((entry, index) =>
                    checkInRow(
                      entry.checkIn,
                      index,
                      <>
                        <strong>{entry.student.fullName}</strong>
                        {entry.nameMismatch && (
                          <small className="row-subtle">
                            Checked in as "{entry.checkIn.student_name}"
                          </small>
                        )}
                      </>,
                      entry.nameMismatch ? (
                        <small className="row-subtle">
                          <span className="flag-badge">
                            <TriangleAlert size={12} /> Name differs from class list
                          </span>
                        </small>
                      ) : undefined,
                    ),
                  )}
              {hasRoster && tab === "absent" &&
                visibleAbsent
                  .slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)
                  .map((student, index) => (
                    <tr key={student.normalizedMatricNumber}>
                      <td>{safePage * PAGE_SIZE + index + 1}</td>
                      <td><strong>{student.fullName}</strong></td>
                      <td>{student.matricNumber}</td>
                      <td><span className="row-subtle">Absent</span></td>
                    </tr>
                  ))}
              {hasRoster && tab === "unknown" &&
                visibleUnknown
                  .slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)
                  .map((row, index) =>
                    checkInRow(
                      row,
                      index,
                      <strong>{row.student_name}</strong>,
                      <small className="row-subtle">
                        <span className="flag-badge">
                          <TriangleAlert size={12} /> Not on class list
                        </span>
                      </small>,
                    ),
                  )}
            </tbody>
          </table>
        </div>

        {!loading && !rosterLoading && listLength === 0 && !error && (
          <p style={{ textAlign: "center", color: "#98a3b2", fontSize: 12, padding: "26px 0" }}>
            {hasRoster && tab === "absent"
              ? search
                ? "No absent student matches that search."
                : "Everyone on the class list is present."
              : hasRoster && tab === "unknown"
                ? search
                  ? "No unknown check-in matches that search."
                  : "Every check-in is on the class list."
                : flaggedOnly
                  ? "No flagged check-ins."
                  : search
                    ? "No one matches that search."
                    : "No one has checked in yet."}
          </p>
        )}
        {(loading || rosterLoading) && <p style={{ textAlign: "center", color: "#98a3b2", fontSize: 12, padding: "26px 0" }}>Loading...</p>}

        {listLength > PAGE_SIZE && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 14 }}>
            <span style={{ fontSize: 11, color: "#8a95a6" }}>Showing {firstShown} to {lastShown} of {listLength}</span>
            <span style={{ display: "flex", gap: 8 }}>
              <button type="button" className="outline-button" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>Previous</button>
              <button type="button" className="outline-button" disabled={!hasNext} onClick={() => setPage(safePage + 1)}>Next</button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
