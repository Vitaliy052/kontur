import {storage} from '../../storage.ts';
import {createContext,useCallback,useContext,useEffect,useMemo,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {api,mutation} from '../../api.ts';
import {usePriceAlerts} from '../price-alerts/PriceAlerts.tsx';
import type {PriceAlert} from '../../../../../packages/contracts/src/price-alerts.ts';
import {MarketChart} from './MarketChart.tsx';
import type {MarketChartProps} from './MarketChart.tsx';
import {hotkeyLabel,toolLabels,tools,usableKey} from './annotations.ts';
import {chartPalettes,useTheme} from '../../theme.tsx';
import type {Annotation,Coordinate,Drawing,DrawingColor} from './annotations.ts';

const empty:Drawing[]=[];
const chartShortcutDefaults={gridZoom:'KeyZ',signalMarkers:'KeyM'} as const;
const chartShortcutLabels={gridZoom:'Общий масштаб графиков',signalMarkers:'Метки сигналов в скринере'} as const;
type ChartShortcut=keyof typeof chartShortcutDefaults;
const chartShortcuts=Object.keys(chartShortcutDefaults) as ChartShortcut[];
const chartTools=([...tools,'priceAlert'] as const).filter(tool=>import.meta.env?.MODE!=='browser'||tool!=='priceAlert');
type ChartTool=typeof chartTools[number];
const chartToolLabels={...toolLabels,priceAlert:'Сигнальный уровень'};
const shortcuts=[...chartTools,...chartShortcuts] as const;
type Shortcut=typeof shortcuts[number];
type ShortcutKeys=Partial<Record<Shortcut,string>>;
const DrawingContext=createContext<{
  drawings:Record<string,Drawing[]>;load:(id:string)=>Promise<Drawing[]>;
  add:(id:string,value:Annotation)=>Promise<void>;remove:(id:string,drawing:Drawing)=>Promise<void>;
  edit:(id:string,drawing:Drawing,value:Annotation)=>Promise<void>;
  keys:ShortcutKeys;bind:(tool:Shortcut,key?:string)=>void;
  color:DrawingColor;choose:(color:DrawingColor)=>void;collapsed:boolean;toggle:()=>void;
}|null>(null);

function savedKeys():ShortcutKeys {
  try{
    const value=JSON.parse(storage.getItem('kontur.drawingKeys')??'{}') as (ShortcutKeys&{level?:string})|null;
    const keys:ShortcutKeys=Object.fromEntries(shortcuts.flatMap(tool=>{
      const code=value?.[tool]??(tool==='ray'?value?.level:undefined);
      return code&&usableKey(code)?[[tool,code]]:[];
    }));
    for(const shortcut of chartShortcuts){
      const code=chartShortcutDefaults[shortcut];
      if(!Object.hasOwn(value??{},shortcut)&&!Object.values(keys).includes(code)) keys[shortcut]=code;
    }
    return keys;
  }catch{return {...chartShortcutDefaults};}
}

export function DrawingProvider({csrf,children}:{csrf:string;children:ReactNode}) {
  const [drawings,setDrawings]=useState<Record<string,Drawing[]>>({});
  const loads=useRef(new Map<string,Promise<Drawing[]>>());
  const revisions=useRef(new Map<string,number>());
  const [keys,setKeys]=useState(savedKeys);
  const [color,setColor]=useState<DrawingColor>(()=>storage.getItem('kontur.drawingColor')==='indigo'?'indigo':'white');
  const [collapsed,setCollapsed]=useState(()=>storage.getItem('kontur.drawingCollapsed')==='true');
  const load=useCallback((id:string)=>{
    const existing=loads.current.get(id);
    if(existing) return existing;
    const revision=revisions.current.get(id);
    const request=api<Drawing[]>('drawings?instrumentId='+encodeURIComponent(id)).then(rows=>{
      if(revisions.current.get(id)===revision) setDrawings(prev=>({...prev,[id]:rows}));
      return rows;
    }).finally(()=>{loads.current.delete(id);});
    loads.current.set(id,request);
    return request;
  },[]);
  function applyDrawingChange(id:string,change:(rows:Drawing[])=>Drawing[]) {
    revisions.current.set(id,(revisions.current.get(id)??0)+1);
    setDrawings(prev=>({...prev,[id]:change(prev[id]??empty)}));
  }
  async function add(id:string,value:Annotation) {
    await load(id);
    const drawing=await api<Drawing>('drawings',mutation(csrf,'POST',{instrumentId:id,value}));
    applyDrawingChange(id,rows=>[...rows,drawing]);
  }
  async function remove(id:string,drawing:Drawing) {
    try{
      await api('drawings/'+drawing.id,mutation(csrf,'DELETE',{expectedVersion:drawing.version}));
    }catch(error){
      await load(id).catch(()=>{});
      throw error;
    }
    applyDrawingChange(id,rows=>rows.filter(item=>item.id!==drawing.id));
  }
  async function edit(id:string,drawing:Drawing,value:Annotation) {
    try {
      const saved=await api<Drawing>('drawings/'+drawing.id,mutation(csrf,'PATCH',{expectedVersion:drawing.version,value}));
      applyDrawingChange(id,rows=>rows.map(item=>item.id===saved.id&&item.version<saved.version?saved:item));
    } catch(error) {
      await load(id).catch(()=>{});
      throw error;
    }
  }
  function bind(tool:Shortcut,key?:string) {
    const next={...keys};
    for(const kind of shortcuts) if(kind===tool||next[kind]===key) delete next[kind];
    if(key) next[tool]=key;
    setKeys(next);storage.setItem('kontur.drawingKeys',JSON.stringify({...next,
      gridZoom:next.gridZoom??null,signalMarkers:next.signalMarkers??null}));
  }
  function choose(next:DrawingColor) {
    setColor(next);storage.setItem('kontur.drawingColor',next);
  }
  function toggle() {
    setCollapsed(!collapsed);storage.setItem('kontur.drawingCollapsed',String(!collapsed));
  }
  return <DrawingContext.Provider value={{drawings,load,add,remove,edit,keys,bind,color,choose,collapsed,toggle}}>{children}</DrawingContext.Provider>;
}

export function useChartShortcut(shortcut:ChartShortcut,enabled:boolean,onTrigger:()=>void) {
  const key=useContext(DrawingContext)?.keys[shortcut];
  useEffect(()=>{
    if(!enabled||!key)return;
    function onKey(event:KeyboardEvent){
      if(event.code!==key||event.defaultPrevented||event.repeat||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
      const target=event.target;
      if(target instanceof HTMLElement&&(target.isContentEditable||target.closest('input,textarea,select')))return;
      event.preventDefault();
      onTrigger();
    }
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[enabled,key,onTrigger]);
  return key;
}

export function ChartHotkeySettings() {
  const {keys,bind}=useContext(DrawingContext)!;
  return <section className="settings-block">
    <div className="section-title"><h2>Горячие клавиши</h2></div>
    <p>Выбери поле и нажми букву или цифру. Backspace очищает назначение.</p>
    <div className="fields">{shortcuts.map(tool=><label key={tool}>
      {tool==='gridZoom'||tool==='signalMarkers'?chartShortcutLabels[tool]:chartToolLabels[tool]}
      <input readOnly value={keys[tool]?hotkeyLabel(keys[tool]):''} placeholder="Не назначена"
        onKeyDown={event=>{
          if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey) return;
          if(usableKey(event.code)) {event.preventDefault();bind(tool,event.code);}
          if(event.key==='Backspace'||event.key==='Delete') {event.preventDefault();bind(tool);}
        }}/></label>)}</div>
  </section>;
}

const symbols:Record<ChartTool,string>={ray:'→',trend:'╱',rectangle:'▭',priceAlert:'┄'};

import {Snapshot} from './Snapshot.tsx';
export function DrawingChart({id,...props}:{id:string}&Omit<MarketChartProps,'drawings'|'draft'|'onPoint'|'onRemove'|'onEdit'|'tools'>) {
  return <DrawingWorkspace id={id} expanded={props.expanded} frame={props.frame}>
    {controls=><MarketChart instrument={id} {...props} {...controls}/>}
  </DrawingWorkspace>;
}

export type DrawingControls=Pick<MarketChartProps,'drawings'|'draft'|'onPoint'|'onRemove'|'onEdit'|'tools'|
  'priceAlerts'|'onRemovePriceAlert'|'onEditPriceAlert'>;

export type DrawingStore=Pick<NonNullable<React.ContextType<typeof DrawingContext>>,'drawings'|'load'|'add'|'remove'|'edit'>;

export function DrawingWorkspace({id,expanded,frame,children,onDraw,store}:{
  id:string;expanded?:boolean;frame?:MarketChartProps['frame'];children:(controls:DrawingControls)=>ReactNode;
  onDraw?:()=>void;store?:DrawingStore;
}){
  // A replay must not arm a live alert or capture the live-chart snapshot.
  const available=onDraw?tools:chartTools;
  const {theme}=useTheme();
  const drawingColors=chartPalettes[theme].drawings;
  const neutralLabel=theme==='light'||theme==='terminal'?'Тёмный цвет':'Белый цвет';
  const shared=useContext(DrawingContext)!;
  const {keys,color,choose,collapsed,toggle}=shared;
  const {drawings,load,add,remove,edit}=store??shared;
  const rows=drawings[id]??empty;
  const priceAlerts=usePriceAlerts();
  const levels=useMemo(()=>priceAlerts.alerts.filter(alert=>alert.instrumentId===id),[priceAlerts.alerts,id]);
  const panel=useRef<HTMLDivElement>(null);
  const saving=useRef(false);
  const deleting=useRef(new Set<string>());
  const [mode,setMode]=useState<ChartTool>();
  const [pending,setPending]=useState<Coordinate>();
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    void load(id).catch(error=>{if(active) setError(error.message);});
    return ()=>{active=false;};
  },[load,id]);
  const select=useCallback((next?:ChartTool)=>{
    if(next)onDraw?.();
    setMode(next);setPending(undefined);setError('');
  },[onDraw]);
  useEffect(()=>{
    function keydown(event:KeyboardEvent) {
      if(event.defaultPrevented||event.repeat||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey) return;
      const target=event.target;
      if(target instanceof HTMLElement&&target.closest('input,textarea,select,[contenteditable]')) return;
      const chart=panel.current?.closest('[data-drawing-chart]');
      if(!chart) return;
      const hovered=document.querySelector('[data-drawing-chart]:hover');
      if(hovered?hovered!==chart:!chart.contains(document.activeElement)) return;
      const next=available.find(tool=>keys[tool]===event.code);
      if(next||event.key==='Escape'&&mode) {
        event.preventDefault();select(next);
      }
    }
    window.addEventListener('keydown',keydown);
    return ()=>window.removeEventListener('keydown',keydown);
  },[keys,mode,select,available]);

  async function save(value:Annotation) {
    if(saving.current) return;
    saving.current=true;setError('');
    try{await add(id,value);select();}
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
  async function update(drawing:Drawing,value:Annotation) {
    setError('');
    try{await edit(id,drawing,value);}
    catch(error){setError((error as Error).message);}
  }
  async function saveLevel(price:string) {
    if(saving.current)return;
    saving.current=true;setError('');
    try{await priceAlerts.create(id,price,priceAlerts.telegram.connected);select();}
    catch(error){setError((error as Error).message);}
    finally{saving.current=false;}
  }
  async function eraseLevel(alert:PriceAlert) {
    if(deleting.current.has(alert.id))return;
    deleting.current.add(alert.id);setError('');
    try{await priceAlerts.remove(alert);}
    catch(error){setError((error as Error).message);}
    finally{deleting.current.delete(alert.id);}
  }
  async function moveLevel(alert:PriceAlert,price:string) {
    setError('');
    try{await priceAlerts.update(alert,{price,enabled:alert.enabled});}
    catch(error){setError((error as Error).message);throw error;}
  }
  function place(point:Coordinate) {
    if(!mode) return;
    if(mode==='priceAlert')void saveLevel(point.price);
    else if(mode==='ray') void save({kind:'ray',from:point,color});
    else if(!pending) setPending(point);
    else if(pending.time!==point.time&&(mode!=='rectangle'||Number(pending.price)!==Number(point.price))) {
      void save({kind:mode,from:pending,to:point,color});
    }
  }
  return children({
    priceAlerts:levels,drawings:rows,draft:mode&&mode!=='priceAlert'?{kind:mode,from:pending,color}:undefined,
    onRemovePriceAlert:alert=>void eraseLevel(alert),onEditPriceAlert:moveLevel,
    onPoint:mode?place:undefined,onRemove:drawing=>void erase(drawing),onEdit:update,tools:<>
      <div className="drawing-tools" data-collapsed={collapsed} role="group" aria-label="Инструменты рисования" ref={panel}>
        <button type="button" aria-label={collapsed?'Показать инструменты':'Скрыть инструменты'} aria-expanded={!collapsed}
          data-tooltip={collapsed?'Показать инструменты':'Скрыть инструменты'} onClick={toggle}>{collapsed?'›':'‹'}</button>
        {!collapsed&&<>
          {available.map(tool=><button type="button" key={tool} aria-label={chartToolLabels[tool]} aria-pressed={mode===tool}
            data-tooltip={chartToolLabels[tool]+(keys[tool]?' · '+hotkeyLabel(keys[tool]):'')} onClick={()=>select(mode===tool?undefined:tool)}>{symbols[tool]}</button>)}
          {!onDraw&&!expanded&&<Snapshot title={id.split(':')[2]+' · '+(frame??'3m')}/>}
          {(['white','indigo'] as const).map(choice=><button type="button" className="drawing-color" key={choice}
            aria-label={choice==='white'?neutralLabel:'Фиолетовый цвет'} data-tooltip={choice==='white'?neutralLabel:'Фиолетовый цвет'}
            aria-pressed={color===choice} onClick={()=>choose(choice)}><span style={{background:drawingColors[choice]}}/></button>)}
        </>}
      </div>
      {error&&<div className="drawing-hint error" role="alert">{error}</div>}
    </>
  });
}
