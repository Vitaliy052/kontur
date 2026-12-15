import {useLayoutEffect,useState} from 'react';
import type {CSSProperties} from 'react';

// Measure the space left by the actual header and controls, including wrapped rows.
export function useChartGridLayout(slots:4|9) {
  const [node,setNode]=useState<HTMLElement|null>(null);
  const [layout,setLayout]=useState({columns:slots===4?2:3,rows:slots===4?2:3,capacity:slots as number,compact:false});
  useLayoutEffect(()=>{
    if(!node)return;
    const measure=()=>{
      const narrow=window.innerWidth<=1050||node.clientWidth<940;
      const columns=narrow?(window.innerWidth<=630||node.clientWidth<605?1:2):slots===4?2:3;
      const fullRows=Math.ceil(slots/columns);
      const minHeight=columns===1?270:narrow?230:150;
      const rows=Math.min(fullRows,Math.max(1,Math.floor(node.clientHeight/minHeight)));
      const compact=narrow||rows<fullRows;
      const next={columns,rows,capacity:Math.min(slots,columns*rows),compact};
      setLayout(old=>Object.keys(next).every(key=>old[key as keyof typeof old]===next[key as keyof typeof next])?old:next);
    };
    measure();
    const observer=new ResizeObserver(measure);observer.observe(node);
    window.addEventListener('resize',measure);
    return ()=>{observer.disconnect();window.removeEventListener('resize',measure);};
  },[node,slots]);
  return {...layout,ref:setNode,style:{'--grid-columns':layout.columns,'--grid-rows':layout.rows} as CSSProperties};
}
