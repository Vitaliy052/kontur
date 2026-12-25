import {useId,useSyncExternalStore,useState} from 'react';
import {chartFrames,type ChartFrame} from '../../../../../packages/contracts/src/time.ts';
import {chartWindowDepth} from '../../../../../packages/contracts/src/profile.ts';
import {storage} from '../../storage.ts';
import {VolumeSlider} from '../../components/VolumeSlider.tsx';
import {frameLabels} from './Timeframes.tsx';
import './layouts.css';

export const patterns=[
  ['Один график','a'],['Два рядом','ab'],['Два по вертикали','a','b'],
  ['Три рядом','abc'],['Один слева и два справа','ab','ac'],['Один сверху и два снизу','aa','bc'],
  ['Четыре поровну','ab','cd'],['Один слева и три справа','ab','ac','ad'],['Один сверху и три снизу','aaa','bcd'],['Шесть поровну','abc','def'],
] as const;
export type Layout={pattern:number;frames:ChartFrame[];x:number;y:number};
type State={smoothness:number;layout:Layout;watermark:boolean;percent:boolean;sync:boolean;presets:{name:string;layout:Layout}[];
  formationDepths:Partial<Record<4|9,number>>};
function validDepth(n?:number){
  return n!==undefined&&Number.isInteger(n)&&n>=chartWindowDepth.min&&n<=chartWindowDepth.max?n:undefined;
}
export const countFor=(p:number)=>new Set(patterns[p].slice(1).join('')).size;
const defaults:ChartFrame[]=['1m','5m','15m','1h','4h','1d'];
const key='kontur.layouts';
const limit=(v:number)=>Number.isFinite(v)?Math.max(.25,Math.min(.75,v)):.5;
function normalize(v?:Partial<Layout>&{count?:number}):Layout{
  return {pattern:Number.isInteger(v?.pattern)&&patterns[v!.pattern!]?v!.pattern!:([6,0,1,5,6][v?.count??4]??6),
    x:limit(v?.x??.5),y:limit(v?.y??.5),frames:defaults.map((f,i)=>chartFrames.find(value=>value===v?.frames?.[i])??f)};
}
function read():State{
  try{
    const v=JSON.parse(storage.getItem(key)??'{}') as Partial<State>&{expanded?:Layout;watch?:Layout;linked?:boolean};
    const watch=v.watch??(v.layout?undefined:JSON.parse(storage.getItem('kontur.watch.chartLayout')??'null'));
    const layout=normalize(v.layout??(v.linked?v.expanded??watch:watch??v.expanded));
    const presets=(v.presets??[]).map(p=>({name:String(p.name),layout:normalize(p.layout)}));
    const previous=v.linked?v.watch:v.expanded;
    if(!v.layout&&previous){
      const other=normalize(previous);
      if(![layout,...presets.map(p=>p.layout)].some(item=>JSON.stringify(item)===JSON.stringify(other))){
        const title=v.linked?'Прежняя сетка списка':'Прежняя сетка мульти-ТФ';
        let name=title;
        for(let i=2;presets.some(p=>p.name===name);i++)name=title+' '+i;
        presets.push({name,layout:other});
      }
    }
    return {layout,presets,smoothness:Number.isFinite(v.smoothness)?Math.max(0,Math.min(100,v.smoothness!)):50,
      formationDepths:{4:validDepth(v.formationDepths?.[4]),9:validDepth(v.formationDepths?.[9])},
      watermark:v.watermark??true,sync:v.sync??true,percent:v.percent??true};
  }catch{return {smoothness:50,watermark:true,sync:true,percent:true,layout:normalize(),presets:[],formationDepths:{}};}
}
let state=read();
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};}
function update(patch:Partial<State>){
  state={...state,...patch};
  storage.setItem(key,JSON.stringify(state));
  listeners.forEach(fn=>fn());
}
export function chartPreferences(){return state;}
export function FormationDepthFields(){
  const {formationDepths}=useSyncExternalStore(subscribe,chartPreferences);
  return <>{([4,9] as const).map(slots=><label key={slots}>Формации {slots===4?'2×2':'3×3'}
    <input type="number" placeholder="Авто" min={chartWindowDepth.min} max={chartWindowDepth.max}
      defaultValue={formationDepths[slots]??''} onChange={event=>{
        const input=event.currentTarget;
        if(input.validity.valid)update({formationDepths:{...state.formationDepths,[slots]:validDepth(input.valueAsNumber)}});
      }}/>
  </label>)}</>;
}
export function useLayout(){
  const settings=useSyncExternalStore(subscribe,chartPreferences);
  const layout=settings.layout;
  const change=(patch:Partial<Layout>)=>update({layout:{...state.layout,...patch}});
  const setFrame=(index:number,frame:ChartFrame)=>change({frames:layout.frames.map((saved,i)=>i===index?frame:saved)});
  return {settings,layout,change,setFrame,frames:layout.frames.slice(0,countFor(layout.pattern))};
}
function Preview({pattern}:{pattern:number}){
  const rows=patterns[pattern].slice(1);
  return <i className="layout-preview" style={{gridTemplateAreas:rows.map(r=>'"'+r.split('').join(' ')+'"').join(' ')}}>
    {Array.from(new Set(rows.join(''))).map(c=><i style={{gridArea:c}} key={c}/>)}
  </i>;
}
function Choices({close}:{close?:()=>void}){
  const {layout,settings,change}=useLayout();
  return <><div className="layout-choices">{patterns.map(([name],pattern)=><button type="button" key={name}
    aria-label={name} title={name} aria-pressed={layout.pattern===pattern}
    onClick={()=>{change({pattern,x:[4,7].includes(pattern) ? .62 : .5,y:[5,8].includes(pattern) ? .6 : .5});close?.();}}>
    <Preview pattern={pattern}/></button>)}</div>
    {settings.presets.length>0&&<div className="layout-presets">{settings.presets.map(p=><button type="button" key={p.name}
      onClick={()=>{change(p.layout);close?.();}}>{p.name}</button>)}</div>}</>;
}
export function LayoutPicker(){
  const id=useId();
  const {layout}=useLayout();
  return <div className="watch-picker watch-picker-end">
    <button type="button" className="watch-picker-toggle" aria-label="Расположение графиков" data-tooltip={patterns[layout.pattern][0]} popoverTarget={id}>
      <Preview pattern={layout.pattern}/><span className="watch-picker-chevron"/></button>
    <div id={id} popover="auto" className="watch-picker-popover layout-popup"><Choices close={()=>document.getElementById(id)?.hidePopover()}/></div>
  </div>;
}
export function LayoutEditor({compact=false}:{compact?:boolean}){
  const {settings,layout,frames,setFrame}=useLayout();
  const [name,setName]=useState('');
  return <div className="layout-editor">
    {!compact&&<h3>Сетка списка наблюдения и мульти-ТФ</h3>}
    <Choices/>
    <div className="layout-frames">{frames.map((f,i)=><label key={i}>{i+1}
      <select value={f} onChange={e=>setFrame(i,e.target.value as ChartFrame)}>{chartFrames.map(value=>
        <option value={value} key={value}>{frameLabels[value]}</option>)}</select></label>)}</div>
    <div className="layout-save"><input value={name} maxLength={26} placeholder="Название профиля" onChange={e=>setName(e.target.value)}/>
      <button type="button" disabled={!name.trim()||settings.presets.some(p=>p.name===name.trim())} onClick={()=>{
        update({presets:[...settings.presets,{name:name.trim(),layout}]});setName('');
      }}>Сохранить профиль</button></div>
  </div>;
}
export function LayoutSettings(){
  const {settings}=useLayout();
  return <div className="layout-settings">
    <div className="zoom-setting">
      <label htmlFor="zoom-smoothness">Плавность масштаба <strong>{settings.smoothness}%</strong></label>
      <VolumeSlider id="zoom-smoothness" label="Плавность масштаба" step={5}
        value={settings.smoothness} onChange={smoothness=>update({smoothness})}/>
      <div><small>Мгновенно</small><button type="button" onClick={()=>update({smoothness:50})}>Сбросить до 50%</button><small>Плавно</small></div>
      {window.matchMedia('(prefers-reduced-motion: reduce)').matches&&<small>Системная настройка уменьшения движения отключает анимацию.</small>}
    </div>
    <label><input type="checkbox" checked={settings.percent} onChange={e=>update({percent:e.target.checked})}/> Расстояние от цены до курсора, %</label>
    <label><input type="checkbox" checked={settings.sync} onChange={e=>update({sync:e.target.checked})}/> Синхронизировать перекрестие по времени</label>
    <label><input type="checkbox" checked={settings.watermark} onChange={e=>update({watermark:e.target.checked})}/> Тикер и таймфрейм на фоне карточек</label>
    <LayoutEditor/>
    {settings.presets.length>0&&<details><summary>Удалить профиль</summary>{settings.presets.map(p=><button type="button" key={p.name}
      onClick={()=>update({presets:settings.presets.filter(x=>x!==p)})}>{p.name} ×</button>)}</details>}
    <small>Эти настройки сохраняются сразу в текущем браузере.</small>
  </div>;
}
