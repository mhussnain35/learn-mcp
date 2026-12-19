import { createRoot } from "react-dom/client";
import { Status, pkr, useWidget } from "./common";
import { Delta, KpiTile, MiniBars } from "./parts";

interface Kpis {
  period: { label: string; from: string | null; to: string | null; partial: boolean };
  revenue: number;
  orders: number;
  units: number;
  averageOrderValue: number;
  previous: { label: string; revenue: number; orders: number } | null;
  revenueChangePercent: number | null;
  topCustomer: { name: string; revenue: number } | null;
  topProduct: { name: string; revenue: number } | null;
  trend: Array<{ label: string; revenue: number }>;
  forecast: { basis: string; nextQuarterRevenue: number } | null;
  pendingImports: number;
  draft: { lines: number; units: number } | null;
}

function KpiCard() {
  const { isConnected, error, data } = useWidget<Kpis>("KpiCard");
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  return (
    <div>
      <h1>Sales KPIs: {data.period.label}</h1>
      <div className="sub">
        {data.period.partial ? "Not over yet, totals so far. " : ""}Amounts in PKR, before tax.
      </div>
      <div className="tiles">
        <KpiTile title="Revenue" value={pkr(data.revenue)}>
          <Delta percent={data.revenueChangePercent} label={data.previous ? `vs ${data.previous.label}` : undefined} />
        </KpiTile>
        <KpiTile title="Orders" value={String(data.orders)} note={`${data.units} units`} />
        <KpiTile title="Average order" value={pkr(data.averageOrderValue)} />
        <KpiTile title="Top customer" value={data.topCustomer?.name ?? "None"} note={data.topCustomer ? pkr(data.topCustomer.revenue) : undefined} />
        <KpiTile title="Top product" value={data.topProduct?.name ?? "None"} note={data.topProduct ? pkr(data.topProduct.revenue) : undefined} />
        <KpiTile
          title="Next-quarter run-rate"
          value={data.forecast ? pkr(data.forecast.nextQuarterRevenue) : "Not enough data"}
          note={data.forecast ? `${data.forecast.basis}. Arithmetic on past sales, not a prediction.` : undefined}
        />
      </div>
      {data.trend.length > 1 ? <MiniBars rows={data.trend} /> : null}
      <div className="row">
        <span className={data.pendingImports ? "badge" : "sub"}>{data.pendingImports} import{data.pendingImports === 1 ? "" : "s"} still running</span>
        <span className="sub">Your draft: {data.draft ? `${data.draft.lines} line(s), ${data.draft.units} unit(s)` : "empty"}</span>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<KpiCard />);
