import { requestMemo } from './request-cache';

const cache=new Map<string,{expires:number,value:unknown,bytes:number}>();
const MAX_BYTES=16*1024*1024;
let usedBytes=0;
function remove(key:string){const entry=cache.get(key);if(entry)usedBytes-=entry.bytes;cache.delete(key);}
export async function cached<T>(key:string, load:()=>Promise<T>, ttl=120000):Promise<T>{
  const hit=cache.get(key);if(hit && hit.expires>Date.now()) return hit.value as T;
  return requestMemo(`cache:${key}`,()=>load().then(value=>{
    for(const [k,v] of cache)if(v.expires<=Date.now())remove(k);
    remove(key);
    const bytes=JSON.stringify(value).length*2;
    if(bytes<=MAX_BYTES){
      while(cache.size&&(cache.size>=80||usedBytes+bytes>MAX_BYTES))remove(cache.keys().next().value!);
      cache.set(key,{expires:Date.now()+ttl,value,bytes});usedBytes+=bytes;
    }
    return value;
  }));
}
export function errorResponse(error:unknown){
  const message=error instanceof Error?error.message:'Datakällan svarade inte.';
  return Response.json({error:message.slice(0,350),fetchedAt:new Date().toISOString()},{status:502});
}
