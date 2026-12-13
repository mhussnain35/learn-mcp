import { createRoot } from "react-dom/client";
import { Status, pkr, useWidget } from "./common";

interface Row { key: string; label: string; orders: number; units: number; revenue: number }
interface Result { groupBy: string; rows: Row[]; total: { revenue: number; units: number } }

function SalesChart() {
  const { isConnected, error, data } = useWidget<Result>("SalesChart");
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  const max = Math.max(1, ...data.rows.map((r) => r.revenue));
  return (
    <div>
      <h1>Sales by {data.groupBy}</h1>
      <div className="sub">{pkr(data.total.revenue)} and {data.total.units} units across these {data.rows.length} rows.</div>
      {data.rows.length === 0 ? (
        <div className="empty">No sales in that range.</div>
      ) : (
        <div role="list" aria-label={`Revenue by ${data.groupBy}`}>
          {data.rows.map((r) => (
            <div className="bar-row" role="listitem" key={r.key} title={`${r.orders} orders, ${r.units} units`}>
              <div className="bar-label">{r.label}</div>
              <div className="bar-track"><div className="bar" style={{ width: `${(r.revenue / max) * 100}%` }} /></div>
              <div className="bar-val">{pkr(r.revenue)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChart />);
