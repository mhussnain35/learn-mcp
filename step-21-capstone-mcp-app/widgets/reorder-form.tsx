import { createRoot } from "react-dom/client";
import { useMemo, useState } from "react";
import { Status, money, useWidget } from "./common";

interface Item { itemId: string; sku: string; name: string; supplierId: string; supplier: string; unitCost: number; onHand: number; reorderLevel: number; reorderQty: number; status: "ok" | "low" | "out" }
interface Options { items: Item[]; suppliers: Array<{ supplierId: string; name: string }>; threshold: number }
interface Created { poId: string; supplier: string; status: string; total: number; lines: Array<{ item: string; quantity: number; lineTotal: number }> }

function ReorderForm() {
  const { app, isConnected, error, data } = useWidget<Options>("ReorderForm");
  const [supplier, setSupplier] = useState("");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [created, setCreated] = useState<Created | null>(null);

  const items = useMemo(() => (data ? data.items.filter((i) => i.supplierId === supplier) : []), [data, supplier]);
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;

  const chosen = items.filter((i) => (qty[i.itemId] ?? 0) > 0);
  const total = chosen.reduce((t, i) => t + i.unitCost * (qty[i.itemId] ?? 0), 0);
  const pick = (id: string) => {
    setSupplier(id);
    // Pre-fill the usual reorder quantity for what is low or out.
    setQty(Object.fromEntries(data.items.filter((i) => i.supplierId === id && i.status !== "ok").map((i) => [i.itemId, i.reorderQty])));
  };

  async function submit() {
    if (!app || chosen.length === 0) return;
    setBusy(true);
    setFailure("");
    try {
      // The widget calls create_purchase_order through the host. The server
      // checks the caller's company and the supplier on this call, whatever the form showed.
      const res = await app.callServerTool({
        name: "create_purchase_order",
        arguments: { supplier_id: supplier, lines: chosen.map((i) => ({ item_id: i.itemId, quantity: qty[i.itemId] })) },
      });
      if (res.isError) throw new Error(res.content?.[0] && "text" in res.content[0] ? String(res.content[0].text) : "The order was refused.");
      const po = res.structuredContent as unknown as Created;
      setCreated(po);
      app.updateModelContext({ content: [{ type: "text", text: `The user created purchase order ${po.poId} to ${po.supplier}, total ${po.total}, status ${po.status}.` }] }).catch(() => {});
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div>
        <h1>Purchase order created</h1>
        <div className="ok">
          <strong>{created.poId}</strong> to {created.supplier}: {created.status.replace("_", " ")}
          <ul>{created.lines.map((l) => <li key={l.item}>{l.quantity} x {l.item}: {money(l.lineTotal)}</li>)}</ul>
          Total {money(created.total)}.{created.status === "pending_approval" ? " A manager must approve it." : ""}
        </div>
        <div className="row"><button onClick={() => { setCreated(null); setQty({}); setSupplier(""); }}>New order</button></div>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <h1>Reorder</h1>
      <label htmlFor="supplier">Supplier</label>
      <select id="supplier" value={supplier} onChange={(e) => pick(e.target.value)}>
        <option value="">Choose a supplier</option>
        {data.suppliers.map((s) => <option key={s.supplierId} value={s.supplierId}>{s.name}</option>)}
      </select>
      {supplier && (
        <div className="wrap">
          <table>
            <thead><tr><th>Item</th><th className="num">On hand</th><th className="num">Cost</th><th className="num">Order</th></tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.itemId}>
                  <td>{i.name}{i.status !== "ok" && <span className="badge">{i.status}</span>}</td>
                  <td className="num">{i.onHand}</td><td className="num">{money(i.unitCost)}</td>
                  <td className="num"><input aria-label={`Quantity of ${i.name}`} type="number" min={0} max={100000} value={qty[i.itemId] ?? 0} onChange={(e) => setQty({ ...qty, [i.itemId]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="row">
        <span className="sub" style={{ margin: 0 }}>Total {money(total)}. From {money(data.threshold)} a manager must approve.</span>
      </div>
      <div className="row">
        <button type="submit" className="primary" disabled={chosen.length === 0 || busy}>{busy ? "Creating…" : "Create purchase order"}</button>
      </div>
      {failure && <div className="err" role="alert">{failure}</div>}
    </form>
  );
}

createRoot(document.getElementById("root")!).render(<ReorderForm />);
