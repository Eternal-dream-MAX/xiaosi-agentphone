// Test-only, never packaged. No real API, account, key, or network calls.
import {app,safeStorage} from 'electron';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve,join,sep} from 'node:path';
import assert from 'node:assert/strict';
import {createCredentialVault} from '../../vault.mjs';
const {XIAOSI_FIXTURE_DIR:dir,XIAOSI_FIXTURE_PHASE:phase,XIAOSI_FIXTURE_SYNTHETIC:canary,RUNNER_TEMP:runner}=process.env;
if(!runner||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||!dir||!resolve(dir).startsWith(resolve(runner)+sep)||!canary?.startsWith('invalid-fixture-')) throw Error('Disposable CI fixture only');
app.setName('Xiaosi-AgentPhone isolated QA');
app.setPath('userData',dir);
await app.whenReady();
try {
  const vault=await createCredentialVault({directory:dir,safeStorage});
  assert.equal(vault.state().available,true,'OS credential storage is unavailable');
  if(phase==='write'){
    assert.equal(vault.state().saved,false);
    vault.put(await vault.seal(canary));
    const stored=await readFile(join(dir,'credentials','agentphone-v1.bin'));
    assert.ok(stored.length&&!stored.includes(Buffer.from(canary)),'plaintext in vault');
  }else if(phase==='read-forget'){
    assert.equal((await vault.read()).key,canary);vault.forget();
  }else if(phase==='absent'){
    assert.equal(vault.state().saved,false);await assert.rejects(vault.read());
  }else throw Error('Unknown fixture phase');
  await writeFile(join(dir,'phase-'+phase+'.ok'),'ok');app.exit(0);
}catch(e){console.error('Secure storage phase failed:',phase,e.name);app.exit(1);}
