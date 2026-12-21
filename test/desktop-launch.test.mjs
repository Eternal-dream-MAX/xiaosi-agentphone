import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
const entry=fileURLToPath(new URL('../desktop/launch.mjs',import.meta.url));
async function start(t){
  const child=spawn(process.execPath,[entry],{env:{PATH:process.env.PATH},stdio:['pipe','pipe','pipe']});
  const exited=once(child,'exit');
  t.after(()=>{child.stdin.destroy(); if (child.exitCode===null && child.signalCode===null)child.kill();});
  const rl=createInterface({input:child.stdout});
  const [line]=await once(rl,'line',{signal:AbortSignal.timeout(5000)});
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/#session=[0-9a-f]{64}$/.test(line),'ready URL is loopback with one ephemeral fragment');
  const url=new URL(line);
  return {child,exited,origin:url.origin,key:new URLSearchParams(url.hash.slice(1)).get('session')};
}
test('packaged entry: ready, unauthenticated denial, demo, click Quit and port closes',async t=>{
  const {origin,key,exited}=await start(t);
  assert.equal((await fetch(origin+'/api/status')).status,403);
  const headers={'X-AP-Session':key,origin,'Content-Type':'application/json'};
  assert.equal((await(await fetch(origin+'/api/status',{headers})).json()).mode,'setup');
  assert.equal((await(await fetch(origin+'/api/session',{headers,method:'POST',body:'{"demo":true}'})).json()).mode,'demo');
  assert.equal((await(await fetch(origin+'/api/overview',{headers})).json()).mode,'demo');
  const quit=await fetch(origin+'/api/quit',{headers,method:'POST'});
  assert.equal(quit.status,200);assert.deepEqual(await quit.json(),{closed:true});
  assert.equal((await exited)[0],0);
  await assert.rejects(fetch(origin+'/api/status'));
});
test('packaged entry: parent pipe lost terminates the service',async t=>{
  const {origin,child,exited}=await start(t);
  child.stdin.end();assert.equal((await exited)[0],0);
  await assert.rejects(fetch(origin));
});
