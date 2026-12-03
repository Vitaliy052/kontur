import {useId,useRef} from 'react';

export function ChartOptionPicker<Value extends string|number>({label,value,options,onChange,end=false}:{
  label:string;value:Value;options:readonly {value:Value;label:string;shortLabel?:string}[];
  onChange:(value:Value)=>void;end?:boolean;
}){
  const id=useId();
  const popup=useRef<HTMLDivElement>(null);
  const selected=options.find(option=>option.value===value)?.label;
  return <div className={'watch-picker'+(end?' watch-picker-end':'')}>
    <button type="button" className="watch-picker-toggle" aria-label={label+' · '+selected} popoverTarget={id}>
      {selected}<span className="watch-picker-chevron" aria-hidden="true"/>
    </button>
    <div id={id} ref={popup} popover="auto" className="watch-picker-popover">
      <div className="segment" role="group" aria-label={label}>
        {options.map(option=><button type="button" key={option.value} aria-pressed={option.value===value}
          aria-label={option.shortLabel===undefined?undefined:option.label} onClick={()=>{
            popup.current?.hidePopover();
            onChange(option.value);
          }}>{option.shortLabel??option.label}</button>)}
      </div>
    </div>
  </div>;
}
