import { lazy, Suspense } from 'react';

import { ChartFallback } from '../chart/ChartFallback';
import { OrderBook } from '../orderbook/OrderBook';
import { TradeTape } from '../trades/TradeTape';
import './detail.css';

const CandlestickChart = lazy(async () => {
  const { CandlestickChart: component } =
    await import('../chart/CandlestickChart');
  return { default: component };
});

/** Keyed by symbol so each navigation tears down its own subscriptions. */
export function DetailLayout({ symbol }: { symbol: string }) {
  return (
    <div className="detail-grid">
      <div className="detail-chart-cell">
        <Suspense
          fallback={
            <ChartFallback
              symbol={symbol}
              className="detail-chart"
              plotClassName="detail-chart-plot"
            />
          }
        >
          <CandlestickChart
            key={`chart-${symbol}`}
            symbol={symbol}
            className="detail-chart"
            plotClassName="detail-chart-plot"
          />
        </Suspense>
      </div>
      <div className="detail-side">
        <OrderBook key={`book-${symbol}`} symbol={symbol} />
        <TradeTape key={`tape-${symbol}`} symbol={symbol} />
      </div>
    </div>
  );
}
