import { useEffect, useState } from "react";

const DOT: Record<string, string> = {
  operational: "#22c55e",
  degraded_performance: "var(--nd-warning)",
  partial_outage: "#f97316",
  major_outage: "#ef4444",
  under_maintenance: "var(--nd-accent)",
};
const OK = "operational";

export function ClaudeStatus() {
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = () =>
      fetch("https://status.claude.com/api/v2/summary.json")
        .then((r) => r.json())
        .then((d) => {
          const c = d.components?.find(
            (c: { name: string }) => c.name === "Claude Code",
          );
          if (alive && c) setStatus(c.status);
        })
        .catch(() => {});
    tick();
    const id = setInterval(tick, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (!status) return null;
  const down = status !== OK;
  const label = status.replace(/_/g, " ");
  return (
    <a
      href="https://status.claude.com"
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-2 nd-label !text-[var(--nd-secondary)] hover:!text-[var(--nd-display)] transition-colors"
    >
      <span
        className="inline-block size-2 rounded-full"
        style={{
          background: DOT[status] ?? "var(--nd-secondary)",
          boxShadow: down ? `0 0 6px ${DOT[status]}` : undefined,
        }}
      />
      Claude Code — {label}
    </a>
  );
}
