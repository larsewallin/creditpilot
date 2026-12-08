// The figures the approver saw when deciding an Action, saved with the decision (decision_snapshot).
const usd = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? "—" : `$${Math.round(Number(v)).toLocaleString("en-US")}`);
const pct = (v: unknown, scale = 1) => (v == null || !Number.isFinite(Number(v)) ? "—" : `${Math.round(Number(v) * scale)}%`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function DecisionSnapshot({ snapshot, policyVersion }: { snapshot: any; policyVersion?: number | null }) {
  if (!snapshot?.customer) return <span className="text-muted-foreground/50">Not recorded</span>;
  const c = snapshot.customer;
  const w = snapshot.last_7_days;
  const rows: [string, string][] = [
    ["Limit", usd(c.credit_limit)],
    ["Exposure", usd(c.exposure)],
    ["Limit in use", pct(c.utilization_pct)],
    ["Overdue", usd(c.overdue)],
    ["Overdue 60+ days", usd(c.overdue_over_60)],
    ["Score", c.score == null ? "—" : `${c.score}/100`],
    ["On time", pct(c.on_time_rate, Number(c.on_time_rate) <= 1 ? 100 : 1)],
    ["Payment trend", c.payment_trend ?? "—"],
  ];
  if (w) {
    rows.push(["Overdue change, 7 days", usd(w.overdue_change)]);
    rows.push(["New high/critical alerts, 7 days", String(w.alerts ?? 0)]);
  }
  return (
    <details>
      <summary className="cursor-pointer text-xs text-primary">Figures at decision</summary>
      <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[11px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="text-right tabular-nums">{v}</dd>
          </div>
        ))}
        {policyVersion != null && (
          <div className="contents">
            <dt className="text-muted-foreground">Credit Policy version</dt>
            <dd className="text-right tabular-nums">{policyVersion === 0 ? "starting policy" : `#${policyVersion}`}</dd>
          </div>
        )}
      </dl>
    </details>
  );
}
