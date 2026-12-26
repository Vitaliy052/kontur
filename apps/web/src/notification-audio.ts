export const notificationSounds={
  double:{label:'Двойной тон',wave:'sine',notes:[[660,0,.085],[880,.1,.13]]},
  bell:{label:'Колокольчик',wave:'sine',notes:[[1046,0,.19],[1568,.02,.1]]},
  single:{label:'Один тон',wave:'triangle',notes:[[520,0,.15]]},
  rising:{label:'Три ноты вверх',wave:'sine',notes:[[523.25,0,.2],[659.25,.17,.2],[783.99,.34,.38]]},
  chimes:{label:'Перезвон',wave:'sine',notes:[[987.77,0,.23],[739.99,.14,.24],[880,.32,.23],[659.25,.49,.29]]},
  falling:{label:'Мягкий спуск',wave:'triangle',notes:[[659.25,0,.31],[440,.26,.38]]},
  glass:{label:'Стеклянные колокольчики',wave:'sine',notes:[[1318.51,0,.35],[1975.53,.1,.3],[2637.02,.21,.23]]},
  deepBell:{label:'Низкий колокол',wave:'sine',notes:[[329.63,0,.65],[659.25,.01,.4],[987.77,.02,.23]]},
  wood:{label:'Деревянный звон',wave:'triangle',notes:[[783.99,0,.07],[1046.5,.15,.09],[783.99,.3,.11]]},
  pulse:{label:'Короткий пульс',wave:'sine',notes:[[880,0,.06],[880,.13,.06],[1174.66,.26,.11]]},
} as const;
export type NotificationSound=keyof typeof notificationSounds;

export function playTone(context:AudioContext,sound:NotificationSound,volume:number):number {
  // Keep the bottom of the slider quiet, but allow almost full scale at 100%.
  const peak=Number.isFinite(volume) ? .96*Math.max(0,Math.min(1,volume))**2.4 : 0;
  if(!peak)return 0;
  const {wave,notes}=notificationSounds[sound];
  const base=context.currentTime+.01;
  const voices=notes.map(([frequency,start,duration])=>({
    frequency,start,attack:start+.006,release:start+duration*.55,end:start+duration,
  }));
  // Interpolate between shared breakpoints so overlapping notes divide the
  // available headroom and the last ringing note regains its full volume.
  const times=[...new Set(voices.flatMap(v=>[v.start,v.attack,v.release,v.end]))].sort((a,b)=>a-b);
  const mix=times.map(time=>{
    const weights=voices.map(v=>Math.max(0,Math.min(1,
      (time-v.start)/(v.attack-v.start),(v.end-time)/(v.end-v.release))));
    const scale=peak/Math.max(1,weights.reduce((sum,w)=>sum+w,0));
    return {time,levels:weights.map(w=>w*scale)};
  });
  for(const [index,{frequency,start,end}] of voices.entries()){
    const oscillator=context.createOscillator(),gain=context.createGain();
    oscillator.type=wave;oscillator.frequency.value=frequency;
    gain.gain.setValueAtTime(0,base+start);
    for(const {time,levels} of mix){
      if(time>start&&time<=end)gain.gain.linearRampToValueAtTime(levels[index],base+time);
    }
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
    oscillator.start(base+start);oscillator.stop(base+end);
  }
  return times.at(-1)!*1000+10;
}
