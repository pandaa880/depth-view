import { ChartStatusOverlay } from './ChartStatusOverlay';
import {
  DEFAULT_PLOT_CLASS,
  chartFrameClass,
  chartPlotClass,
} from './chartFrame';

interface ChartFallbackProps {
  className?: string;
  plotClassName?: string;
}

const noop = () => {};

/** Placeholder shown while the chart chunk loads; matches the chart frame. */
export function ChartFallback({
  className,
  plotClassName = DEFAULT_PLOT_CLASS,
}: ChartFallbackProps) {
  return (
    <section
      aria-label="Market chart loading"
      className={chartFrameClass(className)}
    >
      <div className={chartPlotClass(plotClassName)}>
        <ChartStatusOverlay status="loading" error={null} onRetry={noop} />
      </div>
    </section>
  );
}
