export const chartFrames=['1m','3m','5m','15m','1h','4h','1d'] as const;
export type ChartFrame=(typeof chartFrames)[number];
const durations:Record<ChartFrame,number>={'1m':60_000,'3m':180_000,'5m':300_000,'15m':900_000,
  '1h':3_600_000,'4h':14_400_000,'1d':86_400_000};
export const frameMs=(frame:ChartFrame)=>durations[frame];
export const frameBucket=(time:number,frame:ChartFrame)=>Math.floor(time/frameMs(frame))*frameMs(frame);
export const intervalMs=durations['3m'];
export const bucket=(time:number)=>frameBucket(time,'3m');
