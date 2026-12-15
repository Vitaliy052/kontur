import {useState} from 'react';
export function Snapshot({title}:{title:string}){
  const [message,setMessage]=useState('');
  return <button type="button" className="snapshot" data-tooltip={message||'Копировать снимок графика · Shift для скачивания'} aria-label="Снимок графика"
    onClick={async event=>{
      const root=event.currentTarget.closest('.watch-plot,.inspector,.expanded-instrument,.market-grid-card,.signal-card');
      const surface=root?.querySelector('.chart-surface');
      const download=event.shiftKey;
      let image:HTMLCanvasElement|undefined;
      const feedback=(label:string)=>{setMessage(label);setTimeout(()=>setMessage(''),2200);};
      surface?.dispatchEvent(new CustomEvent('kontur-snapshot',{detail:(source:HTMLCanvasElement)=>{image=source;}}));
      if(!image)return feedback('График загружается');
      const canvas=document.createElement('canvas');
      canvas.width=image.width;canvas.height=image.height+36;
      const ctx=canvas.getContext('2d')!;
      ctx.fillStyle=getComputedStyle(document.documentElement).backgroundColor;
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.fillStyle=getComputedStyle(document.documentElement).color;
      ctx.font='600 15px system-ui';ctx.fillText('Контур   /   '+title,12,23);
      ctx.drawImage(image,0,36);
      canvas.toBlob(async blob=>{
        if(!blob)return feedback('Ошибка снимка');
        if(!download)try{
          await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
          feedback('Скопировано');return;
        }catch{/* Clipboard access can be disabled. */}
        const link=document.createElement('a');
        link.href=URL.createObjectURL(blob);link.download=title.replace(/[^\p{L}\d]+/gu,'-')+'.png';link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),10000);feedback('Сохранено');
      });
    }}>
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M3 6h4l2-3h6l2 3h4v14H3Z"/><circle cx="12" cy="13" r="4"/></svg>
    {message&&<span role="status">{message}</span>}
  </button>;
}
