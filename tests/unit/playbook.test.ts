import {blockAt,selectionTurnover} from '../../apps/web/src/features/playbook/archive.ts';
import {describe,expect,it} from 'vitest';
import {closedSlots,count,panTimeline,latestIndex,follow,initialView,windowFor,zoomView} from '../../apps/web/src/features/playbook/timeline.ts';

describe('playbook timeline',()=>{
  const now=Date.parse('2026-03-10T07:01:53Z');
  it('only opens completed intervals, preserving the historical cutoff when changing frames',()=>{
    const r=windowFor('1m',undefined,now);
    expect(r.end).toBe(Date.parse('2026-03-10T07:01Z'));
    expect(r.end-r.start).toBe(count*60000);
    const old=windowFor('15m',Date.parse('2025-02-12T11:14Z'),now);
    expect(old.start+old.step*old.position).toBe(Date.parse('2025-02-12T11:00Z'));
    expect(windowFor('1h',now+86400000,now).position).toBe(count);
  });
  it('leaves gaps, partial, off-grid and unfinished bars blank',()=>{
    const r=windowFor('1m',undefined,now);
    const bar={openAt:r.start,open:'1',high:'2',low:'1',close:'2',turnover:'100',quality:'complete' as const,revision:0,final:true};
    const slots=closedSlots([bar,{...bar,openAt:r.start+60000,final:false},{...bar,openAt:r.start+120000,quality:'partial'},
      {...bar,openAt:r.start+1},{...bar,openAt:r.end},{...bar,openAt:r.start+240000}],r);
    expect(slots.filter(Boolean)).toHaveLength(2);
    expect(slots[4]?.openAt).toBe(r.start+240000);
  });
  it('counts empty seconds as zero only inside a loaded, revealed trade page',()=>{
    const r=windowFor('1s',undefined,now);
    const bar={openAt:r.start,open:'1',high:'2',low:'1',close:'2',turnover:'100',quality:'complete' as const,revision:0,final:true};
    const pages=new Map([[0,[bar,undefined,bar,undefined]]]);
    expect(selectionTurnover(pages,r,3,0,2)).toBe(200);
    expect(selectionTurnover(pages,r,3,1,1)).toBe(0);
    expect(selectionTurnover(pages,r,2.9,0,2)).toBeNull();
    expect(selectionTurnover(pages,r,10,-1,2)).toBeNull();
    expect(selectionTurnover(pages,r,10,0,4)).toBeNull();
    expect(selectionTurnover(pages,windowFor('1m',undefined,now),3,0,2)).toBeNull();
  });
  it('pans away from the replay point and zooms out to two archive batches',()=>{
    const initial=initialView(917);
    expect(panTimeline(initial,810,917,0,960).position).toBe(917);
    expect(panTimeline(initial,600,917,0,960).position).toBe(720);
    expect(panTimeline(initial,-300,917,0,960).view.from).toBe(0);
    expect(panTimeline(initial,1400,917,0,960).view.from).toBeLessThan(917);
    expect(zoomView(initial,2000,.5,917)).toEqual({from:0,span:960});
  });
  it('keeps timestamps stable as the chart moves beyond the first two pages',()=>{
    const r=windowFor('1m',undefined,now);
    expect(blockAt(-1)).toBe(-480);
    expect(blockAt(-480)).toBe(-480);
    expect(blockAt(-481)).toBe(-960);
    const old={openAt:r.start-481*r.step,open:'5',high:'6',low:'4',close:'6',turnover:'100',quality:'complete' as const,revision:0,final:true};
    expect(closedSlots([old],r,-960,480)[479]).toBe(old);
    expect(panTimeline(initialView(917),-760,917,-960,960).view.from).toBe(-760);
    expect(zoomView({from:-760,span:120},60,.5,-720,-960).from).toBe(-730);
    expect(follow({from:-670,span:120},-700,-960).from).toBeLessThan(-700);
  });
  it('extends the right boundary up to the latest closed candle',()=>{
    const r=windowFor('1m',now-5*86400000,now);
    const latest=latestIndex(r,now);
    expect(latest).toBeGreaterThan(960);
    expect(latestIndex(r,now+60000)).toBe(latest+1);
    expect(r.start+r.step*latest).toBe(Date.parse('2026-03-10T07:01Z'));
    const moved=panTimeline(initialView(780),1500,780,0,latest);
    expect(moved.position).toBe(1530);
    expect(follow(moved.view,1630,0,latest).from).toBeGreaterThan(1500);
    expect(zoomView(moved.view,60,.5,1530,0,latest).from).toBeGreaterThan(960);
  });
  it('keeps the replay cursor visible when zooming or moving across the edge',()=>{
    const initial=initialView(300);
    expect(zoomView(initial,60,.5,300)).toEqual({from:253,span:60});
    for(const pos of [0,5,120,399,479,480,959,960]){
      for(const scale of [10,75,800]){
        const v=zoomView(initialView(pos),scale,.9,pos);
        expect(v.from).toBeGreaterThanOrEqual(0);
        expect(v.from).toBeLessThanOrEqual(pos);
        expect(v.from+v.span).toBeGreaterThanOrEqual(pos);
        expect(v.from+v.span).toBeLessThanOrEqual(count);
      }
    }
    expect(follow(initial,350).from).toBeGreaterThan(initial.from);
  });
});
