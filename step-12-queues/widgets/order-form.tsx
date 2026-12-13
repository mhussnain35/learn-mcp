import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Status, pkr, useWidget } from "./common";

interface Options { customers: Array<{ id: string; name: string; city: string }>; products: Array<{ id: string; name: string; price: number }> }
interface Created { orderId: string; orderDate: string; customer: string; total: number; items: Array<{ product: string; quantity: number; lineTotal: number }> }
interface Line { productId: string; quantity: number }

function OrderForm() {
  const { app, isConnected, error, data } = useWidget<Options>("OrderForm");
  const today = new Date().toISOString().slice(0, 10);
  const [customer, setCustomer] = useState("");
  const [date, setDate] = useState(today);
  const [lines, setLines] = useState<Line[]>([{ productId: "", quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [created, setCreated] = useState<Created | null>(null);

  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  const price = (id: string) => data.products.find((p) => p.id === id)?.price ?? 0;
  const total = lines.reduce((t, l) => t + price(l.productId) * l.quantity, 0);
  const valid = customer && lines.length > 0 && lines.every((l) => l.productId && l.quantity >= 1) && new Set(lines.map((l) => l.productId)).size === lines.length;
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function submit() {
    if (!app || !valid) return;
    setBusy(true);
    setFailure("");
    try {
      // The widget calls create_order through the host. The server checks the
      // caller's company on this call, whatever the form showed.
      const res = await app.callServerTool({
        name: "create_order",
        arguments: { customer_id: customer, order_date: date, items: lines.map((l) => ({ product_id: l.productId, quantity: l.quantity })) },
      });
      if (res.isError) throw new Error(res.content?.[0] && "text" in res.content[0] ? String(res.content[0].text) : "The order was refused.");
      const order = res.structuredContent as unknown as Created;
      setCreated(order);
      app.updateModelContext({ content: [{ type: "text", text: `The user created order ${order.orderId} for ${order.customer}, total PKR ${order.total}.` }] }).catch(() => {});
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div>
        <h1>Order created</h1>
        <div className="ok">
          <strong>{created.orderId}</strong> for {created.customer} on {created.orderDate}
          <ul>{created.items.map((i) => <li key={i.product}>{i.quantity} x {i.product}: {pkr(i.lineTotal)}</li>)}</ul>
          Total {pkr(created.total)} before tax.
        </div>
        <div className="row"><button onClick={() => { setCreated(null); setLines([{ productId: "", quantity: 1 }]); }}>New order</button></div>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <h1>New order</h1>
      <label htmlFor="customer">Customer</label>
      <select id="customer" value={customer} onChange={(e) => setCustomer(e.target.value)}>
        <option value="">Choose a customer</option>
        {data.customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.city})</option>)}
      </select>
      <label htmlFor="date">Order date</label>
      <input id="date" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
      <label>Items</label>
      {lines.map((l, i) => (
        <div className="line" key={i}>
          <select aria-label={`Product ${i + 1}`} value={l.productId} onChange={(e) => set(i, { productId: e.target.value })}>
            <option value="">Choose a product</option>
            {data.products.map((p) => <option key={p.id} value={p.id}>{p.name} ({pkr(p.price)})</option>)}
          </select>
          <input aria-label={`Quantity ${i + 1}`} type="number" min={1} max={1000} value={l.quantity} onChange={(e) => set(i, { quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} />
          <button type="button" onClick={() => setLines(lines.filter((_, j) => j !== i))} disabled={lines.length === 1} aria-label={`Remove line ${i + 1}`}>Remove</button>
        </div>
      ))}
      <div className="row">
        <button type="button" onClick={() => setLines([...lines, { productId: "", quantity: 1 }])} disabled={lines.length >= 20}>Add line</button>
        <span className="sub" style={{ margin: 0 }}>Total {pkr(total)} before tax</span>
      </div>
      <div className="row">
        <button type="submit" className="primary" disabled={!valid || busy}>{busy ? "Creating…" : "Create order"}</button>
        {!valid && lines.length > 1 && new Set(lines.map((l) => l.productId)).size !== lines.length && <span className="err">Each product can appear once.</span>}
      </div>
      {failure && <div className="err" role="alert">{failure}</div>}
    </form>
  );
}

createRoot(document.getElementById("root")!).render(<OrderForm />);
