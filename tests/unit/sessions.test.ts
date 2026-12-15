import {it,expect} from 'vitest';
import {sessionNames,sessions} from '../../apps/web/src/features/sessions/schedule.ts';

it('observes New York time, early closes, holidays and weekend boundaries',()=>{
  const equity=(at:string)=>sessions(Date.parse(at))[4];
  expect(equity('2026-11-27T17:59Z').active).toBe(true);
  expect(equity('2026-11-27T18:00Z').start).toBe(Date.parse('2026-11-30T14:30Z'));
  expect(equity('2026-07-03T14:00Z').start).toBe(Date.parse('2026-07-06T13:30Z'));
  expect(equity('2026-12-25T18:00Z').active).toBe(false);
});
it('keeps overlapping crypto regions on weekends, including Sydney across midnight',()=>{
  expect(sessionNames(Date.parse('2026-12-12T00:15Z'))).toEqual(['Сидней','Азия']);
  expect(sessionNames(Date.parse('2026-12-14T15:15Z'))).toEqual(['Европа','США','NYSE']);
});
