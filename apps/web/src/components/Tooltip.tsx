import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import './tooltip.css';

type Hint={anchor:HTMLElement;text:string};
function TooltipBubble({anchor,text,id}:{anchor:HTMLElement;text:string;id:string}) {
  const ref=useRef<HTMLDivElement>(null);
  const [position,setPosition]=useState<{left:number;top:number;arrow:number;below:boolean}>();
  useLayoutEffect(()=>{
    const tip=ref.current;if(!tip)return;
    const target=anchor.getBoundingClientRect(),box=tip.getBoundingClientRect();
    const left=Math.max(8,Math.min(innerWidth-box.width-8,target.left+target.width/2-box.width/2));
    const below=target.top<box.height+16;
    const top=Math.max(8,Math.min(innerHeight-box.height-8,below?target.bottom+8:target.top-box.height-8));
    setPosition({left,top,below,arrow:Math.max(10,Math.min(box.width-10,target.left+target.width/2-left))});
  },[anchor,text]);
  return createPortal(<div ref={ref} id={id} role="tooltip" className="metric-hint app-tooltip"
    data-placement={position?.below?'below':'above'} style={{left:position?.left??0,top:position?.top??0,
      visibility:position?'visible':'hidden','--tooltip-arrow':(position?.arrow??16)+'px'} as React.CSSProperties}>{text}</div>,anchor.closest('dialog')??document.body);
}

/** One delegated tooltip layer for native controls, metrics, and dynamically opened charts. */
export function TooltipProvider({children}:{children:ReactNode}) {
  const id=useId(),[hint,setHint]=useState<Hint>();
  useEffect(()=>{
    let anchor:HTMLElement|undefined,timer:ReturnType<typeof setTimeout>|undefined,keyboard=true;
    const unlink=()=>{
      if(!anchor)return;
      const other=(anchor.getAttribute('aria-describedby')??'').split(/\s+/).filter(value=>value&&value!==id);
      if(other.length)anchor.setAttribute('aria-describedby',other.join(' '));else anchor.removeAttribute('aria-describedby');
    };
    const hide=()=>{clearTimeout(timer);observer.disconnect();unlink();anchor=undefined;setHint(undefined);};
    const observer=new MutationObserver(()=>{
      if(!anchor)return;
      const dialog=anchor.closest('dialog');
      if(!anchor.isConnected||dialog&&!dialog.open){hide();return;}
      const text=anchor.dataset.tooltip?.trim();
      if(!text){hide();return;}
      setHint(old=>old&&old.text!==text?{anchor:anchor!,text}:old);
    });
    function target(value:EventTarget|null){
      const element=value instanceof Element?value.closest('[data-tooltip],[title]'):null;
      return element instanceof HTMLElement?element:undefined;
    }
    function show(element:HTMLElement|undefined){
      if(!element||element.matches(':disabled')){hide();return;}
      if(anchor===element)return;
      hide();
      // Also handle third-party controls without letting the browser show a second native bubble.
      const text=(element.dataset.tooltip??element.getAttribute('title'))?.trim();
      if(!text)return;
      element.dataset.tooltip=text;element.removeAttribute('title');anchor=element;
      observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-tooltip','open']});
      timer=setTimeout(()=>{
        if(anchor!==element||!element.isConnected)return;
        const other=element.getAttribute('aria-describedby');
        element.setAttribute('aria-describedby',[...(other??'').split(/\s+/).filter(Boolean),id].join(' '));
        setHint({anchor:element,text:element.dataset.tooltip??text});
      },150);
    }
    const over=(event:PointerEvent)=>{if(event.pointerType!=='touch')show(target(event.target));};
    const out=(event:PointerEvent)=>{if(anchor&&(!(event.relatedTarget instanceof Node)||!anchor.contains(event.relatedTarget)))hide();};
    const focus=(event:FocusEvent)=>{const element=target(event.target);if(keyboard)show(element);else if(!element)hide();};
    const blur=()=>hide();
    const down=()=>{keyboard=false;hide();};
    const key=(event:KeyboardEvent)=>{
      keyboard=true;
      if(event.key==='Escape'&&anchor){hide();event.preventDefault();event.stopPropagation();}
    };
    document.addEventListener('pointerover',over,true);document.addEventListener('pointerout',out,true);
    document.addEventListener('focusin',focus,true);document.addEventListener('focusout',blur,true);
    document.addEventListener('pointerdown',down,true);document.addEventListener('keydown',key,true);
    window.addEventListener('scroll',hide,true);window.addEventListener('resize',hide);window.addEventListener('blur',hide);
    return ()=>{
      clearTimeout(timer);observer.disconnect();unlink();
      document.removeEventListener('pointerover',over,true);document.removeEventListener('pointerout',out,true);
      document.removeEventListener('focusin',focus,true);document.removeEventListener('focusout',blur,true);
      document.removeEventListener('pointerdown',down,true);document.removeEventListener('keydown',key,true);
      window.removeEventListener('scroll',hide,true);window.removeEventListener('resize',hide);window.removeEventListener('blur',hide);
    };
  },[id]);
  return <>{children}{hint&&<TooltipBubble {...hint} id={id}/>}</>;
}
