import { createRoot } from "react-dom/client";
import { Status, money, useWidget } from "./common";
import { KpiTile } from "./parts";

interface Kpis {
  stockValue: number; items: number; lowCount: number; outCount: number; openOrders: number; openOrderValue: number;
  awaitingApproval: number; receivedUnits30d: number; soldUnits30d: number; suppliers: number;
  lowest: Array<{ itemId: string; name: string; onHand: number; reorderLevel: number }>;
}

function KpiCard() {
  const { isConnected, error, data } = useWidget<Kpis>("KpiCard");
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  return (
    <div>
      <h1>Stockroom today</h1>
      <div className="tiles">
        <KpiTile title="Stock value" value={money(data.stockValue)} note={`${data.items} items, ${data.suppliers} suppliers`} />
        <KpiTile title="Needs reordering" value={String(data.lowCount + data.outCount)} note={`${data.lowCount} low, ${data.outCount} out`} />
        <KpiTile title="Open orders" value={String(data.openOrders)} note={`${money(data.openOrderValue)}, ${data.awaitingApproval} waiting for a manager`} />
        <KpiTile title="Last 30 days" value={`${data.receivedUnits30d} in`} note={`${data.soldUnits30d} units sold`} />
      </div>
      {data.lowest.length > 0 && (
        <div className="wrap">
          <table>
            <thead><tr><th>Lowest items</th><th className="num">On hand</th><th className="num">Reorder at</th></tr></thead>
            <tbody>{data.lowest.map((l) => <tr key={l.itemId}><td>{l.name}</td><td className="num">{l.onHand}</td><td className="num">{l.reorderLevel}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<KpiCard />);
