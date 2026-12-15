import {setTimeout as sleep} from 'node:timers/promises';
import {checkPassword} from './hash.ts';

const windowMs=60_000;

export class LoginLimit {
  private attempts=new Map<string,{until:number;count:number}>();
  private pending=new Set<string>();
  private waiting:Array<()=>void>=[];
  private verifying=0;
  private failures=0;
  private lastFailure=0;

  async verify(ip:string,password:string,hash:string):Promise<boolean|{retryAfter:number}> {
    const now=Date.now();
    const previous=this.attempts.get(ip);
    const attempt=previous && previous.until>now ? previous : {until:now+windowMs,count:0};
    if(attempt.count>=5) return {retryAfter:Math.ceil((attempt.until-now)/1000)};
    // Keep Argon2 bounded, but let another address wait for a free slot.
    if(this.pending.has(ip)||this.pending.size>=16) return {retryAfter:1};
    this.pending.add(ip);
    if(!previous && this.attempts.size>=2048) this.attempts.delete(this.attempts.keys().next().value!);
    this.attempts.set(ip,attempt);
    attempt.count++;
    try {
      // One owner account. A series of failures slows all IPs without locking the account.
      if(now-this.lastFailure>=windowMs) this.failures=0;
      if(this.failures>=3) await sleep(250*2**Math.min(3,this.failures-3));
      if(this.verifying>=2) await new Promise<void>(resolve=>this.waiting.push(resolve));
      else this.verifying++;
      let valid:boolean;
      try {valid=await checkPassword(password,hash);}
      finally {
        const next=this.waiting.shift();
        if(next) next();
        else this.verifying--;
      }
      if(valid) {
        this.failures=0;
        this.attempts.delete(ip);
      } else {
        this.failures++;
        this.lastFailure=Date.now();
      }
      return valid;
    } finally {this.pending.delete(ip);}
  }
}
