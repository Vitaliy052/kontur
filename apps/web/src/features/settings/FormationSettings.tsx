import {useState} from 'react';
import {minTrendMove} from '../../../../../packages/contracts/src/formations.ts';
import {defaults,saveFilters,useFilters,type Filters} from '../formations/filters.ts';

export function FormationSettings(){
  const filters=useFilters();
  const [value,setValue]=useState(filters);
  const [message,setMessage]=useState('');
  function update(patch:Partial<Filters>){setMessage('');setValue({...value,...patch});}
  function apply(next:Filters){
    if(next.min>next.max){setMessage('Минимальный возраст превышает максимальный.');return;}
    setValue(next);
    setMessage(saveFilters(next)?'Фильтры применены':'Применено до перезагрузки. Хранилище браузера недоступно.');
  }
  function field(key:'min'|'max'|'day'|'quarter'|'contacts'|'distance'|'score'|'move',label:string,min:number,max?:number,step=1){
    return <label>{label}<input type="number" required min={min} max={max} step={step} value={Number.isNaN(value[key])?'':value[key]}
      onChange={e=>update({[key]:e.target.valueAsNumber})}/></label>;
  }
  return <form className="settings formation-settings" onSubmit={e=>{e.preventDefault();apply(value);}}>
    <section className="settings-block">
      <div className="section-title"><h2>Все формации</h2></div>
      <p>Поиск идёт по контрактам, на которые подписан скринер. Фильтры действуют только на вкладке «Формации» в этом браузере.</p>
      <p>Для всех формаций исключаем графики с частыми разрывами и плоскими свечами за последние 30 минут. Оборот должен быть от 1 000 USDT хотя бы в 8 из последних 15 минут.</p>
      <div className="fields formation-fields">
        <label>Биржа<select value={value.venue} onChange={e=>update({venue:e.target.value as Filters['venue']})}>
          <option value="all">Все биржи</option><option value="binance">Binance</option><option value="bybit">Bybit</option></select></label>
        {field('day','Оборот за 24 ч, USDT',0)}
        {field('quarter','Оборот за 15 мин, USDT',0)}
      </div>
    </section>
    <section className="settings-block">
      <h3>Тренды · 3 мин</h3>
      <div className="fields formation-fields">
        <label>Направление тренда<select value={value.direction} onChange={e=>update({direction:e.target.value as Filters['direction']})}>
          <option value="all">Оба направления</option><option value="up">↗ Рост</option><option value="down">↘ Падение</option></select></label>
        {field('move','Ход до экстремума от, %',minTrendMove,undefined,.1)}
      </div>
      <p>Точка отмечает трёхминутную свечу, в которой скринер впервые распознал тренд с вашими фильтрами. Время сигнала указано по Москве с точностью до минуты. «По истории» означает, что момент восстановлен при прогреве. Проценты считаем от начала движения.</p>
      <label className="trend-surge"><input type="checkbox" checked={value.surge} onChange={e=>update({surge:e.target.checked})}/>
        Показывать тренды при всплеске оборота</label>
      <p>Можно увидеть монету до достижения суточного порога. Нужны от 3 млн USDT за сутки и за 15 минут одновременно от 500 тыс. USDT и от 10% суточного оборота. Ваш минимум за 15 минут сохраняется.</p>
      <p>«Старт» — первые 7–25 минут при ходе менее 8%. Для «Отката» нужны два закрытия из трёх с возвратом от 18% хода или одно от 25%. «Пауза» — диапазон сузился или экстремум давно не обновлялся.</p>
    </section>
    <section className="settings-block">
      <h3>Наклонные · 1 мин</h3>
      <div className="fields formation-fields">
        <label>Направление наклонной<select value={value.side} onChange={e=>update({side:e.target.value as Filters['side']})}>
          <option value="all">Оба направления</option><option value="support">↗ Поддержка</option><option value="resistance">↘ Сопротивление</option></select></label>
        {field('min','Возраст от, мин',15,360)}
        {field('max','Возраст до, мин',15,360)}
        {field('distance','До линии, не более %',.01,3,.01)}
      </div>
    </section>
    <section className="settings-block">
      <h3>Только для сформированных</h3>
      <div className="fields formation-fields">
        {field('contacts','Минимум касаний',3,72)}
        {field('score','Качество от, баллов из 100',0,100)}
      </div>
      <p>Балл описывает геометрию наклонной. Для подхода к третьему касанию оценка ещё не выставляется.</p>
    </section>
    <div className="settings-actions"><button className="primary" type="submit">Применить фильтры</button>
      <button type="button" onClick={()=>apply(defaults)}>Сбросить</button><span role="status">{message}</span></div>
  </form>;
}
