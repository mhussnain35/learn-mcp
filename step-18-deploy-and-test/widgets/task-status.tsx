import { createRoot } from "react-dom/client";
import { Status, pkr, useWidget } from "./common";

interface Month { month: string; orders: number; units: number; revenue: number }
interface Report { year: number; totals: { orders: number; units: number; revenue: number }; byMonth: Month[]; topProducts: Array<{ name: string; units: number; revenue: number }> }
interface Task {
  runId: string;
  status: string;
  progressPercent?: number;
  progressMessage?: string | null;
  refusalReason?: string | null;
  report?: Report | null;
}

const LABEL: Record<string, string> = {
  queued: "Queued",
  running: "Working",
  input_required: "Needs your answer",
  awaiting_approval: "Waiting for approval",
  published: "Published",
  refused: "Stopped",
  expired: "Expired",
  cancelled: "Cancelled",
};

function TaskStatus() {
  const { isConnected, error, data } = useWidget<Task>("TaskStatus");
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  const percent = data.status === "published" ? 100 : (data.progressPercent ?? (data.status === "queued" ? 5 : 0));
  const max = Math.max(1, ...(data.report?.byMonth ?? []).map((m) => m.revenue));
  return (
    <div>
      <h1>Sales report task</h1>
      <div className="sub">
        {data.runId} · {LABEL[data.status] ?? data.status}
      </div>
      <div className="bar-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className="bar" style={{ width: `${percent}%` }} />
      </div>
      <div className="sub">{data.progressMessage ?? `${percent}%`}</div>
      {data.refusalReason ? <div className="err" role="alert">{data.refusalReason}</div> : null}
      {data.report ? (
        <div>
          <div className="sub">
            {data.report.totals.orders} orders, {data.report.totals.units} units, {pkr(data.report.totals.revenue)}
          </div>
          <div role="list" aria-label="Revenue by month">
            {data.report.byMonth.map((m) => (
              <div className="bar-row" role="listitem" key={m.month} title={`${m.orders} orders, ${m.units} units`}>
                <div className="bar-label">{m.month}</div>
                <div className="bar-track"><div className="bar" style={{ width: `${(m.revenue / max) * 100}%` }} /></div>
                <div className="bar-val">{pkr(m.revenue)}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatus />);
