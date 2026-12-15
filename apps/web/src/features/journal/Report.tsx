import {useEffect,useRef,useState} from 'react';
import {calendarCells} from '../listings/listing-agenda.ts';
import {amount,dailyStats,dayKey,shiftDay,shortDate,summarize,direction,duration,fmt,showRatio,time,type Summary,type Trade} from './journal.ts';

export type ReportData={title:string;summary:Summary;week?:string;month?:string;trade?:Trade;filtered?:boolean};
const up='#66e5ba',down='#ff7a91',gold='#ffd080',text='#eaf2ff',muted='#a3b4c7',panel='#16232f';
const color=(n:number)=>n<0?down:n>0?up:text;

export function drawReport(canvas:HTMLCanvasElement,data:ReportData,deposit:number,nick:string) {
  const {summary:s,month,trade,week}=data;
  const show=(n:number)=>amount(n,deposit)+(deposit?'':' USDT');
  canvas.width=1200;canvas.height=month?1240:trade?674:week?1330:1020;
  const c=canvas.getContext('2d')!;
  function box(x:number,y:number,w:number,h:number,fill:string,r=10) {
    c.fillStyle=fill;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();
  }
  function label(value:string,x:number,y:number,size:number,fill=text,width=1090,bold=false) {
    c.fillStyle=fill;c.font=(bold?'650 ':'400 ')+size+'px "Segoe UI",sans-serif';c.fillText(value,x,y,width);
  }
  box(0,0,1200,canvas.height,'#0c141d',0);
  box(48,43,38,38,'#204439');label('К',59,71,24,up,30,true);
  label('Контур  /  Дневник',100,70,23,up,360,true);label(nick,760,70,24,text,380,true);
  label(data.title,48,148,42,text,1104,true);
  label('Чистый результат',48,216,22,muted);label(show(s.pnl),48,282,53,color(s.pnl),474,true);
  const items=trade?
    [['Сторона',direction(trade)],['Вход',time(trade.openedAt)],['Выход',time(trade.closedAt!)],['В позиции',duration(s.held)]]:
    [['Сделок',String(s.count)],['Винрейт',fmt(s.winrate)+'%'],['Профит-фактор',showRatio(s.factor)],['Просадка',show(-s.drawdown)]];
  items.forEach(([name,value],i)=>{
    const x=555+(i%2)*304,y=205+78*Math.floor(i/2);
    label(name,x,y,20,muted);label(value,x,y+34,28,text,278,true);
  });
  const stats=dailyStats(s.trades);
  if(month) {
    const days=new Map(stats.days.map(d=>[d.key,d]));
    const cells=calendarCells(month);
    const height=655/(cells.length/7);
    ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].forEach((d,i)=>label(d,58+i*159,393,22,muted));
    cells.forEach(({key,day,inMonth},i)=>{
      if(!inMonth)return;
      const x=48+(i%7)*159,y=414+Math.floor(i/7)*height,d=days.get(key);
      box(x,y,150,height-8,d?.pnl?d.pnl>0?'#153b33':'#42232e':panel);
      label(String(day),x+12,y+28,19,muted);
      if(d){
        label(amount(d.pnl,deposit),x+12,y+60,24,color(d.pnl),126,true);
        label('Сделок '+d.count,x+12,y+86,17,muted);
      }
    });
    label('Торговых дней  '+stats.days.length,48,1127,25);
    label('В плюсе  '+stats.green,480,1127,25,up);label('В минусе  '+stats.red,855,1127,25,down);
  }else if(trade){
    [['До расходов',s.gross],['Комиссии',s.fees],['Фандинг',s.funding]].forEach(([name,value],i)=>{
      box(48+i*370,390,360,122,panel);label(String(name),68+i*370,431,21,muted);label(show(Number(value)),68+i*370,482,32,text,320,true);
    });
  }else{
    (['pnl','fees'] as const).forEach((key,i)=>{
      const x=48+i*558,values=[0,...s.curve.map(v=>v[key])],max=values.reduce((a,b)=>Math.max(a,b)),min=values.reduce((a,b)=>Math.min(a,b));
      const ink=i?gold:color(s.pnl);
      box(x,365,544,246,panel);
      label(i?'Комиссии':'Накопленная прибыль',x+18,404,21,muted);
      label(show(s[key]),x+18,448,29,ink,490,true);
      c.strokeStyle=ink;c.lineWidth=3;c.beginPath();
      values.forEach((v,j)=>c.lineTo(x+18+j*508/(values.length-1),584-105*(v-min)/(max-min||1)));c.stroke();
    });
    [s.best,s.worst].forEach((group,i)=>{
      const x=48+i*558;
      label(i?'Самые убыточные':'Самые прибыльные',x,676,23,muted);
      group.forEach((t,j)=>{
        label(t.symbol+' · '+direction(t),x,721+43*j,22,text,274);
        label(show(t.pnl),x+293,721+43*j,23,color(t.pnl),246,true);
      });
      if(!group.length)label('—',x,721,22,muted);
    });
  }
  if(week){
    for(let i=0;i<7;i++){
      const key=shiftDay(week,i),d=summarize(s.trades.filter(t=>dayKey(t.closedAt!)===key));
      const x=48+(i%4)*279,y=956+Math.floor(i/4)*149;
      box(x,y,266,138,panel);
      label(['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][i]+'  '+shortDate(key),x+14,y+32,20,muted);
      label(d.count?show(d.pnl):'—',x+14,y+75,28,color(d.pnl),234,true);
      label(d.count?'Сделок '+d.count+'  ·  '+fmt(d.winrate)+'% в плюс':'Без сделок',x+14,y+110,17,muted,235);
    }
  }
  label((deposit?'% от указанного депозита':'Суммы в USDT')+'   ·   МСК'+(data.filtered?'   ·   С фильтрами':''),48,canvas.height-42,21,muted);
}

export function Report({data,deposit,onClose}:{data:ReportData;deposit:number;onClose:()=>void}) {
  const [copied,setCopied]=useState('');
  async function copy(){
    canvas.current?.toBlob(async blob=>{
      try{
        if(!blob)throw Error();
        await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
        setCopied('Скопировано');
      }catch{setCopied('Копирование недоступно. Скачайте PNG.');}
    });
  }
  const [nick,setNick]=useState('');
  const [privateMode,setPrivate]=useState(deposit>0);
  const [base,setBase]=useState(deposit?String(deposit):'');
  const dialog=useRef<HTMLDialogElement>(null),canvas=useRef<HTMLCanvasElement>(null);
  const valid=!privateMode||+base>0&&Number.isFinite(+base);
  useEffect(()=>{dialog.current?.showModal();},[]);
  useEffect(()=>{
    if(valid&&canvas.current)drawReport(canvas.current,data,privateMode?+base:0,nick);
  },[data,privateMode,nick,base,valid]);
  function download(){
    const a=document.createElement('a');
    a.download='kontur-'+dayKey(data.summary.trades.at(-1)!.closedAt!)+'.png';
    a.href=canvas.current!.toDataURL();a.click();
  }
  return <dialog ref={dialog} className="j-dialog" onClose={onClose} aria-label="Отчёт PNG">
    <div className="j-stack">
      <div className="j-between"><h2>Отчёт PNG</h2><button onClick={onClose}>Закрыть</button></div>
      <div className="j-row">
        <input aria-label="Ник" placeholder="Ник (необязательно)" value={nick} maxLength={32} onChange={e=>setNick(e.target.value)}/>
        <label><input type="checkbox" checked={privateMode} onChange={e=>setPrivate(e.target.checked)}/> Только проценты</label>
        {privateMode&&<input type="number" step="any" min="0" placeholder="Депозит, USDT" aria-label="Депозит для отчёта" value={base} onChange={e=>setBase(e.target.value)}/>}
        <button type="button" disabled={!valid} onClick={copy}>Копировать</button>
        {copied&&<small role="status">{copied}</small>}
        <button className="primary" disabled={!valid} onClick={download}>Скачать PNG</button>
      </div>
      <small>Без названий счетов, заметок, объёмов и ключей. {privateMode?'Все суммы пересчитаны в проценты.':'Суммы видны в USDT.'}</small>
      {valid?<canvas ref={canvas} aria-label="Предпросмотр отчёта"/>:<p>Укажите депозит на начало периода в USDT.</p>}
    </div>
  </dialog>;
}
