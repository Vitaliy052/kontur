import './volume-slider.css';

export function VolumeSlider({label,value,onChange,id,step=1}:{label:string;value:number;onChange:(value:number)=>void;id?:string;step?:number}){
  const percent=Math.max(0,Math.min(100,Math.round(value)));
  return <span className="volume-slider">
    <span className="volume-slider-track" aria-hidden="true"><span style={{width:percent+'%'}}/></span>
    <input className="volume-slider-input" type="range" aria-label={label} aria-valuetext={percent+'%'}
      id={id} min="0" max="100" step={step} value={percent} onChange={event=>onChange(Number(event.target.value))}/>
  </span>;
}
