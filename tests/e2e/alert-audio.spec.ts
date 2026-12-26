import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

test('renders every notification offline, loud at full volume and silent at zero',async({page})=>{
  const code=stripTypeScriptTypes(readFileSync('apps/web/src/notification-audio.ts','utf8'));
  const results=await page.evaluate(async source=>{
    const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
    const {notificationSounds,playTone}=await import(url);
    URL.revokeObjectURL(url);
    const stats=[];
    for(const sound of Object.keys(notificationSounds)){
      for(const volume of [0,.5,1]){
        const ctx=new OfflineAudioContext(1,48000,48000);
        const duration=playTone(ctx,sound,volume);
        const data=(await ctx.startRendering()).getChannelData(0);
        let peak=0,power=0;
        for(const sample of data){peak=Math.max(peak,Math.abs(sample));power+=sample**2;}
        stats.push({sound,volume,peak,rms:Math.sqrt(power/Math.max(1,duration*48))});
      }
    }
    return stats;
  },code);
  for(const {sound,volume,peak,rms} of results){
    if(!volume)expect(peak,sound).toBe(0);
    if(volume===.5)expect(peak,sound).toBeLessThan(.2);
    if(volume===1){
      expect(peak,sound).toBeLessThan(1);
      expect(peak,sound).toBeGreaterThan(.8);
      expect(rms,sound).toBeGreaterThan(.25);
    }
  }
  console.log(results.filter(r=>r.sound==='double'));
});
