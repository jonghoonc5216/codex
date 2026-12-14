import {Window} from './output/dom-fixture/node_modules/happy-dom/lib/index.js';
import assert from 'node:assert/strict';
import {mountHelperLaunchControl,HELPER_LAUNCH} from '../local-helper.mjs';
const w=new Window({url:'https://jonghoonc5216.github.io/codex/plans.html'});
for(const [key,value]of Object.entries({window:w,document:w.document,CustomEvent:w.CustomEvent}))Object.defineProperty(globalThis,key,{value,configurable:true});
// OS 연결은 별도로 검증한다. DOM 검증에서는 테스트 문서의 실제 이동만 막는다.
w.document.addEventListener('click',event=>event.preventDefault());
let release,calls=0;const gate=new Promise(resolve=>release=resolve),parent=w.document.createElement('div');w.document.body.append(parent);
const one=mountHelperLaunchControl(parent,{wait:()=>{calls++;return gate;}}),two=mountHelperLaunchControl(parent,{wait:()=>{calls++;return gate;}});
const link=one.querySelector('a');assert.equal(link.getAttribute('href'),HELPER_LAUNCH);assert.equal(link.target,'_top');assert.equal(w.document.querySelector('iframe'),null);
link.click();two.querySelector('a').click();await Promise.resolve();assert.equal(calls,1);assert.equal(link.getAttribute('aria-busy'),'true');
release({version:'5.2.0'});for(let i=0;i<8;i++)await Promise.resolve();assert.ok(one.textContent.includes('PC 도구 연결 완료'));assert.equal(link.getAttribute('aria-busy'),null);
const failed=mountHelperLaunchControl(parent,{wait:async()=>{throw new Error('not installed');}});failed.querySelector('a').click();for(let i=0;i<8;i++)await Promise.resolve();assert.ok(failed.textContent.includes('새 도구를 한 번 내려받아 실행'));assert.equal(failed.querySelector('a').textContent,'PC 도구 실행');
await w.happyDOM.close();console.log('PC 실행 링크·최상위 실행·중복 실행 방지·연결 성공·최초 설치 안내 UI 통과');
