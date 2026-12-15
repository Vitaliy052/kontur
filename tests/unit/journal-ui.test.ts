import {describe,it,expect} from 'vitest';
import {readCsv,mergeCsv,template} from '../../apps/web/src/features/journal/csv.ts';
import {amount,dailyStats,dayKey,monday,monthPeriod,summarize} from '../../apps/web/src/features/journal/journal.ts';

const row='binance,SOLUSDT,long,2026-03-01T20:45:00Z,2026-03-01T21:00:00Z,100,103.1,2,1,-0.2,a';
const csv=[template,row].join('\n');
const trade=readCsv(csv)[0];
describe('CSV imports',()=>{
  it('calculates costs and signed funding without duplicating imports',()=>{
    expect(trade).toMatchObject({gross:6.2,pnl:5});
    expect(mergeCsv([{...trade,fills:[]}],readCsv(csv))).toHaveLength(1);
    expect(()=>mergeCsv([trade],readCsv(csv.replace('long','short')))).toThrow('Конфликт');
    expect(readCsv(csv.replace('long','short').replaceAll(',',';').replaceAll('.',','))[0].pnl).toBe(-7.4);
  });
  it('rejects invalid rows atomically including ambiguous timestamps',()=>{
    for(const broken of [row.replace('Z',''),row.replace('21:00','17:00'),row.replace('03-01','02-31'),row.replace('2,1','0,1'),row.replace('long','buy')])
      expect(()=>readCsv(csv+'\n'+broken)).toThrow('Строка 3');
  });
});
describe('closed USDT trades',()=>{
  it('uses Moscow dates, Monday weeks and leap years',()=>{
    expect(dayKey(trade.openedAt)).toBe('2026-03-01');
    expect(dayKey(trade.closedAt!)).toBe('2026-03-02');
    expect(monday('2026-03-01')).toBe('2026-02-23');
    expect(monthPeriod('2024-02')).toEqual({from:'2024-02-01',to:'2024-02-29'});
  });
  it('sorts by close time, excludes open positions, computes drawdown from peak',()=>{
    const rows=[-3,10,-4,-1,2].map((pnl,i)=>({...trade,pnl,closedAt:trade.closedAt!+i*86400000}));
    const s=summarize([{...trade,closedAt:null},...rows.reverse()]);
    expect(s).toMatchObject({count:5,pnl:4,wins:2,losses:3,drawdown:5,expectancy:.8,factor:1.5,winrate:40});
    expect(dailyStats(s.trades)).toMatchObject({green:2,red:3,worstRun:2,bestRun:1});
    expect(amount(s.pnl,1000)).toBe('+0,4%');
    expect(summarize([trade]).factor).toBe(Infinity);
    expect(summarize([]).factor).toBeNull();
    expect(summarize([.1,.2,-.3].map(pnl=>({...trade,pnl}))).pnl).toBe(0);
  });
});
