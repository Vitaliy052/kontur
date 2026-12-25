import {densityDefaults,densityMinimum,isDensitySymbol,type DensityConfig} from '../../../../../packages/contracts/src/density.ts';
import {VolumeSlider} from '../../components/VolumeSlider.tsx';
import {playTone} from '../../notification-audio.ts';

export function DensitySettings({value:c,change}:{value:DensityConfig;change:(c:DensityConfig)=>void}){
  const patch=(p:Partial<DensityConfig>)=>change({...c,...p});
  type NumberKey={[K in keyof DensityConfig]:DensityConfig[K] extends number?K:never}[keyof DensityConfig];
  function field(key:NumberKey,label:string,min=0,max=1e13,step:number|'any'=1){
    return <label>{label}<input type="number" required min={min} max={max} step={step} value={Number.isNaN(c[key])?'':c[key]}
      onChange={event=>patch({[key]:event.target.valueAsNumber})}/></label>;
  }
  function toggle(key:'enabled'|'adaptiveDistance'|'quality'|'sound'|'overlays'|'makerFilter'|'mirror'|'ladder'|'following'|'arrival'|'arrivalSound',text:string){
    return <label className="check"><input type="checkbox" checked={c[key]} onChange={e=>patch({[key]:e.target.checked})}/>{text}</label>;
  }
  return <>
    <section className="settings-block density-options">
      <div className="section-title"><h2>Плотности · Binance Futures</h2>
        <button type="button" onClick={()=>change(structuredClone(densityDefaults))}>Сбросить плотности</button></div>
      {toggle('enabled','Сканировать стаканы Binance')}
      <p>После запуска нужна минута сделок. Стаканы подключаются постепенно. В локальном режиме они отключены.</p>
      <div className="segment" role="group" aria-label="Охват рынка">
        <button type="button" aria-pressed={c.scope==='wide'} onClick={()=>patch({scope:'wide'})}>Широкий охват</button>
        <button type="button" aria-pressed={c.scope==='strict'} onClick={()=>patch({scope:'strict'})}>Только In Play</button>
      </div>
      {c.scope==='wide'&&<>
        <p>В первую очередь берём In Play по обороту за сутки, 15 минут и NATR. Свободные места заполняем по сделкам последней минуты. Проверяем качество свечей по мере загрузки истории.</p>
        <div className="fields">
          {field('minuteTurnover','Для остальных · оборот за минуту от, USDT')}
          {field('minuteTrades','Агрегированных сделок за минуту от',0,1000000)}
        </div>
      </>}
      <div className="fields">
        {field('limit','Лимит монет',1,250)}{field('day','Оборот 24 ч от, USDT')}{field('quarter','Оборот 15 мин от, USDT')}
        {field('natr','NATR 5м (14) от, %',0,100,'any')}{field('rotationSec','Пересмотр списка, с',15,3600)}{field('graceMin','Задержка исключения, мин',0,120)}
      </div>
      {toggle('quality','Исключать графики с разрывами и плоскими свечами')}
      <label className="density-pins">Закрепить вне отбора, через запятую
        <input placeholder="INITUSDT, SKYAIUSDT" value={c.pins.join(',')}
          onChange={e=>patch({pins:e.target.value.toUpperCase().replace(/\s+/g,'').split(',').filter((s,i,a)=>s||i===a.length-1&&i>0)})}
          onBlur={()=>patch({pins:[...new Set(c.pins.filter(Boolean).map(s=>s.endsWith('USDT')?s:s+'USDT').filter(isDensitySymbol))]})}/></label>
      <p>BTC и ETH исключены из поиска плотностей даже при закреплении. Закреплённые монеты занимают места в лимите. Для остальных действуют также общие фильтры Binance в разделе «Биржи».</p>
    </section>
    <section className="settings-block density-options">
      <h3>Расстояние до плотности</h3>
      <div className="fields density-search">{field('distance','Граница поиска в стакане, %',.01,20,'any')}</div>
      {toggle('adaptiveDistance','Учитывать движение цены каждой монеты')}
      <fieldset disabled={!c.adaptiveDistance}>
        <div className="fields">
          {field('distanceCap','Максимум для показа, %',.01,20,'any')}
          {field('natrMultiple','Множитель NATR 5м',.1,10,'any')}
          {field('rangeMinutes','Период движения, мин',1,15)}
          {field('rangeMultiple','Множитель размаха цены',.1,10,'any')}
        </div>
      </fieldset>
      {c.adaptiveDistance?<p>Для списка, графиков и сигналов действует самый строгий предел. Например, при размахе 0,16% и множителе 1,25 покажем уровни до 0,2% или ближе, если другие ограничения строже. Пока нет NATR, используем остальные ограничения. Дальние уровни видны в разделе «Скрыто фильтрами».</p>
        :<p>Для списка, графиков и сигналов действует одна граница поиска для всех монет.</p>}
    </section>
    <section className="settings-block density-options">
      <h3>Качество плотностей</h3>
      <div className="fields">
        {field('minScore','Минимум баллов из 100',0,100)}
        {field('perCoin','Уровней на монету',0,50)}
      </div>
      <p>Оставляем лучшие уровни с обеих сторон вместе. Ноль снимает соответствующее ограничение. Отбор действует в списке, на графиках и для звука.</p>
      <details>
        <summary>Как начислять баллы</summary>
        <p>Вес определяет вклад признака. Веса пересчитываются на 100 баллов. До цели баллы растут пропорционально, выше цели остаются на максимуме.</p>
        <div className="fields density-weights">
          <b>Признак</b><b>Цель для полного веса</b><b>Вес</b>
          <span>Сумма к порогу</span>{field('strengthTarget','Порог, ×',1,1000,'any')}{field('strengthWeight','Вес суммы',0,100)}
          <span>К соседним ценам</span>{field('ratioTarget','Медиана, ×',1,10000,'any')}{field('ratioWeight','Вес соседей',0,100)}
          <span>Размер в стакане</span><span>Крупнейшая подтверждённая зона монеты</span>{field('largestWeight','Вес размера',0,100)}
          <span>На одной цене</span>{field('ageTarget','Возраст, с',1,86400)}{field('ageWeight','Вес возраста',0,100)}
          <span>Встречный оборот</span>{field('flowTarget','Эквивалент, с',1,86400)}{field('flowWeight','Вес оборота',0,100)}
          <span>Удержание у цены</span>{field('holdTarget','Непрерывно, с',1,3600)}{field('holdWeight','Вес удержания',0,100)}
          <span>Пополнения после сделок</span>{field('refillTarget','Пополнений',1,100)}{field('refillWeight','Вес пополнений',0,100)}
        </div>
        <div className="fields">
          {field('holdDistance','Удержание в пределах, %',.01,20,'any')}
          {field('pullPenalty','Штраф за исчезновения, баллы',0,100)}
        </div>
        <p>Учитываем самое долгое непрерывное удержание при подходе цены. Штраф за повторные исчезновения вычитается один раз после расчёта баллов.</p>
      </details>
    </section>
    <section className="settings-block density-options">
      <h3>Фильтр маркетмейкера</h3>
      {toggle('makerFilter','Скрывать уровни с признаками котирования')}
      <p>По стакану можно распознать похожие заявки, но установить их владельца нельзя. Разницу считаем относительно большего значения.</p>
      <fieldset disabled={!c.makerFilter}>
        <div className="fields">{field('sizeTolerance','Допуск по сумме для всех признаков, %',0,100)}</div>
        {toggle('mirror','Зеркальные покупки и продажи')}
        <fieldset disabled={!c.mirror}>
          <div className="fields">
            {field('mirrorTolerance','Допуск по расстоянию до середины спреда, %',0,100)}
            {field('mirrorMemorySec','Память зеркальных пар, с',0,3600)}
          </div>
          <p>После последнего совпадения обе плотности остаются скрыты на выбранное время. Новое совпадение запускает отсчёт заново. Ноль отключает память.</p>
        </fieldset>
        <p>Например, для расстояний 1% и 0,9% разница составляет 10%. При допуске 15% и похожих суммах скрываются обе стороны.</p>
        {toggle('ladder','Лесенка похожих заявок с одной стороны')}
        <div className="fields">
          {field('ladderSize','Уровней подряд',3,12)}{field('stepTolerance','Допуск по шагу цен, %',0,100)}
        </div>
        {toggle('following','Перестановки вслед за ценой')}
        <div className="fields">
          {field('moveCount','Перестановок от',1,20)}{field('moveWindowSec','За период, с',1,600)}
          {field('replaceSec','На замену заявки, с',1,30)}{field('moveTolerance','Допуск по смещению, %',0,100)}
        </div>
        <p>Сравниваем смещение уровня с движением середины спреда в ту же сторону. Совпадения считаются до подтверждения уровня по возрасту.</p>
      </fieldset>
    </section>
    <section className="settings-block density-options">
      <h3>Как определить уровень</h3>
      <div className="segment" role="group" aria-label="Минимальный объём">
        <button type="button" aria-pressed={c.mode==='auto'} onClick={()=>patch({mode:'auto'})}>Автопорог</button>
        <button type="button" aria-pressed={c.mode==='fixed'} onClick={()=>patch({mode:'fixed'})}>Фиксированный</button>
      </div>
      <div className="fields">
        <label>Глубина на сторону<select value={c.depth} onChange={event=>patch({depth:Number(event.target.value) as DensityConfig['depth']})}>
          {[100,500,1000].map(n=><option key={n} value={n}>{n} цен</option>)}
        </select></label>
        {c.mode==='auto'?<>
        {field('floor','Нижний порог, USDT',densityMinimum)}{field('flowSec','Встречный оборот, с',0,600)}{field('flowMinutes','История оборота, мин',1,15)}
      </>:field('fixed','Минимальная сумма, USDT',densityMinimum)}
      {field('multiple','К медиане соседей, ×',1,10000,'any')}{field('neighbors','Соседей с каждой стороны',3,50)}
      {field('ageSec','Время жизни от, с',0,3600)}
      {field('mergeTicks','Ширина зоны, тиков',0,10)}</div>
      <p>Минимум для каждой цены до объединения в зону — 150 000 USDT. {c.mode==='auto'?'Берём максимум из нижнего порога, объёма встречных сделок и медианы соседей с множителем. Для продаж учитываем агрессивные покупки, для покупок — продажи.':'Помимо суммы действуют фильтры по соседям, времени жизни и расстоянию.'} Ноль тиков отключает объединение соседних уровней. При смене глубины стаканы синхронизируются заново.</p>
    </section>
    <section className="settings-block density-options">
      <h3>Линии и приоритет</h3>
      {toggle('overlays','Показывать на живых графиках Binance во всех разделах')}
      <div className="fields">{field('lines','Линий на сторону',1,10)}
        {field('refillPct','Снижение до пополнения, %',1,100)}
        {field('pullPct','Исчезновение у цены, %',.01,10,'any')}
        {field('pulls','Повторных исчезновений',1,20)}
        {field('penaltyMin','Период оценки, мин',0,120)}
      </div>
      <p>Толстая линия отмечает пополнение после сделок. Пунктиром показаны уровни с повторными исчезновениями вблизи цены без подтверждения сделками. Ноль минут отключает снижение приоритета.</p>
    </section>
    <section className="settings-block density-options">
      <h3>Новая плотность</h3>
      {toggle('arrival','Показывать сигнал при появлении плотности')}
      {toggle('arrivalSound','Использовать звук сигналов Скринера')}
      <div className="fields">
        {field('arrivalSec','Показывать сигнал, с',2,60)}
        {field('arrivalCooldownSec','Пауза на той же цене, с',0,3600)}
      </div>
      <p>Нажмите на сигнал, чтобы открыть уровень на графике. Изменение суммы и балла не создаёт повторный сигнал. Звук и уведомления рабочего стола зависят от настроек Скринера.</p>
    </section>
    <section className="settings-block density-options">
      <h3>Сигнал при подходе</h3>
      {toggle('sound','Звук в открытом Скринере')}
      <div className="fields">{field('approach','Расстояние для звука, %',.01,20,'any')}{field('cooldownSec','Пауза повтора, с',0,3600)}
        <label>Громкость · {c.volume}%<VolumeSlider label="Громкость плотностей" value={c.volume} onChange={volume=>patch({volume})}/></label>
      </div>
      <button type="button" onClick={()=>{const ctx=new AudioContext();playTone(ctx,'double',c.volume/100);setTimeout(()=>void ctx.close(),1000);}}>Проверить звук</button>
      <p>Один сигнал за подход к уровню. Повтор возможен после выхода из зоны и окончания паузы.</p>
    </section>
  </>;
}
