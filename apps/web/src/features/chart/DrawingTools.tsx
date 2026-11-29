import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {api,mutation} from '../../api.ts';
import {MarketChart} from './MarketChart.tsx';
import type {MarketChartProps} from './MarketChart.tsx';
import {drawingColors,hotkeyLabel,toolLabels,tools,usableKey} from './annotations.ts';
import type {Annotation,Coordinate,Drawing,DrawingColor,DrawingTool} from './annotations.ts';

const empty:Drawing[]=[];
const shortcuts=[...tools,'gridZoom'] as const;
type Shortcut=typeof shortcuts[number];
type ShortcutKeys=Partial<Record<Shortcut,string>>;
const DrawingContext=createContext<{
  drawings:Record<string,Drawing[]>;load:(id:string)=>Promise<Drawing[]>;
  add:(id:string,value:Annotation)=>Promise<void>;remove:(id:string,drawing:Drawing)=>Promise<void>;
  keys:ShortcutKeys;bind:(tool:Shortcut,key?:string)=>void;
  color:DrawingColor;choose:(color:DrawingColor)=>void;collapsed:boolean;toggle:()=>void;
}|null>(null);

function savedKeys():ShortcutKeys {
  try{
    const value=JSON.parse(localStorage.getItem('kontur.drawingKeys')??'{}') as (ShortcutKeys&{level?:string})|null;
    const keys:ShortcutKeys=Object.fromEntries(shortcuts.flatMap(tool=>{
      const code=value?.[tool]??(tool==='ray'?value?.level:undefined);
      return code&&usableKey(code)?[[tool,code]]:[];
    }));
    if(!Object.hasOwn(value??{},'gridZoom')&&!Object.values(keys).includes('KeyZ')) keys.gridZoom='KeyZ';
    return keys;
  }catch{return {gridZoom:'KeyZ'};}
}

export function DrawingProvider({csrf,children}:{csrf:string;children:ReactNode}) {
  const [drawings,setDrawings]=useState<Record<string,Drawing[]>>({});
  const loads=useRef(new Map<string,Promise<Drawing[]>>());
  const [keys,setKeys]=useState(savedKeys);
  const [color,setColor]=useState<DrawingColor>(()=>localStorage.getItem('kontur.drawingColor')==='indigo'?'indigo':'white');
  const [collapsed,setCollapsed]=useState(()=>localStorage.getItem('kontur.drawingCollapsed')==='true');
  const load=useCallback((id:string)=>{
    const existing=loads.current.get(id);
    if(existing) return existing;
    const request=api<Drawing[]>('drawings?instrumentId='+encodeURIComponent(id)).then(rows=>{
      setDrawings(prev=>({...prev,[id]:rows}));return rows;
    }).finally(()=>{loads.current.delete(id);});
    loads.current.set(id,request);
    return request;
  },[]);
  async function add(id:string,value:Annotation) {
    await load(id);
    const drawing=await api<Drawing>('drawings',mutation(csrf,'POST',{instrumentId:id,value}));
    setDrawings(prev=>({...prev,[id]:[...(prev[id]??[]),drawing]}));
  }
  async function remove(id:string,drawing:Drawing) {
    try{
      await api('drawings/'+drawing.id,mutation(csrf,'DELETE',{expectedVersion:drawing.version}));
    }catch(error){
      await load(id).catch(()=>{});
      throw error;
    }
    setDrawings(prev=>({...prev,[id]:(prev[id]??[]).filter(item=>item.id!==drawing.id)}));
  }
  function bind(tool:Shortcut,key?:string) {
    const next={...keys};
    for(const kind of shortcuts) if(kind===tool||next[kind]===key) delete next[kind];
    if(key) next[tool]=key;
    setKeys(next);localStorage.setItem('kontur.drawingKeys',JSON.stringify({...next,gridZoom:next.gridZoom??null}));
  }
  function choose(next:DrawingColor) {
    setColor(next);localStorage.setItem('kontur.drawingColor',next);
  }
  function toggle() {
    setCollapsed(!collapsed);localStorage.setItem('kontur.drawingCollapsed',String(!collapsed));
  }
  return <DrawingContext.Provider value={{drawings,load,add,remove,keys,bind,color,choose,collapsed,toggle}}>{children}</DrawingContext.Provider>;
}

export function useChartZoomHotkey() {return useContext(DrawingContext)?.keys.gridZoom;}

export function ChartHotkeySettings() {
  const {keys,bind}=useContext(DrawingContext)!;
  return <section className="settings-block">
    <div className="section-title"><h2>Горячие клавиши</h2></div>
    <p>Выбери поле и нажми букву или цифру. Backspace очищает назначение.</p>
    <div className="fields">{shortcuts.map(tool=><label key={tool}>{tool==='gridZoom'?'Общий масштаб графиков':toolLabels[tool]}
      <input readOnly value={keys[tool]?hotkeyLabel(keys[tool]):''} placeholder="Не назначена"
        onKeyDown={event=>{
          if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey) return;
          if(usableKey(event.code)) {event.preventDefault();bind(tool,event.code);}
          if(event.key==='Backspace'||event.key==='Delete') {event.preventDefault();bind(tool);}
        }}/></label>)}</div>
  </section>;
}

const symbols:Record<DrawingTool,string>={ray:'→',trend:'╱',rectangle:'▭'};

