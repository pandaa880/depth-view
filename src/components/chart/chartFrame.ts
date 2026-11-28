import { cx } from '../ui/cx';

export const DEFAULT_PLOT_CLASS = 'h-[300px] sm:h-[400px]';

const FRAME_CLASS =
  'flex w-full min-w-0 flex-col overflow-hidden rounded-md border border-border bg-transparent';

const PLOT_CLASS = 'relative w-full overflow-hidden';

/** Outer section classes shared by the chart and its loading fallback. */
export function chartFrameClass(className?: string): string {
  return cx(FRAME_CLASS, className);
}

/** Plot area classes shared by the chart and its loading fallback. */
export function chartPlotClass(plotClassName: string): string {
  return cx(PLOT_CLASS, plotClassName);
}
