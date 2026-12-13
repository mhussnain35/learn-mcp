import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Status, pkr, useWidget } from "./common";

interface Order { orderId: string; orderDate: string; customerId: string; customer: string; lines: number; units: number; total: number; large: boolean }
interface Result { orders: Order[]; nextCursor: string | null; matching: { orders: number; revenue: number } }

function OrdersTable() {
  const { app, isConnected, error, data, setData, input } = useWidget<Result>("OrdersTable");
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState("");

  async function more() {
    if (!app || !data?.nextCursor) return;
    setLoading(true);
    setFailure("");
    try {
      // The widget asks the server for the next page, same filters; the server
      // checks the caller's company again, like any other tool call.
      const res = await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor: data.nextCursor } });
      if (res.isError) throw new Error(res.content?.[0] && "text" in res.content[0] ? String(res.content[0].text) : "The server refused the request.");
      const next = res.structuredContent as unknown as Result;
      setData({ orders: [...data.orders, ...next.orders], nextCursor: next.nextCursor, matching: next.matching });
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  return (
    <div>
      <h1>Orders</h1>
      <div className="sub">{data.matching.orders} match, {pkr(data.matching.revenue)} in total. Showing {data.orders.length}.</div>
      {data.orders.length === 0 ? (
        <div className="empty">No orders match.</div>
      ) : (
        <div className="wrap">
          <table>
            <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th className="num">Lines</th><th className="num">Units</th><th className="num">Total</th></tr></thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.orderId}>
                  <td>{o.orderId}</td><td>{o.orderDate}</td>
                  <td>{o.customer}{o.large && <span className="badge">large</span>}</td>
                  <td className="num">{o.lines}</td><td className="num">{o.units}</td><td className="num">{pkr(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="row">
        {data.nextCursor && <button onClick={more} disabled={loading}>{loading ? "Loading…" : "Show more"}</button>}
        {failure && <span className="err" role="alert">{failure}</span>}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTable />);
