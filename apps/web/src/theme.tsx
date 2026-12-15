import {createContext,useContext,useEffect,useLayoutEffect,useState} from 'react';
import type {ReactNode} from 'react';

const titles={dark:'Ночь',color:'Моно цвет',mono:'Моно',coal:'Уголь',terminal:'Терминал',scalp:'Скальп',frost:'Иней',light:'День',indigo:'Индиго'};
export type Theme=keyof typeof titles;
const valid=(value:string|null):Theme=>value&&Object.hasOwn(titles,value)?value as Theme:'dark';
const storageKey='kontur.theme';
function readTheme():Theme {
  try{return valid(localStorage.getItem(storageKey));}catch{return 'dark';}
}
function applyTheme(theme:Theme){document.documentElement.dataset.theme=theme;}
const ThemeContext=createContext<{theme:Theme;setTheme:(theme:Theme)=>void}>({theme:'dark',setTheme:()=>{}});

export function ThemeProvider({children}:{children:ReactNode}) {
  const [theme,updateTheme]=useState(readTheme);
  useLayoutEffect(()=>applyTheme(theme),[theme]);
  useEffect(()=>{
    const sync=(event:StorageEvent)=>{
      if(event.key===storageKey||event.key===null) updateTheme(valid(event.newValue));
    };
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[]);
  function setTheme(next:Theme){
    applyTheme(next);updateTheme(next);
    try{localStorage.setItem(storageKey,next);}catch{/* Keep the choice for this session. */}
  }
  return <ThemeContext.Provider value={{theme,setTheme}}>{children}</ThemeContext.Provider>;
}
export const useTheme=()=>useContext(ThemeContext);

const base={
  dark:{background:'#090a0b',text:'#8796a5',grid:'#17191b',border:'#25292b',up:'#41d5a7',down:'#f06e78',
    volumeUp:'#176657',volumeDown:'#793944',oi:'#c49df6',signal:'#ffd281',
    levels:{active:'#f59e0b',inactive:'#b8792499',hover:'#ffc45c',inactiveHover:'#d29a5999'},drawings:{white:'#eef2fa',indigo:'#7975ff'}},
  light:{background:'#ffffff',text:'#52657e',grid:'#e4eaf3',border:'#c2cede',up:'#137757',down:'#b53f53',
    volumeUp:'#91c6b5',volumeDown:'#dfa1ac',oi:'#7752ad',signal:'#936415',
    levels:{active:'#b45309',inactive:'#97571399',hover:'#903707',inactiveHover:'#844608cc'},drawings:{white:'#34465d',indigo:'#6252d6'}},
} as const;

function palette(background:string,grid:string,up:string,down:string,oi:string,light=false){
  return {...(light?base.light:base.dark),background,grid,up,down,oi,volumeUp:up+'60',volumeDown:down+'60'};
}
export const chartPalettes={
  ...base,
  mono:palette('#0c0d0e','#222425','#f1f3f5','#c1c6cb','#8ab1bc'),
  color:palette('#090a0b','#17191b','#28bc83','#e74e60','#77b6da'),
  coal:palette('#191919','#272727','#47c99b','#fc6a69','#ecb963'),
  terminal:palette('#b7b7b7','#a1a1a1','#111111','#181818','#4a357a',true),
  scalp:palette('#091217','#142630','#19cee3','#f25164','#fdbd6d'),
  frost:palette('#171e1f','#263031','#62c5a5','#db797f','#9bbce7'),
  indigo:palette('#111020','#23213a','#0dcd92','#f43c68','#b4a1ff'),
};
export function candleColors(value:Theme){
  const {up,down}=chartPalettes[value];
  const hollow=value==='mono'||value==='terminal';
  return {upColor:hollow?'transparent':up,downColor:down,borderVisible:hollow,borderUpColor:up,borderDownColor:down,wickUpColor:up,wickDownColor:down};
}
const prices=[46,35,39,30,43,32,28,18,26,21,10,15];
export function AppearanceSettings(){
  const {theme,setTheme}=useTheme();
  return <section className="settings-block appearance-settings" aria-labelledby="appearance-title">
    <h2 id="appearance-title">Оформление</h2>
    <p>Тема применяется сразу ко всем вкладкам и графикам. Выбор сохраняется в этом браузере.</p>
    <fieldset className="theme-options"><legend>Цветовая тема</legend>
      {(Object.keys(titles) as Theme[]).map(value=>{
        const p=chartPalettes[value],colors=candleColors(value);
        return <label className="theme-option" key={value}>
          <svg viewBox="0 0 180 72" aria-hidden="true" className="theme-sample">
            <rect width="180" height="72" fill={p.background}/>
            {[15,32,49].map(y=><path key={y} d={'M0 '+y+'h180'} stroke={p.grid}/>)}
            {prices.slice(1).map((y,i)=>{
              const open=prices[i],up=y<open,ink=up?p.up:p.down;
              return <g key={i} transform={'translate('+(10+i*16)+' 0)'}>
                <path d={'M0 '+(Math.min(y,open)-4)+'V'+(Math.max(y,open)+5)} stroke={ink}/>
                <rect x="-4" y={Math.min(y,open)} width="8" height={Math.abs(y-open)} stroke={ink} fill={up?(colors.borderVisible?p.background:ink):ink}/>
                <rect x="-4" y={70-Math.abs(y-open)} width="8" height={Math.abs(y-open)} fill={ink} opacity=".42"/>
              </g>;
            })}
          </svg>
          <span className="theme-option-heading"><input type="radio" name="theme" value={value}
            aria-label={value==='dark'?'Тёмная':value==='light'?'Светлая':titles[value]}
            checked={theme===value} onChange={()=>setTheme(value)}/>{titles[value]}</span>
        </label>;
      })}
    </fieldset>
  </section>;
}
