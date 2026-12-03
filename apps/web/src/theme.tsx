import {createContext,useContext,useEffect,useLayoutEffect,useState} from 'react';
import type {ReactNode} from 'react';

export type Theme='dark'|'light';
const storageKey='kontur.theme';
function readTheme():Theme {
  try{return localStorage.getItem(storageKey)==='light'?'light':'dark';}catch{return 'dark';}
}
function applyTheme(theme:Theme){document.documentElement.dataset.theme=theme;}
const ThemeContext=createContext<{theme:Theme;setTheme:(theme:Theme)=>void}>({theme:'dark',setTheme:()=>{}});

export function ThemeProvider({children}:{children:ReactNode}) {
  const [theme,updateTheme]=useState(readTheme);
  useLayoutEffect(()=>applyTheme(theme),[theme]);
  useEffect(()=>{
    const sync=(event:StorageEvent)=>{
      if(event.key===storageKey||event.key===null) updateTheme(event.newValue==='light'?'light':'dark');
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

export const chartPalettes={
  dark:{background:'#131920',text:'#8796a5',grid:'#1d2732',border:'#293542',up:'#41d5a7',down:'#f06e78',
    volumeUp:'#176657',volumeDown:'#793944',oi:'#c49df6',signal:'#ffd281',drawings:{white:'#eef2fa',indigo:'#7975ff'}},
  light:{background:'#ffffff',text:'#52657e',grid:'#e4eaf3',border:'#c2cede',up:'#137757',down:'#b53f53',
    volumeUp:'#91c6b5',volumeDown:'#dfa1ac',oi:'#7752ad',signal:'#936415',drawings:{white:'#34465d',indigo:'#6252d6'}},
} as const;

export function AppearanceSettings(){
  const {theme,setTheme}=useTheme();
  return <section className="settings-block appearance-settings" aria-labelledby="appearance-title">
    <h2 id="appearance-title">Оформление</h2>
    <p>Тема применяется сразу ко всем вкладкам и графикам. Выбор сохраняется в этом браузере.</p>
    <fieldset className="theme-options"><legend>Цветовая тема</legend>
      {(['dark','light'] as const).map(value=><label className="theme-option" key={value}>
        <span className="theme-option-heading"><input type="radio" name="theme" value={value}
          aria-label={value==='dark'?'Тёмная':'Светлая'}
          checked={theme===value} onChange={()=>setTheme(value)}/>{value==='dark'?'Тёмная':'Светлая'}</span>
        <span className="theme-sample" data-preview-theme={value} aria-hidden="true"><i/><i/><i/></span>
        <span className="theme-option-description">{value==='dark'?'Привычное оформление Контура':'Белые панели, светлый фон и синий акцент'}</span>
      </label>)}
    </fieldset>
  </section>;
}
