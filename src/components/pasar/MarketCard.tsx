import { ArrowUpRight, ArrowDownRight, Minus } from "lucide-react";

export interface MarketCardProps {
  label: string;
  sublabel?: string;
  primary: string;
  secondary?: string;
  change: number;
  changePercent: number;
  direction: "up" | "down" | "flat";
}

function DirectionIcon({ dir, size = 14 }: { dir: "up" | "down" | "flat"; size?: number }) {
  if (dir === "up") return <ArrowUpRight size={size} strokeWidth={2.25} />;
  if (dir === "down") return <ArrowDownRight size={size} strokeWidth={2.25} />;
  return <Minus size={size} strokeWidth={2.25} />;
}

const colors = {
  up: {
    border: "border-t-2 border-t-emerald-700",
    text: "text-emerald-700",
  },
  down: {
    border: "border-t-2 border-t-secondary",
    text: "text-secondary",
  },
  flat: {
    border: "border-t-2 border-t-border-strong",
    text: "text-txt-muted",
  },
} as const;

export default function MarketCard({
  label,
  sublabel,
  primary,
  secondary,
  change,
  changePercent,
  direction,
}: MarketCardProps) {
  const c = colors[direction];
  const sign = changePercent >= 0 ? "+" : "";

  return (
    <div
      className={`rounded-none border border-border bg-surface-container-lowest transition-colors hover:bg-surface-container-low ${c.border}`}
    >
      <div className="px-4 py-4">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="min-w-0">
            <span className="block text-label-md font-bold uppercase tracking-[0.06em] text-on-surface leading-tight">
              {label}
            </span>
            {sublabel && (
              <span className="block text-[10px] text-txt-muted mt-0.5 leading-tight">
                {sublabel}
              </span>
            )}
          </div>
          <span className={`shrink-0 flex items-center justify-center ${c.text}`}>
            <DirectionIcon dir={direction} size={15} />
          </span>
        </div>

        <div className="text-title-lg font-mono font-bold text-on-surface leading-none tracking-tight tabular-nums">
          {primary}
        </div>

        {secondary && (
          <div className="text-label-sm font-mono text-txt-muted mt-1">{secondary}</div>
        )}

        <div className="mt-2.5 flex items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className={`font-bold ${c.text}`}>
            {sign}{changePercent.toFixed(2)}%
          </span>
          {change !== 0 && (
            <span className="text-txt-muted">
              ({change > 0 ? "+" : ""}
              {change >= 1000 || change <= -1000
                ? Math.round(change).toLocaleString("id-ID")
                : change.toFixed(2)})
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
