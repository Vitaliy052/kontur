import {z} from 'zod';
import {decimalText,timeSchema} from './market.ts';

const price=decimalText.refine(value=>Number(value)>0);
const color=z.enum(['white','indigo']).optional();
const point=z.object({time:timeSchema,price});
export const drawingSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('level'),price,color}),
  z.object({kind:z.literal('ray'),from:point,color}),
  z.object({kind:z.literal('trend'),from:point,to:point,color}).refine(value=>value.from.time!==value.to.time),
  z.object({kind:z.literal('rectangle'),from:point,to:point,color}).refine(value=>
    value.from.time!==value.to.time&&Number(value.from.price)!==Number(value.to.price)),
]);
export type Coordinate=z.infer<typeof point>;
export type Annotation=z.infer<typeof drawingSchema>;
export type Drawing={id:string;version:number;value:Annotation};
