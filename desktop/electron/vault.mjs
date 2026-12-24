// Main process only. The only serialized value is an Electron/OS-sealed blob.
import fs from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const MAX = 32 * 1024;
const VALID = /^[!-~]{1,512}$/;
export async function createCredentialVault({directory, safeStorage, platform=process.platform}) {
  const permitted = platform==='darwin'||platform==='win32';
  const root = join(directory,'credentials');
  const path = join(root,'agentphone-v1.bin');
  let available=false, probe=0;
  async function check() {
    const attempt=++probe;
    let ready=false;
    try { ready=permitted && (await safeStorage.isAsyncEncryptionAvailable())===true; }
    catch { /* system storage unavailable or declined */ }
    if(attempt===probe)available=ready;
    return ready;
  }
  await check();
  function privateRoot(create=false) {
    if(create)fs.mkdirSync(root,{recursive:true,mode:0o700});
    const dir=fs.lstatSync(root);
    if(!dir.isDirectory() || dir.isSymbolicLink() || (platform!=='win32' && (dir.mode & 0o077)!==0))throw Error('private directory unavailable');
  }
  function state() {
    if(!permitted)return {available:false,saved:false};
    try { privateRoot();fs.lstatSync(path);return {available,saved:true}; }
    catch(e){return {available,saved:e.code!=='ENOENT'};} // unreadable is not confirmed absent
  }
  async function seal(key) {
    if(!VALID.test(key)||!await check())throw Error('vault unavailable');
    const value=await safeStorage.encryptStringAsync(key);
    if(!Buffer.isBuffer(value)||value.length<1||value.length>MAX||value.equals(Buffer.from(key)))throw Error('seal failed');
    return value;
  }
  function put(blob) {
    if(!permitted||!available||!Buffer.isBuffer(blob)||!blob.length||blob.length>MAX)throw Error('vault unavailable');
    privateRoot(true);
    const tmp=join(root,'keep-'+randomBytes(16).toString('hex')+'.tmp');
    let fd;
    try {
      fd=fs.openSync(tmp,'wx',0o600);
      fs.writeFileSync(fd,blob);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      fs.renameSync(tmp,path); // without a partially written/readable credential
    }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp);}catch{}}
  }
  function forget() {
    if(!permitted)return;
    try {privateRoot();fs.unlinkSync(path);}
    catch(e){if(e.code!=='ENOENT')throw Error('could not forget');}
  }
  async function read() {
    if(!await check())throw Error('vault unavailable');
    privateRoot();
    const before=fs.lstatSync(path);
    if(!before.isFile()||before.nlink!==1||before.size<1||before.size>MAX ||
      (platform!=='win32' && (before.mode & 0o077)!==0))throw Error('invalid sealed file');
    const fd=fs.openSync(path,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
    let blob;
    try{
      const actual=fs.fstatSync(fd);
      if(!actual.isFile()||actual.dev!==before.dev||actual.ino!==before.ino||actual.size!==before.size)throw Error('changed file');
      blob=Buffer.alloc(actual.size);
      if(fs.readSync(fd,blob,0,blob.length,0)!==blob.length)throw Error('incomplete sealed file');
    }finally{fs.closeSync(fd);}
    const {result,shouldReEncrypt}=await safeStorage.decryptStringAsync(blob);
    if(typeof result!=='string'||!VALID.test(result))throw Error('invalid saved credential');
    return {key:result,rotate:shouldReEncrypt===true};
  }
  return {state, refreshAvailability:check, seal, put, read, forget};
}
