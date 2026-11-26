import type {Annotation,Coordinate} from '../../../../../packages/contracts/src/drawings.ts';
export type {Annotation,Coordinate,Drawing} from '../../../../../packages/contracts/src/drawings.ts';

export type DrawingTool=Exclude<Annotation['kind'],'level'>;
export type DrawingColor=NonNullable<Annotation['color']>;
export type DrawingHotkeys=Partial<Record<DrawingTool,string>>;
export const tools=['ray','trend','rectangle'] as const;
export const toolLabels:Record<DrawingTool,string>={ray:'Горизонтальный луч',trend:'Трендовая линия',rectangle:'Прямоугольник'};
export type DrawingDraft={kind:DrawingTool;color:DrawingColor;from?:Coordinate};
export const drawingColors:Record<DrawingColor,string>={white:'#eef2fa',indigo:'#7975ff'};
export const hotkeyLabel=(code:string)=>code.replace(/^(Key|Digit)/,'');
export const usableKey=(code:string)=>/^(Key[A-Z]|Digit[0-9])$/.test(code);
