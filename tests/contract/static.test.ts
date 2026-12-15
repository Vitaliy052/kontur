import {expect,it} from 'vitest';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {get} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../../apps/server/src/api/app.ts';
import {registerStatic} from '../../apps/server/src/api/static.ts';
import {hashPassword} from '../../apps/server/src/auth/hash.ts';

it('serves the entry page and versioned assets with distinct cache policies and rejects parent paths',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'kontur-static-'));
  const root=join(dir,'dist');
  const app=createApp({origin:'http://127.0.0.1',ownerHash:await hashPassword('static-test-owner'),secureCookie:false});
  try {
    await mkdir(join(root,'assets'),{recursive:true});
    await writeFile(join(dir,'outside.txt'),'outside');
    const files=['index.html','theme-init.js','assets/app.js','assets/app-Bg5_z-9N.js','assets/app-abcde123.css'];
    for(const file of files) await writeFile(join(root,file),file);
    await registerStatic(app,root);
    const origin=await app.listen({host:'127.0.0.1',port:0});
    for(const file of ['',...files]) {
      const response=await app.inject('/'+file);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(file||'index.html');
      expect(response.headers['cache-control']).toBe(files.slice(-2).includes(file)
        ?'public, max-age=31536000, immutable':'no-cache');
    }
    // Send the original request target, without URL normalization by fetch or inject.
    const status=(path:string)=>new Promise<number|undefined>((resolve,reject)=>{
      get(origin,{path},res=>{res.resume();resolve(res.statusCode);}).on('error',reject);
    });
    expect(await status('/../outside.txt')).toBe(404);
    expect(await status('/assets/../index.html')).toBe(404);
  } finally {await app.close();await rm(dir,{recursive:true,force:true});}
});
