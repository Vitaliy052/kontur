import type {Settings} from './settings.ts';

export const chartWindowDepth={min:20,max:500,initial:250} as const;

export function visibleChartDepth(settings?:Pick<Settings,'screenerChartDepth'|'watchlistChartDepth'>) {
  return settings?.screenerChartDepth??settings?.watchlistChartDepth??chartWindowDepth.initial;
}

export const profile:Settings = {
  exchanges:['binance','bybit'], turnover24h:'3000000',priceCap:'10',exceptions:['BTCUSDT','ETHUSDT'],chartDepth:200,
  screenerChartDepth:chartWindowDepth.initial,
  watchlistChartDepth:chartWindowDepth.initial,
  volume:{enabled:true,bars:20,minimum:'100000',multiplier:'20',method:'median',cooldownSec:300},
  price_fast:{enabled:true,windowSec:60,referenceAgeSec:5,percent:'3',cooldownSec:600},
  price_slow:{enabled:true,windowSec:1200,referenceAgeSec:15,percent:'10',cooldownSec:1800},
  drop_fast:{enabled:true,windowSec:60,referenceAgeSec:5,percent:'3',cooldownSec:600},
  drop_slow:{enabled:true,windowSec:1200,referenceAgeSec:15,percent:'10',cooldownSec:1800},
  oi:{enabled:true,windowSec:900,referenceAgeSec:90,maxAgeSec:90,basisSec:18000,percent:'4',minimum:'100000',multiplier:'0',cooldownSec:300},
  liq:{enabled:true,windowSec:180,minimum:'15000',oiPercent:'0.2',rangeSec:300,rangePercent:'2',cooldownSec:300},
  pump:{enabled:true,windowSec:3600,percent:'30',volumeMultiplier:'3',oiPercent:'3',minimum:'100000',
    recheckSec:60,trackingSec:3600,retracePercent:'30',cooldownSec:1800},
};
