import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';

export function SignalCardHeader({identity,actions,label,onOpen}:{
  identity:ReactNode;actions:ReactNode;label?:string;onOpen:()=>void;
}) {
  const head=useRef<HTMLDivElement>(null);
  const [inline,setInline]=useState(false);
  useLayoutEffect(()=>{
    const node=head.current;
    if(!node||!label){setInline(false);return;}
    const identity=node.querySelector<HTMLElement>('.identity')!;
    const actions=node.querySelector<HTMLElement>('.card-actions')!;
    const text=node.querySelector<HTMLElement>('.evidence-label')!;
    const measure=()=>{
      const style=getComputedStyle(node);
      const available=node.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
      const required=identity.scrollWidth+actions.scrollWidth+text.getBoundingClientRect().width+2*parseFloat(style.columnGap);
      setInline(required+2<=available);
    };
    const observer=new ResizeObserver(measure);
    [node,identity,actions,text].forEach(element=>observer.observe(element));
    measure();return ()=>observer.disconnect();
  },[label]);
  return <div ref={head} className="card-head" data-inline={inline}>
    <div className="identity">{identity}</div>
    {label&&<button className="evidence" data-tooltip={label} onClick={onOpen}><span className="evidence-label">{label}</span></button>}
    <div className="card-actions">{actions}</div>
  </div>;
}
