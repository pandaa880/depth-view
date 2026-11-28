import { ChartHeader, formatChartSymbol } from './ChartHeader';
import { ChartStatusOverlay } from './ChartStatusOverlay';
import {
  DEFAULT_PLOT_CLASS,
  chartFrameClass,
  chartPlotClass,
} from './chartFrame';
import { TimeframeSelector } from './TimeframeSelector';

interface ChartFallbackProps {
  symbol: string;
  className?: string;
  plotClassName?: string;
}

const noop = () => {};

/**
 * Placeholder shown while the chart chunk loads. It renders the same header
 * and plot box as the chart so the layout does not shift when it arrives.
 */
export function ChartFallback({
  symbol,
  className,
  plotClassName = DEFAULT_PLOT_CLASS,
}: ChartFallbackProps) {
  const displaySymbol = formatChartSymbol(symbol);

  return (
    <section
      aria-label={`${displaySymbol} market chart loading`}
      className={chartFrameClass(className)}
    >
      <ChartHeader displaySymbol={displaySymbol}>
        {/* Reserves the selector's size; hidden and unfocusable until loaded. */}
        <div aria-hidden="true" className="invisible">
          <TimeframeSelector value="1m" onChange={noop} />
        </div>
      </ChartHeader>
      <div className={chartPlotClass(plotClassName)}>
        <ChartStatusOverlay status="loading" error={null} onRetry={noop} />
      </div>
    </section>
  );
}
