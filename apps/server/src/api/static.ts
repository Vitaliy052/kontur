import {relative} from 'node:path';
import staticFiles from '@fastify/static';
import type {FastifyInstance} from 'fastify';

export async function registerStatic(app:FastifyInstance,root:string) {
  await app.register(staticFiles,{
    root,cacheControl:false,
    setHeaders(reply,file) {
      const path=relative(root,file).replaceAll('\\','/');
      const hashed=/^assets\/(?:[^/]+\/)*[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/.test(path);
      reply.header('Cache-Control',hashed?'public, max-age=31536000, immutable':'no-cache');
    },
  });
}
