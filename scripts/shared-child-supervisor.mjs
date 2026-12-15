// 자식 하나의 종료만 복구하며 다른 프로그램의 프로세스는 건드리지 않는다.
export function quickTunnelUrl(text){for(const value of String(text).matchAll(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g)){const url=new URL(value[0]);if(url.hostname.split('.')[0].includes('-'))return url.origin;}return '';}
export function superviseChild({start,onChange=()=>{},onExit=()=>{},delay=1000,setTimer=setTimeout,clearTimer=clearTimeout}){
 let child=null,timer=null,stopped=false,failures=0;
 function lost(current,code,signal,error){
  if(child!==current)return;child=null;onChange(null);onExit({code,signal,error});
  if(!stopped&&!timer)timer=setTimer(()=>{timer=null;launch();},Math.min(30000,delay*++failures));
 }
 function launch(){
  if(stopped||child)return child;
  try{const current=start();child=current;onChange(current);current.once('error',error=>lost(current,null,null,error));current.once('close',(code,signal)=>lost(current,code,signal));return current;}
  catch(error){onExit({error});if(!stopped&&!timer)timer=setTimer(()=>{timer=null;launch();},Math.min(30000,delay*++failures));}
 }
 return {start:launch,get child(){return child;},stop(){stopped=true;if(timer!==null)clearTimer(timer);timer=null;const current=child;child=null;current?.kill();onChange(null);}};
}
