export const intervalMs=180_000;
export const bucket=(time:number)=>Math.floor(time/intervalMs)*intervalMs;
