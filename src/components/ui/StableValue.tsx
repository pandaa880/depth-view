import type { ReactNode } from 'react';

import { cx } from './cx';

type StableValueProps = {
  /** Width to reserve, in characters of this element's own font. */
  minChars: number;
  children: ReactNode;
  className?: string;
};

/**
 * Inline slot for a live value. Reserving the width of a typical value means
 * the placeholder and the loaded value take the same space, so data arriving
 * never re-wraps the surrounding layout at any viewport width.
 */
export const StableValue = ({
  minChars,
  children,
  className,
}: StableValueProps) => (
  <span
    className={cx('stable-value', className)}
    style={{ minWidth: `${minChars}ch` }}
  >
    {children}
  </span>
);
