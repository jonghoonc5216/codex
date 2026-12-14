import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForHelper,HELPER_LAUNCH,HELPER_URL} from '../local-helper.mjs';

test('manual PC launch waits through startup and confirms the actual helper protocol',async()=>{
 let calls=0,pauses=0;
 const result=await waitForHelper({attempts:5,pause:async()=>{pauses++;},fetchImpl:async url=>{
  assert.equal(url,HELPER_URL+'/health');calls++;if(calls<3)throw new TypeError('connection refused');
  return new Response(JSON.stringify({app:'saman-pc-helper',protocol:1,version:'5.2.0'}));
 }});
 assert.equal(result.version,'5.2.0');assert.equal(calls,3);assert.equal(pauses,2);assert.equal(HELPER_LAUNCH,'saman-pc-helper://start');
});
test('an unrelated service on the helper port never counts as a successful app launch',async()=>{
 let calls=0;await assert.rejects(waitForHelper({attempts:2,pause:async()=>{},fetchImpl:async()=>{calls++;return new Response(JSON.stringify({app:'unrelated',protocol:1}));}}),e=>e.code==='PC_HELPER_REQUIRED');assert.equal(calls,2);
});
test('cancelled or unavailable external launch ends with a retryable helper error',async()=>{
 let calls=0;await assert.rejects(waitForHelper({attempts:3,pause:async()=>{},fetchImpl:async()=>{calls++;throw new TypeError('offline');}}),e=>e.code==='PC_HELPER_REQUIRED');assert.equal(calls,3);
});
