import './volume-slider.css';

export function VolumeSlider({label,value,onChange}:{label:string;value:number;onChange:(value:number)=>void}){
  const percent=Math.max(0,Math.min(100,Math.round(value)));
  return <span className="volume-slider">
    <span className="volume-slider-track" aria-hidden="true"><span style={{width:percent+'%'}}/></span>
    <input className="volume-slider-input" type="range" aria-label={label} aria-valuetext={percent+'%'}
      min="0" max="100" step="1" value={percent} onChange={event=>onChange(Number(event.target.value))}/>
  </span>;
}
