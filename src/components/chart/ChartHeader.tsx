import type { ReactNode } from 'react';

interface ChartHeaderProps {
  displaySymbol: string;
  /** Right-aligned controls, such as the timeframe selector. */
  children: ReactNode;
}

/** Formats `BTCUSDT` as `BTC/USDT`; other symbols are only upper-cased. */
export function formatChartSymbol(symbol: string): string {
  const upper = symbol.toUpperCase();
  return upper.endsWith('USDT') ? `${upper.slice(0, -4)}/USDT` : upper;
}

/** Symbol, indicator legend and controls shared by the chart and its fallback. */
export function ChartHeader({ displaySymbol, children }: ChartHeaderProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
      <div className="flex min-w-0 items-baseline gap-2.5">
        <h2 className="truncate text-sm font-semibold tracking-wide text-foreground">
          {displaySymbol}
        </h2>
        <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.18em] text-muted">
          <span
            aria-hidden="true"
            className="inline-block h-px w-4 bg-[rgba(240,185,11,0.72)]"
          />
          EMA 20
        </span>
      </div>
      {children}
    </header>
  );
}
