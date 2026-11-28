// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ChartFallback } from './ChartFallback';
import { formatChartSymbol } from './ChartHeader';

afterEach(cleanup);

describe('formatChartSymbol', () => {
  it('splits USDT pairs with a slash', () => {
    expect(formatChartSymbol('btcusdt')).toBe('BTC/USDT');
  });

  it('upper-cases symbols without a USDT quote', () => {
    expect(formatChartSymbol('ethbtc')).toBe('ETHBTC');
  });
});

describe('ChartFallback', () => {
  it('renders the chart header for the symbol', () => {
    render(<ChartFallback symbol="BTCUSDT" />);

    expect(screen.getByRole('heading', { name: 'BTC/USDT' })).toBeTruthy();
    expect(screen.getByText('EMA 20')).toBeTruthy();
  });

  it('keeps the placeholder timeframe controls out of the accessibility tree', () => {
    render(<ChartFallback symbol="BTCUSDT" />);

    expect(screen.queryByRole('group', { name: 'Chart timeframe' })).toBeNull();
  });
});
