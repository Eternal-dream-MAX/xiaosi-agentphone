// Test-only, never packaged. No real API, account, key, or network calls.
import {app,safeStorage} from 'electron';
import {readFile,writeFile} from 'node:fs/promises';
import {mkdirSync,appendFileSync,realpathSync,writeSync} from 'node:fs';
import {resolve,join,relative,isAbsolute} from 'node:path';
import assert from 'node:assert/strict';
import {createCredentialVault} from '../../vault.mjs';
const {XIAOSI_FIXTURE_DIR:dir,XIAOSI_FIXTURE_PHASE:phase,XIAOSI_FIXTURE_SYNTHETIC:canary,RUNNER_TEMP:runner}=process.env;
const validPhase=['write','read-forget','absent'].includes(phase);
let stagePath;
function trace(stage){
  if(!validPhase)return;
  const line='AP_VAULT_STAGE '+phase+' '+stage+'\n';
  if(stagePath)appendFileSync(stagePath,line,{mode:0o600});
  try{writeSync(1,line);}catch{} // GUI stdout is not guaranteed on Windows.
}
trace('entry');
const enclosing=dir&&runner&&relative(realpathSync(runner),realpathSync(dir));
if(!runner||process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||
   !dir||!enclosing||enclosing.startsWith('..')||isAbsolute(enclosing)||
   !validPhase||!canary?.startsWith('invalid-fixture-'))
  throw Error('Disposable CI fixture only');
if(!['darwin','win32'].includes(process.platform)||process.versions.electron!=='45.8.2')throw Error('Native pinned runtime only');
stagePath=join(dir,'phase-'+phase+'.stages');trace('entry');
app.setName('Xiaosi-AgentPhone isolated QA');
app.setPath('userData',dir);
const sessionData=join(dir,'session-data');
mkdirSync(sessionData,{mode:0o700,recursive:true});
app.setPath('sessionData',sessionData);
for(const flag of ['remote-debugging-port','remote-debugging-pipe','inspect','inspect-brk'])app.commandLine.removeSwitch(flag);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-sync');
trace('profile-configured');
const fail=()=>{trace('failed');app.exit(1);};
process.on('uncaughtException',fail);
process.on('unhandledRejection',fail);
async function run(){
  try {
    trace('ready');trace('probe-start');
    const vault=await createCredentialVault({directory:dir,safeStorage});
    trace('probe-returned');
    assert.equal(vault.state().available,true,'OS credential storage is unavailable');trace('probe-ok');
    if(phase==='write'){
      assert.equal(vault.state().saved,false);
      trace('seal-start');const blob=await vault.seal(canary);trace('seal-ok');
      trace('write-start');vault.put(blob);trace('write-ok');
      const stored=await readFile(join(dir,'credentials','agentphone-v1.bin'));
      assert.ok(stored.length&&!stored.includes(Buffer.from(canary)),'plaintext in vault');
    }else if(phase==='read-forget'){
      trace('read-start');assert.equal((await vault.read()).key,canary);trace('read-ok');
      trace('forget-start');vault.forget();trace('forget-ok');
    }else{
      trace('absent-start');assert.equal(vault.state().saved,false);await assert.rejects(vault.read());trace('absent-ok');
    }
    await writeFile(join(dir,'phase-'+phase+'.ok'),'ok');
    trace('receipt-ok');app.exit(0);
  }catch(e){fail(e);}
}
// Electron waits for the ESM entry to finish before emitting ready.
trace('ready-registered');app.whenReady().then(run).catch(fail);
