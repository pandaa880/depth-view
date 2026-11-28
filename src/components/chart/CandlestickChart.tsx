import { useEffect, useRef, useState } from 'react';

import { useKlines } from '../../hooks/useKlines';
import type { KlineTimeframe } from '../../lib/indicators/klines';
import { createLightweightChart, type ChartAdapter } from './chartAdapter';
import {
  DEFAULT_PLOT_CLASS,
  chartFrameClass,
  chartPlotClass,
} from './chartFrame';
import { ChartHeader, formatChartSymbol } from './ChartHeader';
import { ChartStatusOverlay } from './ChartStatusOverlay';
import { TimeframeSelector } from './TimeframeSelector';

export interface CandlestickChartProps {
  symbol: string;
  /** Presentation only: extra classes for the outer section. */
  className?: string;
  /** Presentation only: replaces the default fixed plot-height classes. */
  plotClassName?: string;
}

export function CandlestickChart({
  symbol,
  className,
  plotClassName = DEFAULT_PLOT_CLASS,
}: CandlestickChartProps) {
  const [timeframe, setTimeframe] = useState<KlineTimeframe>('1m');
  const { candles, ema, status, updateKind, error, retry } = useKlines(
    symbol,
    timeframe,
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const adapterRef = useRef<ChartAdapter | null>(null);
  const fitPendingRef = useRef(true);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const adapter = createLightweightChart(container);
    adapterRef.current = adapter;

    return () => {
      adapterRef.current = null;
      adapter.destroy();
    };
  }, []);

  useEffect(() => {
    fitPendingRef.current = true;
  }, [symbol, timeframe]);

  useEffect(() => {
    const adapter = adapterRef.current;
    if (!adapter) return;

    const shouldFit = fitPendingRef.current && candles.length > 0;
    if (updateKind === 'update' && !shouldFit) {
      adapter.updateSnapshot({ candles, ema });
    } else {
      adapter.replaceSnapshot({ candles, ema }, { fitContent: shouldFit });
    }
    if (shouldFit) fitPendingRef.current = false;
  }, [candles, ema, updateKind]);

  const displaySymbol = formatChartSymbol(symbol);

  return (
    <section
      aria-label={`${displaySymbol} market chart`}
      className={chartFrameClass(className)}
    >
      <ChartHeader displaySymbol={displaySymbol}>
        <TimeframeSelector value={timeframe} onChange={setTimeframe} />
      </ChartHeader>

      <div className={chartPlotClass(plotClassName)}>
        <div
          ref={containerRef}
          role="img"
          aria-label={`${displaySymbol} ${timeframe} candlestick chart with a 20 period EMA`}
          className="absolute inset-0"
        />
        <ChartStatusOverlay status={status} error={error} onRetry={retry} />
      </div>
    </section>
  );
}
