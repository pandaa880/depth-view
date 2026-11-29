import type { ReactNode } from 'react';

import { cx } from './cx';
import { StableValue } from './StableValue';

export type MarketTone = 'neutral' | 'up' | 'down' | 'flat';

type MetricProps = {
  label: ReactNode;
  value: ReactNode;
  tone?: MarketTone;
  /** Reserved value width in characters; see `StableValue`. */
  valueChars?: number;
  className?: string;
};

export const Metric = ({
  label,
  value,
  tone = 'neutral',
  valueChars = 0,
  className,
}: MetricProps) => (
  <div
    className={cx('metric', className)}
    data-up={tone === 'up' || undefined}
    data-down={tone === 'down' || undefined}
    data-flat={tone === 'flat' || undefined}
  >
    <span className="metric-label">{label}</span>
    <StableValue minChars={valueChars} className="metric-value numeric">
      {value}
    </StableValue>
  </div>
);
