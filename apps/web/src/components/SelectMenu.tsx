import {useId,useRef,useState} from 'react';
import './select-menu.css';

export function SelectMenu<Value extends string>({label,value,options,onChange}:{
  label:string;value:Value;options:readonly {value:Value;label:string}[];onChange:(value:Value)=>void;
}) {
  const id=useId(),popup=useRef<HTMLDivElement>(null),toggle=useRef<HTMLButtonElement>(null);
  const [open,setOpen]=useState(false);
  const selected=options.find(option=>option.value===value);
  return <div className="select-menu">
    <button ref={toggle} type="button" className="select-menu-toggle" role="combobox" aria-label={label}
      aria-haspopup="listbox" aria-controls={id} aria-expanded={open} popoverTarget={id}
      onKeyDown={event=>{if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault();popup.current?.showPopover();
      }}}>{selected?.label}<span aria-hidden="true" className="select-menu-chevron"/></button>
    <div ref={popup} id={id} popover="auto" role="listbox" aria-label={label} className="select-menu-options"
      onToggle={event=>{
        const opened=event.currentTarget.matches(':popover-open');setOpen(opened);
        if(opened)popup.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      }} onKeyDown={event=>{
        const keys=['ArrowDown','ArrowUp','Home','End'];if(!keys.includes(event.key))return;
        event.preventDefault();const rows=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'));
        const index=rows.indexOf(document.activeElement as HTMLButtonElement);
        const next=event.key==='Home'?0:event.key==='End'?rows.length-1:(index+(event.key==='ArrowDown'?1:-1)+rows.length)%rows.length;
        rows[next]?.focus();
      }}>
      {options.map(option=><button type="button" role="option" tabIndex={-1} aria-selected={value===option.value}
        key={option.value} onClick={()=>{popup.current?.hidePopover();toggle.current?.focus();onChange(option.value);}}>
        <span>{option.label}</span><span className="select-menu-check" aria-hidden="true">{value===option.value?'✓':''}</span>
      </button>)}
    </div>
  </div>;
}
