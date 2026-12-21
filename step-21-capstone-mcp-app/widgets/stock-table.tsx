import { createRoot } from "react-dom/client";
import { Status, money, useWidget } from "./common";
import { StatusBadge } from "./parts";

interface Row { itemId: string; sku: string; name: string; supplier: string; unitCost: number; onHand: number; reorderLevel: number; status: "ok" | "low" | "out" }
interface Result { items: Row[]; matching: number; lowCount: number }

function StockTable() {
  const { isConnected, error, data } = useWidget<Result>("StockTable");
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  return (
    <div>
      <h1>Stock levels</h1>
      <div className="sub">{data.matching} item(s) match, {data.lowCount} at or below their reorder level overall. Showing {data.items.length}.</div>
      {data.items.length === 0 ? (
        <div className="empty">No items match.</div>
      ) : (
        <div className="wrap">
          <table>
            <thead><tr><th>SKU</th><th>Item</th><th>Supplier</th><th className="num">On hand</th><th className="num">Reorder at</th><th className="num">Cost</th><th>Status</th></tr></thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.itemId}>
                  <td>{r.sku}</td><td>{r.name}</td><td>{r.supplier}</td>
                  <td className="num">{r.onHand}</td><td className="num">{r.reorderLevel}</td><td className="num">{money(r.unitCost)}</td>
                  <td><StatusBadge status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StockTable />);
