/** Shared pieces of the screens. Every widget uses the same tile and badge so they look alike in any client. */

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

export function StatusBadge({ status }: { status: string }) {
  const label = status.replace("_", " ");
  return <span className={status === "ok" || status === "received" || status === "approved" ? "badge ok" : "badge"}>{label}</span>;
}
