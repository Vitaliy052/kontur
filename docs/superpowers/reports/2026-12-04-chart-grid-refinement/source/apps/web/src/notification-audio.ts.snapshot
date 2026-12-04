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
  const amplitude=Number.isFinite(volume)?Math.max(0,Math.min(1,volume)):0;
  if(!amplitude)return 0;
  const {wave,notes}=notificationSounds[sound];
  const base=context.currentTime+.01;
  let durationMs=0;
  for(const [frequency,offset,duration] of notes){
    const start=base+offset,end=start+duration;
    durationMs=Math.max(durationMs,(offset+duration)*1000+10);
    const oscillator=context.createOscillator(),gain=context.createGain();
    oscillator.type=wave;oscillator.frequency.value=frequency;
    gain.gain.setValueAtTime(.0001,start);
    // At most three overlapping notes per tone: two alert groups stay below
    // unity even at full volume, while being 2.5x louder than the old envelope.
    gain.gain.exponentialRampToValueAtTime(Math.max(.0001,.15*amplitude),start+.012);
    gain.gain.exponentialRampToValueAtTime(.0001,end);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
    oscillator.start(start);oscillator.stop(end);
  }
  return durationMs;
}
