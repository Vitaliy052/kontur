import {expect,it} from 'vitest';
import {createDrawingLayer} from '../../apps/web/src/features/chart/drawing-layer.ts';

it('hits each drawing by its own geometry and ignores points outside the visible pane',()=>{
  const layer=createDrawingLayer(point=>({x:point.time,y:Number(point.price)}),price=>Number(price),()=>100);
  layer.update([
    {id:'level',version:1,value:{kind:'level',price:'20'}},
    {id:'trend',version:1,value:{kind:'trend',from:{time:20,price:'40'},to:{time:80,price:'60'}}},
    {id:'rectangle',version:1,value:{kind:'rectangle',from:{time:20,price:'70'},to:{time:80,price:'90'}}},
  ]);
  expect(layer.hit(45,23)?.id).toBe('level');
  expect(layer.hit(50,50)?.id).toBe('trend');
  expect(layer.hit(50,80)?.id).toBe('rectangle');
  expect(layer.hit(9,35)).toBeUndefined();
  expect(layer.hit(105,20)).toBeUndefined();
});

it('hits a horizontal ray only to the right of its anchor',()=>{
  const layer=createDrawingLayer(point=>({x:point.time,y:Number(point.price)}),price=>Number(price),()=>100);
  layer.update([{id:'ray',version:1,value:{kind:'ray',from:{time:40,price:'20'}}}]);
  expect(layer.hit(20,20)).toBeUndefined();
  expect(layer.hit(40,20)?.id).toBe('ray');
  expect(layer.hit(90,20)?.id).toBe('ray');
});
