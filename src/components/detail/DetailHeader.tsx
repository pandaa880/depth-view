import { useMarketStats } from '../../hooks/useMarketStats';
import { BackLink } from './BackLink';
import { ConnectionDetails } from '../status/ConnectionDetails';
import { Metric } from '../ui/Metric';
import { StableValue } from '../ui/StableValue';

// typical widest values, e.g. `76,000.00` / `0.00001234`, `▲ +12.34%`, `1.23B`
const PRICE_CHARS = 10;
const CHANGE_CHARS = 9;
const VOLUME_CHARS = 6;

type DetailHeaderProps = {
  symbol: string;
  baseAsset: string;
};

export function DetailHeader({ symbol, baseAsset }: DetailHeaderProps) {
  const stats = useMarketStats(symbol);

  return (
    <header className="detail-header">
      <div className="detail-header-inner">
        <BackLink />

        <h1 className="detail-pair">
          {baseAsset}
          <span className="ticker-quote">/USDT</span>
        </h1>

        <div className="detail-price" aria-label="Last price">
          <StableValue
            minChars={PRICE_CHARS}
            className="detail-price-value numeric"
          >
            {stats.lastPrice}
          </StableValue>
          <span
            className="detail-change numeric"
            data-up={stats.changeTone === 'up' || undefined}
            data-down={stats.changeTone === 'down' || undefined}
            data-flat={stats.changeTone === 'flat' || undefined}
            aria-label="24 hour change"
          >
            <StableValue minChars={CHANGE_CHARS}>
              {stats.changeArrow && (
                <span aria-hidden="true">{stats.changeArrow} </span>
              )}
              {stats.changeText}
            </StableValue>
          </span>
        </div>

        <div className="detail-stats">
          <Metric
            label="24h high"
            value={stats.high}
            valueChars={PRICE_CHARS}
          />
          <Metric label="24h low" value={stats.low} valueChars={PRICE_CHARS} />
          <Metric
            label="24h volume"
            value={stats.quoteVolume}
            valueChars={VOLUME_CHARS}
          />
        </div>

        <ConnectionDetails className="detail-connection" />
      </div>
    </header>
  );
}
