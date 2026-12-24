import { randomBytes } from 'node:crypto';
import { createApp } from '../server.mjs';
const token = randomBytes(32).toString('hex');
const server = createApp({desktopSession:token});
let stopping = false, timer;
function stop(){
  if (stopping) return;
  stopping=true;
  clearTimeout(timer);
  server.close(()=>process.exit(0));
  server.closeAllConnections?.();
  setTimeout(()=>process.exit(0),800).unref();
}
function idle(){
  clearTimeout(timer);
  timer=setTimeout(stop, 45*60*1000);
  timer.unref();
}
process.stdin.on('end', stop);
process.stdin.on('error', stop);
process.stdin.on('data', stop);
process.stdin.resume();
process.once('SIGTERM',stop); process.once('SIGINT',stop);
process.stdout.on('error',stop);
server.on('error',()=>process.exit(1));
server.on('close',()=>process.exit(0));
server.on('request',(req)=>{ if(req.headers['x-ap-session']===token) idle(); });
server.listen(0,'127.0.0.1',async ()=>{
  try{
    const origin='http://127.0.0.1:'+server.address().port;
    for (const path of ['/','/styles.css','/settings.js','/app.js']) {
      const response=await fetch(origin+path,{method:'HEAD',signal:AbortSignal.timeout(3000)});
      if(response.status!==200) throw new Error('assets');
    }
    idle();
    // The native parent is the sole reader of this pipe. Never print a key or URL to logs.
    process.stdout.write(origin+'/#session='+token+'\n');
  }catch{ process.exit(1); }
});
