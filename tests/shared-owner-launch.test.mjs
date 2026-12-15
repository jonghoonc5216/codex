import test from 'node:test';
import assert from 'node:assert/strict';
import {connectSharedStore,waitForSharedStore,SHARED_OWNER_LAUNCH} from '../shared-owner-launch.mjs';

test('shared launch waits for the newly published public address, without submitting passwords or writes',async()=>{
  let configs=0,pauses=0;const requests=[];
  const value=await waitForSharedStore({attempts:4,pause:async()=>{pauses++;},fetchImpl:async(url,init={})=>{
    requests.push({url,init});
    if(String(url).startsWith('./assets/shared-service.json'))return Response.json({app:'saman-shared-store',url:++configs===1?'https://old.trycloudflare.com':'https://ready.trycloudflare.com'});
    if(url==='https://old.trycloudflare.com/health')throw new TypeError('server stopped');
    assert.equal(url,'https://ready.trycloudflare.com/health');return Response.json({app:'saman-shared-store',protocol:1});
  }});
  assert.equal(value.app,'saman-shared-store');assert.equal(configs,2);assert.equal(pauses,1);
  assert.ok(requests.every(({init})=>!init.body&&!init.headers&&(!init.method||init.method==='GET')&&init.credentials==='omit'));
  assert.equal(SHARED_OWNER_LAUNCH,'saman-shared-store://start');
});

test('the separate PC helper or an incompatible protocol cannot count as a ready shared store',async()=>{
  for(const health of [{app:'saman-pc-helper',protocol:1},{app:'saman-shared-store',protocol:99}]){
    await assert.rejects(connectSharedStore({fetchImpl:async url=>Response.json(String(url).startsWith('./assets/')?{app:'saman-shared-store',url:'https://unrelated.trycloudflare.com'}:health)}),e=>e.code==='SHARED_STORE_REQUIRED');
  }
});

test('a cancelled native launch stops polling and gives an administrator-only recovery message',async()=>{
  let pauses=0,calls=0;
  await assert.rejects(waitForSharedStore({attempts:3,pause:async()=>{pauses++;},fetchImpl:async url=>{
    if(String(url).startsWith('./assets/'))return Response.json({app:'saman-shared-store',url:'https://offline.trycloudflare.com'});
    calls++;return new Response('unavailable',{status:502});
  }}),error=>error.code==='SHARED_STORE_REQUIRED'&&error.message.includes('관리자 PC')&&error.message.includes('연결 확인'));
  assert.equal(calls,3);assert.equal(pauses,2);
});
