// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Metric } from './Metric';
import { StableValue } from './StableValue';

afterEach(cleanup);

describe('StableValue', () => {
  it('reserves the requested width in characters', () => {
    render(<StableValue minChars={10}>1,234.56</StableValue>);

    const slot = screen.getByText('1,234.56');
    expect(slot.style.minWidth).toBe('10ch');
    expect(slot.classList.contains('stable-value')).toBe(true);
  });
});

describe('Metric', () => {
  it('reserves the value width when valueChars is set', () => {
    render(<Metric label="24h high" value="76,000.00" valueChars={10} />);

    expect(screen.getByText('76,000.00').style.minWidth).toBe('10ch');
  });

  it('reserves no width by default', () => {
    render(<Metric label="Volume" value="1.23B" />);

    expect(screen.getByText('1.23B').style.minWidth).toBe('0ch');
  });
});
