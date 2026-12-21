import { createRoot } from "react-dom/client";
import { Status, useWidget } from "./common";

interface Plan {
  plan: string;
  planName: string;
  priceUsdPerMonth: number;
  period: string;
  resetsOn: string;
  calls: { used: number; limit: number };
  heavy: { used: number; limit: number };
  canUpgrade: boolean;
  note: string;
  /** Only on an upgrade_plan result: Stripe's own checkout page. */
  checkoutUrl?: string;
  checkoutPlan?: string;
}

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const percent = limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100));
  return (
    <div>
      <div className="sub">
        {label}: {limit === 0 ? "not included" : `${used} of ${limit}`}
      </div>
      <div className="bar-track" role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className="bar" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

function PlanCard() {
  const { app, isConnected, error, data } = useWidget<Plan>("PlanCard");
  if (!data) return <Status error={error} isConnected={isConnected} hasData={false} />;
  return (
    <div>
      <h1>
        {data.planName} plan{data.priceUsdPerMonth > 0 ? ` · US$${data.priceUsdPerMonth} a month` : ""}
      </h1>
      <div className="sub">
        {data.period} · counts start again on {data.resetsOn}
      </div>
      <Meter label="Tool calls" used={data.calls.used} limit={data.calls.limit} />
      <Meter label="Reports and imports" used={data.heavy.used} limit={data.heavy.limit} />
      <div className="sub">{data.note}</div>
      {/* No checkout in the widget: the button only asks the host to open Stripe's page in the browser. */}
      {data.checkoutUrl ? (
        <button type="button" onClick={() => app?.openLink({ url: data.checkoutUrl! })}>
          Open Stripe checkout for {data.checkoutPlan ?? "the new plan"} (opens outside the chat)
        </button>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PlanCard />);