export function DrawingChart({id,...props}:{id:string}&Omit<MarketChartProps,'drawings'|'draft'|'onPoint'|'onRemove'|'tools'>) {
  const {drawings,load,add,remove,keys,color,choose,collapsed,toggle}=useContext(DrawingContext)!;
  const rows=drawings[id]??empty;
  const panel=useRef<HTMLDivElement>(null);
  const saving=useRef(false);
  const deleting=useRef(new Set<string>());
  const [mode,setMode]=useState<DrawingTool>();
  const [pending,setPending]=useState<Coordinate>();
  const [price,setPrice]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    void load(id).catch(error=>{if(active) setError(error.message);});
    return ()=>{active=false;};
  },[load,id]);
  const select=useCallback((next?:DrawingTool)=>{
    setMode(next);setPending(undefined);setError('');
  },[]);
  useEffect(()=>{
    function keydown(event:KeyboardEvent) {
      if(event.defaultPrevented||event.repeat||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey) return;
      const target=event.target;
      if(target instanceof HTMLElement&&target.closest('input,textarea,select,[contenteditable]')) return;
      const chart=panel.current?.closest('[data-drawing-chart]');
      if(!chart) return;
      const hovered=document.querySelector('[data-drawing-chart]:hover');
      if(hovered?hovered!==chart:!chart.contains(document.activeElement)) return;
      const next=tools.find(tool=>keys[tool]===event.code);
      if(next||event.key==='Escape'&&mode) {
        event.preventDefault();select(next);
      }
    }
    window.addEventListener('keydown',keydown);
    return ()=>window.removeEventListener('keydown',keydown);
  },[keys,mode,select]);

  async function save(value:Annotation) {
    if(saving.current) return;
    saving.current=true;setError('');
    try{await add(id,value);select();setPrice('');}
    catch(error){setError((error as Error).message);}
    finally{saving.current=false;}
  }
  async function erase(drawing:Drawing) {
    if(deleting.current.has(drawing.id)) return;
    deleting.current.add(drawing.id);setError('');
    try{await remove(id,drawing);}
    catch(error){setError((error as Error).message);}
    finally{deleting.current.delete(drawing.id);}
  }
  function place(point:Coordinate) {
    if(!mode) return;
    if(mode==='ray') void save({kind:'ray',from:point,color});
    else if(!pending) setPending(point);
    else if(pending.time!==point.time&&(mode!=='rectangle'||Number(pending.price)!==Number(point.price))) {
      void save({kind:mode,from:pending,to:point,color});
    }
  }
  return <>
    <MarketChart {...props} drawings={rows} draft={mode?{kind:mode,from:pending,color}:undefined}
      onPoint={mode?place:undefined} onRemove={drawing=>void erase(drawing)} tools={<>
      <div className="drawing-tools" role="group" aria-label="Инструменты рисования" ref={panel}>
        <button type="button" aria-label={collapsed?'Показать инструменты':'Скрыть инструменты'} aria-expanded={!collapsed}
          title={collapsed?'Показать инструменты':'Скрыть инструменты'} onClick={toggle}>{collapsed?'›':'‹'}</button>
        {!collapsed&&<>
          {tools.map(tool=><button type="button" key={tool} aria-label={toolLabels[tool]} aria-pressed={mode===tool}
            title={toolLabels[tool]+(keys[tool]?' · '+hotkeyLabel(keys[tool]):'')} onClick={()=>select(mode===tool?undefined:tool)}>{symbols[tool]}</button>)}
          {(['white','indigo'] as const).map(choice=><button type="button" className="drawing-color" key={choice}
            aria-label={choice==='white'?'Белый цвет':'Фиолетовый цвет'} title={choice==='white'?'Белый цвет':'Фиолетовый цвет'}
            aria-pressed={color===choice} onClick={()=>choose(choice)}><span style={{background:drawingColors[choice]}}/></button>)}
        </>}
      </div>
      {mode&&mode!=='ray'&&<div className="drawing-hint" role="status">{pending?'Выбери вторую точку':'Выбери первую точку'}</div>}
      {props.expanded&&mode==='ray'&&<form className="drawing-price" title="Луч по введённой цене начинается от последней загруженной свечи"
        onSubmit={event=>{
        event.preventDefault();
        const time=props.bars.at(-1)?.openAt;
        if(time!==undefined) void save({kind:'ray',from:{time,price:price.trim().replace(',','.')},color});
      }}>
        <input aria-label="Цена луча" placeholder="Цена луча" required value={price} onChange={event=>setPrice(event.target.value)} inputMode="decimal"/>
        <button type="submit">Сохранить луч</button>
      </form>}
      {error&&<div className="drawing-hint error" role="alert">{error}</div>}
    </>}/>
    {props.expanded&&rows.length>0&&<div className="drawings">{rows.map(drawing=><button key={drawing.id}
      onClick={()=>void erase(drawing)} title="Удалить с графика">
      {drawing.value.kind==='level'?'Уровень '+drawing.value.price:drawing.value.kind==='ray'?'Луч '+drawing.value.from.price:
        toolLabels[drawing.value.kind]+' '+drawing.value.from.price+' → '+drawing.value.to.price} <span aria-hidden="true">×</span>
    </button>)}</div>}
  </>;
}
