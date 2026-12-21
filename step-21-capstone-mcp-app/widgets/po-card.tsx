import { createRoot } from "react-dom/client";
import { Status, money, useWidget } from "./common";
import { StatusBadge } from "./parts";

interface Po {
  poId: string; supplier: string; status: string; notes: string; createdAt: string; approvedAt: string | null; receivedAt: string | null;
  lines: Array<{ itemId: string; item: string; sku: string; quantity: number; unitCost: number; lineTotal: number }>; total: number;
}

const NEXT: Record<string, string> = {
  pending_approval: "Waiting for a manager to approve it.",
  approved: "Approved. Receive it when the goods arrive.",
  received: "Received into stock.",
  cancelled: "Cancelled.",
};

function PoCard() {
  const { isConnected, error, data } = useWidget<Po>("PoCard");
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  return (
    <div>
      <h1>{data.poId} <StatusBadge status={data.status} /></h1>
      <div className="sub">To {data.supplier}. Created {data.createdAt.slice(0, 10)}. {NEXT[data.status]}</div>
      <div className="wrap">
        <table>
          <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Cost</th><th className="num">Line</th></tr></thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.itemId}><td>{l.item}</td><td className="num">{l.quantity}</td><td className="num">{money(l.unitCost)}</td><td className="num">{money(l.lineTotal)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row"><strong>Total {money(data.total)}</strong></div>
      {data.notes ? <div className="sub">Note: {data.notes}</div> : null}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PoCard />);
