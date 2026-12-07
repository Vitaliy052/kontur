import {describe,expect,it} from 'vitest';
import {attentionDefaults,normalizeAttention,isAttentionDim} from '../../apps/web/src/features/watchlist/watchlist-attention.ts';

describe('watchlist attention preferences',()=>{
  it('keeps negative daily moves above the absolute threshold bright and treats missing values neutrally',()=>{
    expect(isAttentionDim(attentionDefaults,'priceChange24h',-5)).toBe(false);
    expect(isAttentionDim(attentionDefaults,'priceChange24h',-4.99)).toBe(true);
    expect(isAttentionDim(attentionDefaults,'natr5m',1.5)).toBe(false);
    expect(isAttentionDim(attentionDefaults,'trades24h',250000)).toBe(false);
    expect(isAttentionDim(attentionDefaults,'volatility24h',10)).toBe(false);
    expect(isAttentionDim(attentionDefaults,'natr5m',null)).toBe(true);
    expect(isAttentionDim(attentionDefaults,'natr5m',undefined)).toBe(true);
    expect(isAttentionDim({...attentionDefaults,enabled:false},'natr5m',null)).toBe(false);
  });
  it('recovers corrupted saved fields independently without losing valid custom thresholds',()=>{
    expect(normalizeAttention({enabled:false,thresholds:{priceChange24h:0.5,trades24h:-3,volatility24h:Infinity,natr5m:'2'}}))
      .toEqual({enabled:false,thresholds:{priceChange24h:0.5,trades24h:250000,volatility24h:10,natr5m:1.5}});
    for(const value of [null,[],true,'broken',{enabled:'false',thresholds:{trades24h:1e30,natr5m:0}}])
      expect(normalizeAttention(value)).toEqual(attentionDefaults);
  });
});
