import {exchangeName} from '../../../../../packages/contracts/src/exchanges.ts';
import {instrumentSchema} from '../../../../../packages/contracts/src/market.ts';

export function CoinGlassLink({id,compact=false}:{id:string;compact?:boolean}) {
  if(!instrumentSchema.safeParse(id).success)return null;
  const venue=exchangeName(id),symbol=id.split(':')[2];
  const label=`Открыть ${symbol} · ${venue} в CoinGlass в новой вкладке`;
  return <a className="coinglass-link" aria-label={label} data-tooltip={label}
    href={'https://www.coinglass.com/tv/ru/'+venue+'_'+encodeURIComponent(symbol)}
    target="_blank" rel="noopener noreferrer">
    {compact?<strong>CG</strong>:<>CoinGlass<svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M6 3H3v10h10v-3M8 2h6v6M7 9l7-7"/>
    </svg></>}
  </a>;
}
