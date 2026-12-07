import {describe,expect,it} from 'vitest';
import {calendarCells,listingDayKey,listingCountdown,listingDisplayStatus,shiftListingMonth} from '../../apps/web/src/features/listings/listing-agenda.ts';

describe('listing agenda dates in Moscow',()=>{
  it('uses the same elapsed-start status while preserving cancellation and postponement',()=>{
    expect(listingDisplayStatus({status:'announced',startsAt:999},1000)).toBe('launched');
    expect(listingDisplayStatus({status:'announced',startsAt:1001},1000)).toBe('announced');
    expect(listingDisplayStatus({status:'announced',startsAt:null},1000)).toBe('announced');
    expect(listingDisplayStatus({status:'postponed',startsAt:999},1000)).toBe('postponed');
    expect(listingDisplayStatus({status:'cancelled',startsAt:999},1000)).toBe('cancelled');
  });
  it('groups a late UTC evening under the next Moscow day',()=>{
    expect(listingDayKey(Date.UTC(2026,10,30,22,30))).toBe('2026-12-01');
    expect(listingDayKey(Date.UTC(2026,11,31,21))).toBe('2027-01-01');
  });
  it('navigates across the year and renders full Monday-first weeks including leap day',()=>{
    expect(shiftListingMonth('2026-12',1)).toBe('2027-01');
    expect(shiftListingMonth('2027-01',-1)).toBe('2026-12');
    const december=calendarCells('2026-12');
    expect(december[0]).toEqual({key:'2026-11-30',day:30,inMonth:false});
    expect(december.at(-1)).toEqual({key:'2027-01-03',day:3,inMonth:false});
    expect(calendarCells('2028-02').filter(x=>x.inMonth)).toHaveLength(29);
  });
  it('does not show a countdown for cancelled, undated or already started events',()=>{
    const now=1000000;
    expect(listingCountdown({startsAt:now+60_000,status:'cancelled'},now)).toBe('Отменён');
    expect(listingCountdown({startsAt:null,status:'postponed'},now)).toBe('Время уточняется');
    expect(listingCountdown({startsAt:now,status:'announced'},now)).toBe('Торги начались');
    expect(listingCountdown({startsAt:now-1,status:'postponed'},now)).toBe('Перенесён');
    expect(listingCountdown({startsAt:now+60_000,status:'launched'},now)).toBe('Торги открыты');
    expect(listingCountdown({startsAt:now+2000,status:'announced'},now)).toBe('Меньше минуты');
    expect(listingCountdown({startsAt:now+7_320_000,status:'announced'},now)).toBe('Через 2 ч 2 мин');
    expect(listingCountdown({startsAt:now+176_400_000,status:'postponed'},now)).toBe('Через 2 д 1 ч');
  });
});
