import {argon2, randomBytes, timingSafeEqual} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {text} from 'node:stream/consumers';

const derive = (password:string, nonce:Buffer) => new Promise<Buffer>((resolve,reject) => {
  argon2('argon2id',{message:password,nonce,parallelism:1,tagLength:32,memory:65536,passes:3},
    (error, result) => error ? reject(error) : resolve(result));
});
export async function hashPassword(password:string) {
  if (password.length<12 || Buffer.byteLength(password)>512) throw Error('Пароль должен содержать от 12 символов, максимум 512 байт');
  const nonce=randomBytes(16);
  return 'argon2id-v1$'+nonce.toString('hex')+'$'+(await derive(password,nonce)).toString('hex');
}
export const hashFormat = /^argon2id-v1\$[0-9a-f]{32}\$[0-9a-f]{64}$/;
export async function checkPassword(password:string, hash:string) {
  if (!hashFormat.test(hash) || Buffer.byteLength(password)>512) return false;
  const [,nonce,expected] = hash.split('$');
  return timingSafeEqual(await derive(password,Buffer.from(nonce,'hex')),Buffer.from(expected,'hex'));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await hashPassword((await text(process.stdin)).replace(/\r?\n$/,'')));
}
