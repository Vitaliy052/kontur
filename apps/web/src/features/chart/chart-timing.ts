// Per-tab samples from opening the view to the frame after series installation.
// No instrument names, account data or cross-session storage.
const samples:number[]=[];
export function recordChartFrame(start:number){
  samples.push(Math.round(performance.now()-start));
  if(samples.length>100)samples.shift();
}
export function chartTimings(){
  const sorted=[...samples].sort((a,b)=>a-b);
  return {count:samples.length,median:sorted[Math.ceil(samples.length/2)-1],p95:sorted[Math.ceil(samples.length*.95)-1]};
}
