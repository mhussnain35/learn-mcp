import { pkr } from "./common";

/** Shared pieces of the dashboard widget library. Every widget uses the same tile, delta and bar so they look alike in any client. */

export function Delta({ percent, label }: { percent: number | null; label?: string }) {
  if (percent === null) return <span className="delta flat">{label ?? "no earlier period to compare"}</span>;
  const dir = percent > 0 ? "up" : percent < 0 ? "down" : "flat";
  const arrow = percent > 0 ? "▲" : percent < 0 ? "▼" : "■";
  return (
    <span className={`delta ${dir}`} aria-label={`${dir} ${Math.abs(percent)} percent${label ? ` ${label}` : ""}`}>
      {arrow} {Math.abs(percent)}% {label}
    </span>
  );
}

export function KpiTile({ title, value, note, children }: { title: string; value: string; note?: string; children?: React.ReactNode }) {
  return (
    <div className="tile">
      <div className="tile-title">{title}</div>
      <div className="tile-value">{value}</div>
      {note ? <div className="tile-note">{note}</div> : null}
      {children}
    </div>
  );
}

/** A row of vertical bars, one per label. Used for the trend. */
export function MiniBars({ rows }: { rows: Array<{ label: string; revenue: number }> }) {
  const max = Math.max(1, ...rows.map((r) => r.revenue));
  return (
    <div className="mini" role="list" aria-label="Revenue by month">
      {rows.map((r) => (
        <div className="mini-col" role="listitem" key={r.label} title={`${r.label}: ${pkr(r.revenue)}`}>
          <div className="mini-bar" style={{ height: `${Math.max(3, (r.revenue / max) * 100)}%` }} />
          <div className="mini-label">{r.label}</div>
        </div>
      ))}
    </div>
  );
}
