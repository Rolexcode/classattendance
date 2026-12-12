import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw, Search, TriangleAlert, X } from "lucide-react";
import {
  describeFlags,
  fetchAllSessionAttendance,
  listSessionAttendance,
  type AttendanceListRow,
} from "../lib/attendance";
import { downloadCsv, safeFilePart } from "../lib/csv";

const PAGE_SIZE = 50;

type Props = {
  sessionId: string;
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

  // Wait a moment after typing before searching, and go back to page one.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
      setPage(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(async () => {
    setError("");
    try {
      const result = await listSessionAttendance(sessionId, { page, pageSize: PAGE_SIZE, search, flaggedOnly });
      setRows(result.rows);
      setTotal(result.total);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "We couldn't load this list.");
    } finally {
      setLoading(false);
    }
  }, [sessionId, page, search, flaggedOnly]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  // While attendance is open, refresh the list by itself every 15 seconds.
  useEffect(() => {
    if (status !== "Active") return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 15000);
    return () => window.clearInterval(timer);
  }, [status]);

  async function download() {
    setDownloading(true);
    try {
      const all = await fetchAllSessionAttendance(sessionId);
      const csvRows: unknown[][] = [
        ["Course", "Course title", "Date", "No.", "Student name", "Matric number", "Time checked in",
          "Distance from lecturer (m)", "GPS accuracy (m)", "Check", "Flag reason"],
        ...all.map((row, index) => [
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
        ]),
      ];
      downloadCsv(`${safeFilePart(courseCode)}_${safeFilePart(dateLabel)}_attendance.csv`, csvRows);
      notify(`Downloaded ${all.length} check-in${all.length === 1 ? "" : "s"}`);
    } catch (downloadError) {
      notify(downloadError instanceof Error ? downloadError.message : "The list could not be downloaded.");
    } finally {
      setDownloading(false);
    }
  }

  const firstShown = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const lastShown = Math.min(total, (page + 1) * PAGE_SIZE);
  const hasNext = (page + 1) * PAGE_SIZE < total;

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
          <strong>{total}</strong> checked in{expectedStudents > 0 ? ` of about ${expectedStudents} expected` : ""}
          {status === "Active" ? " · updates every 15 seconds" : ""}
        </p>
        <p className="flag-explainer">
          Distance is measured from where you activated the session. A flagged check-in was still recorded;
          the reason is shown under it (for example the same GPS reading as another student, a location that
          looks typed in, or a matric number that someone else also tried). It is a prompt to check, not proof.
        </p>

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
          <label className="flag-filter">
            <input type="checkbox" checked={flaggedOnly} onChange={(event) => { setFlaggedOnly(event.target.checked); setPage(0); }} />
            Flagged only
          </label>
          <button type="button" className="outline-button" onClick={() => setTick((value) => value + 1)}>
            <RefreshCw size={14} /> Refresh
          </button>
          <button type="button" className="primary-button" disabled={downloading || total === 0} onClick={() => void download()}>
            <Download size={14} /> {downloading ? "Preparing..." : "Download list"}
          </button>
        </div>

        {error && <p role="alert" style={{ color: "#b42318", fontSize: 12 }}>{error}</p>}

        <div className="course-table-wrap">
          <table>
            <thead>
              <tr><th>NO.</th><th>STUDENT</th><th>MATRIC NUMBER</th><th>TIME</th><th>DISTANCE</th><th>CHECK</th></tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.id}>
                  <td>{page * PAGE_SIZE + index + 1}</td>
                  <td><strong>{row.student_name}</strong></td>
                  <td>{row.matric_number}</td>
                  <td>{new Date(row.submitted_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</td>
                  <td>
                    {row.distance_from_lecturer_m === null ? "—" : `${Math.round(row.distance_from_lecturer_m)}m`}
                    {row.student_accuracy_m !== null && <small className="row-subtle">±{Math.round(row.student_accuracy_m)}m GPS</small>}
                  </td>
                  <td>
                    {row.verification_status === "flagged"
                      ? <span className="flag-badge" title={describeFlags(row.flag_reasons)}><TriangleAlert size={12} /> Flagged</span>
                      : <span className="row-ok">OK</span>}
                    {row.verification_status === "flagged" && <small className="row-subtle">{describeFlags(row.flag_reasons)}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!loading && rows.length === 0 && !error && (
          <p style={{ textAlign: "center", color: "#98a3b2", fontSize: 12, padding: "26px 0" }}>
            {flaggedOnly ? "No flagged check-ins." : search ? "No one matches that search." : "No one has checked in yet."}
          </p>
        )}
        {loading && <p style={{ textAlign: "center", color: "#98a3b2", fontSize: 12, padding: "26px 0" }}>Loading...</p>}

        {total > PAGE_SIZE && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 14 }}>
            <span style={{ fontSize: 11, color: "#8a95a6" }}>Showing {firstShown} to {lastShown} of {total}</span>
            <span style={{ display: "flex", gap: 8 }}>
              <button type="button" className="outline-button" disabled={page === 0} onClick={() => setPage((value) => value - 1)}>Previous</button>
              <button type="button" className="outline-button" disabled={!hasNext} onClick={() => setPage((value) => value + 1)}>Next</button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
