"use strict";

const byId = id => document.getElementById(id);
const CONTENT = byId("content");
const modeLabel = byId("mode-label");
const headings = {overview:"号码总览",numbers:"我的号码",messages:"短信记录",calls:"通话记录",usage:"项目用量",settings:"账号设置"};
const directionLabels = { inbound: "收到", incoming: "收到", outbound: "发出", outgoing: "发出", web: "网页通话" };
const statusLabels = {
  active: ["使用中","good"], enabled: ["已启用","good"], disabled: ["未启用","warn"],
  registration_required: ["待运营商登记","warn"], not_registered: ["待运营商登记","warn"],
  activating: ["开通中","warn"], provisioning: ["开通中","warn"], grace_period: ["续费宽限期","warn"],
  released: ["已释放","bad"], deleted: ["已删除","bad"], failed: ["失败","bad"],
  undelivered: ["未送达","bad"], delivered: ["已送达","good"], sent: ["已发送","good"],
  received: ["已收取","good"], queued: ["排队中","warn"], pending: ["处理中","warn"],
  completed: ["已结束","good"], answered: ["已接听","good"], "in-progress": ["通话中","warn"],
  in_progress: ["通话中","warn"], ringing: ["响铃中","warn"], busy: ["忙线","warn"],
  "no-answer": ["无人接听","warn"], no_answer: ["无人接听","warn"], canceled: ["已取消","bad"], cancelled: ["已取消","bad"],
  inactive: ["未启用","warn"], expired: ["已到期","bad"], restricted: ["受限","warn"]
};
const typeLabels = { local: "本地号码", sms: "标准短信／语音号码", standard: "标准号码", toll_free: "免付费号码", "toll-free": "免付费号码", imessage: "iMessage 专线" };
const channels = { sms: "普通短信", mms: "彩信", rcs: "RCS 消息", imessage: "iMessage", whatsapp: "WhatsApp" };
const state = { view: "overview", data: null, selected: "", busy: false, error: "", notice: "", directions: {messages:"all",calls:"all"}, query: {messages:"",calls:""}, reveal: {messages:false,calls:false} };
// Transport capability is distinct from the provider key. Only this launch token can
// survive a reload in the current tab; provider credentials never enter DOM storage.
const initialHash=window.location.hash.slice(1);
let capability="";
try { capability=window.sessionStorage?.getItem("ap-launch") || ""; } catch {}
if(initialHash.startsWith("session=")){
  const launch=new URLSearchParams(initialHash).get("session") || "";
  try { window.history.replaceState(null,"",window.location.pathname+window.location.search); } catch {}
  if(/^[A-Za-z0-9_-]{20,256}$/.test(launch)){
    capability=launch;
    try { window.sessionStorage?.setItem("ap-launch",launch); } catch {}
  }
}
Object.assign(state,{rememberChoice:true,vault:null,authVersion:null,recovering:false,recoverOnReturn:false,saveNotice:"",desktop:false,sessionMode:"",pane:false,mutating:false,restoreError:"",booting:true,statusUnknown:false});
const authHeaders=()=>capability ? {"X-AP-Session":capability} : {};
function dropSnapshot(preserveUncertain=false) {
  ++sessionRevision;clearTimeout(expiryTimer);++serial; activeRequest?.abort(); state.data=null; state.selected=""; state.error=""; state.notice=""; state.busy=false;
  clearComposer(); state.unresolvedOutbound=null;if(preserveUncertain)settingsUI.leave();else settingsUI.reset();
  state.directions={messages:"all",calls:"all"}; state.query={messages:"",calls:""}; state.reveal={messages:false,calls:false};
}
const workspaceOK=d=>!!d && (d.scopeId===null||(typeof d.scopeId==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(d.scopeId)))&&typeof d.workspaceVersion==="string"&&/^[a-f0-9]{32}$/.test(d.workspaceVersion);
const sameWorkspace=(a,b)=>workspaceOK(a)&&workspaceOK(b)&&a.scopeId===b.scopeId&&a.workspaceVersion===b.workspaceVersion;
function clearWorkspaceInputs(){
  clearComposer();state.directions={messages:"all",calls:"all"};state.query={messages:"",calls:""};state.reveal={messages:false,calls:false};
}
function invalidateWorkspaceScope(){
  ++serial;activeRequest?.abort();state.data=null;state.selected="";state.error="";state.notice="";state.busy=false;
  clearWorkspaceInputs(); // Unresolved paid-action reminders remain generic and require reconciliation.
}
function readSessionMetadata(out){
  state.authVersion=workspaceOK(out)?out.workspaceVersion:null;
  const p=out?.persistence;
  state.vault=p&&typeof p.available==="boolean"&&typeof p.saved==="boolean"&&typeof p.autoResume==="boolean"
    ? {available:p.available,saved:p.saved,autoResume:p.autoResume,notice:typeof p.notice==="string"?p.notice:""} : null;
}
function accountView() {
  const shown=state.desktop && state.pane, v=state.vault;
  byId("connect-panel").hidden=!shown; CONTENT.hidden=shown;
  byId("quit-app").hidden=!state.desktop || !capability;
  byId("quit-app").disabled=state.mutating || state.actionBusy;
  byId("leave-demo").hidden=!state.desktop || state.sessionMode!=="demo" || state.pane || !capability;
  byId("account").hidden=!state.desktop || state.pane || !capability;
  byId("account").textContent=state.sessionMode==="live" ? (v?.saved?"断开并忘记密钥":"断开连接") : "连接账号";
  byId("account").disabled=state.mutating||state.actionBusy||state.recovering;
  byId("refresh").hidden=shown;
  byId("try-demo").textContent=state.sessionMode==="demo" ? "返回演示" : "先看演示";
  const busy=state.mutating||state.recovering||state.booting||!capability;
  for(const id of ["api-key","connect-submit","try-demo"])byId(id).disabled=busy;
  byId("remember-key").checked=!!v?.available&&state.rememberChoice;
  byId("remember-key").disabled=busy||!v?.available;
  byId("remember-help").textContent=v?.available
    ?"只保存经系统保护的密钥；下次打开自动连接。取消勾选即仅用于本次。不会保存通信记录。"
    :"本次未确认系统安全存储可用；连接时仅在内存使用密钥。解锁系统后可重新检测，或退出再打开。";
  byId("connect-submit").textContent=state.mutating?"请稍候…":v?.available&&byId("remember-key").checked?"连接并安全记住":"仅本次连接";
  byId("connect-heading").textContent=state.recovering?"正在恢复连接":v?.saved?"已记住本机连接":"连接账号";
  byId("restore-saved").hidden=!state.desktop||(!v?.saved&&!state.recoverOnReturn&&(!v||v.available));
  byId("restore-saved").disabled=busy;
  byId("restore-saved").textContent=state.recovering?"正在检查…":v&&!v.available?"重新检测安全存储":"重试本机连接";
  byId("forget-saved").hidden=!state.desktop||!v?.saved;
  byId("forget-saved").disabled=state.mutating||state.actionBusy||!capability;
  byId("connect-error").hidden=!state.restoreError; byId("connect-error").textContent=state.restoreError;
  document.querySelectorAll(".nav [data-view]").forEach(b=>{b.disabled=shown || state.booting || state.mutating || state.actionBusy;});
  return shown;
}
function beginConnect() {
  state.pane=true; state.restoreError=""; byId("api-key").value=""; render();
  byId("connect-title").focus?.();
}
async function changeSession(kind){
  if(state.mutating || state.actionBusy || !state.desktop || !capability) return;
  const field=byId("api-key");
  const value=kind==="live" ? field.value.trim() : "";
  if(kind==="live"&&!value){field.focus();return;}
  const remember=!!(kind==="live"&&state.vault?.available&&byId("remember-key").checked);
  const expected=state.data?.workspaceVersion??state.authVersion;
  ++recoveryTicket;clearTimeout(retryTimer);field.value="";state.retryWhenOnline=false;state.recoverOnReturn=false;state.saveNotice="";
  if(kind==="demo"&&state.sessionMode==="demo"){state.pane=false;state.restoreError="";if(!state.data)await refresh("");else render();byId("view-title").focus?.();return;}
  dropSnapshot();state.recovering=false;state.mutating=true;state.pane=true;state.restoreError="";render();
  const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),30000);
  try{
    const headers=authHeaders();
    if(kind==="setup"&&expected)headers["X-AP-Workspace"]=expected;
    const opts={method:kind==="setup"?"DELETE":"POST",cache:"no-store",headers,signal:controller.signal,referrerPolicy:"same-origin"};
    if(kind!=="setup"){opts.headers["Content-Type"]="application/json";opts.body=JSON.stringify(kind==="live"?{apiKey:value,...(remember?{remember:true}:{})}:kind==="leaveDemo"?{leaveDemo:true,expectedWorkspaceVersion:expected}:{demo:true});}
    const res=await fetch("/api/session",opts);
    if(!res.ok){
      if(kind==="setup")throw Error("没有确认已忘记本机密钥。请核对当前账号及系统权限后重试。");
      if(res.status===400)throw Error("密钥格式不对。请从官方设置复制完整的 API Key，不要输入验证码或邮箱密码。");
      if(res.status===401)throw Error("官方未接受这把密钥。请重新核对 API Key。");
      if(res.status===403)throw Error("连接未获授权。请核对本机授权或官方项目权限。");
      if(res.status===429)throw Error("请求太频繁，请稍后再试。");
      throw Error("连接未确认，请检查网络与系统安全存储后重试。");
    }
    const out=await res.json();
    if(out?.mode!==(kind==="leaveDemo"?"setup":kind))throw Error("本机连接状态不匹配，请重新打开应用。");
    readSessionMetadata(out);
    state.sessionMode=out.mode;state.pane=out.mode==="setup";state.mutating=false;
    if(kind==="live")state.saveNotice=state.vault?.notice||(remember&&!state.vault?.saved?"未能保存密钥，仅本次连接有效。":state.vault?.saved?"已在本机安全记住，下次打开无需再填。":"仅本次连接，退出后不记住密钥。");
    if(kind==="leaveDemo"&&state.vault?.saved){await reconcile("manual");return;}
    if(kind==="setup")state.restoreError=state.vault?.saved?"本次操作未确认清除密钥。":"已断开，本机未保留此密钥。";
    if(state.view!=="overview"){state.view="overview";window.history.replaceState(null,"",window.location.pathname+window.location.search+"#overview");}
    if(!state.pane){await refresh("");byId("view-title").focus?.();}
    else{render();byId("connect-title").focus?.();}
  }catch(e){
    state.sessionMode="setup";state.mutating=false;state.pane=true;
    state.restoreError=e?.name==="AbortError"?"连接操作超时，状态未确认。请核对本机连接。":(e instanceof TypeError||e instanceof SyntaxError?"无法连接本机服务，请重新打开应用。":e.message);
    // Re-read public metadata after an uncertain change; never retry the change itself.
    const rev=sessionRevision;
    try{const meta=await fetch("/api/status",{headers:authHeaders(),cache:"no-store",signal:controller.signal});
      if(meta.ok&&rev===sessionRevision){readSessionMetadata(await meta.json());if(kind==="setup"&&state.vault?.notice)state.restoreError+=" "+state.vault.notice;}}catch{}
    render();field.focus();
  }finally{clearTimeout(timeout);}
}
let serial=0,activeRequest,expiryTimer,lastAccess=0,sessionRevision=0,recoveryTicket=0,retryTimer;
const IDLE_MS=30*60*1000;
function maskForRecovery(message,allowAgain=true){
  // Keep only the generic unresolved-action flag. Do not restore private drafts or pending writes.
  const unresolved=state.unresolvedOutbound;
  dropSnapshot(true);state.unresolvedOutbound=unresolved;
  state.sessionMode="setup";state.pane=true;state.recoverOnReturn=allowAgain;state.saveNotice="";
  state.restoreError=message;byId("api-key").value="";render();
}
function restoreMessage(code,status){
  if(status===401||code==="SAVED_KEY_INVALID")return "已保存的密钥未获官方认可，可能已撤销。请在官网核对后输入有效密钥。";
  if(code==="SAVED_KEY_FORBIDDEN")return "当前项目不允许此密钥读取号码，请核对权限后重试。";
  if(code==="SAVED_KEY_UNAVAILABLE")return "系统安全存储暂不可用。解锁本机后重试，或重新填写密钥。";
  if(code==="SESSION_CHANGED")return "连接已在其他窗口改变。请重新核对本机连接。";
  if(status===429)return "官方请求受限。请稍后重试，不需要重复填写密钥。";
  if(status===403)return "本机授权失效，请关闭并重新打开应用。";
  return "暂时无法验证已保存的连接。请检查网络后重试，不需要重新填写密钥。";
}
// This path can only read status/overview and restore the saved credential. No write preview or
// confirmation is retained or retried. Server-side generation checks fence other windows.
async function reconcile(reason="return"){
  if(state.closed||state.mutating||state.actionBusy||state.recovering)return;
  if(reason==="return"&&(!state.desktop||!capability||state.sessionMode==="demo"||(state.pane&&!state.recoverOnReturn)))return;
  if(reason!=="boot"&&document.visibilityState==="hidden")return;
  let rev=sessionRevision;const ticket=++recoveryTicket;clearTimeout(retryTimer);
  state.recovering=true;state.retryWhenOnline=false;
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),20000);
  try{
    const r=await fetch("/api/status",{cache:"no-store",headers:authHeaders(),signal:ctrl.signal});
    let out=await r.json();if(rev!==sessionRevision||state.closed||state.mutating)return;
    state.desktop=out?.desktop===true||!!capability;
    state.booting=false;
    if(!r.ok||!["setup","demo","live"].includes(out?.mode)||(state.desktop&&(!capability||!workspaceOK(out)))){
      if(state.desktop){maskForRecovery("本机授权未确认，请退出并重新打开应用。",false);return;}
      throw Error();
    }
    readSessionMetadata(out);
    if(out.mode==="setup"&&state.desktop){
      maskForRecovery(state.vault?.notice||"",false);rev=sessionRevision;
      const manual=reason==="manual"||reason==="retry";
      if(reason==="manual"&&state.vault&&!state.vault.available&&workspaceOK(out)){
        const checked=await fetch("/api/session",{method:"POST",headers:{...authHeaders(),"Content-Type":"application/json"},body:JSON.stringify({checkStorage:true,expectedWorkspaceVersion:out.workspaceVersion}),cache:"no-store",referrerPolicy:"same-origin",signal:ctrl.signal});
        const meta=await checked.json();if(rev!==sessionRevision||state.closed||state.mutating)return;
        if(!checked.ok||meta?.mode!=="setup"||!sameWorkspace(meta,out)){state.restoreError="未确认本机安全存储，请退出并重新打开应用。";return;}
        out=meta;readSessionMetadata(out);
        if(!state.vault?.available){state.restoreError="系统安全存储仍不可用。请解锁当前系统账户后重试；也可以仅本次连接。";return;}
        if(!state.vault.saved){state.restoreError="系统安全存储已就绪，可选择记住密钥后连接。";return;}
      }
      if(state.vault?.saved&&(state.vault.autoResume||manual)&&workspaceOK(out)){
        state.restoreError="正在用本机保存的密钥重新验证，只读取账号，不会发短信或拨号。";render();
        const restored=await fetch("/api/session",{method:"POST",headers:{...authHeaders(),"Content-Type":"application/json"},body:JSON.stringify({restore:true,expectedWorkspaceVersion:out.workspaceVersion}),cache:"no-store",referrerPolicy:"same-origin",signal:ctrl.signal});
        const info=await restored.json();
        if(rev!==sessionRevision||state.closed||state.mutating)return;
        if(!restored.ok||info?.mode!=="live"||!workspaceOK(info)){
          state.restoreError=restoreMessage(info?.code,restored.status);state.retryWhenOnline=restored.status>=500&&info?.code==="SAVED_RETRY";
          // At most one delayed retry of a transient outage. Never retry 401/403, a
          // locked keychain, rate limits or a paid write on a timer.
          if(restored.status>=500&&info?.code==="SAVED_RETRY"&&reason!=="retry"){
            retryTimer=setTimeout(()=>{if(ticket===recoveryTicket&&state.pane&&state.vault?.saved&&document.visibilityState!=="hidden")void reconcile("retry");},20000);
          }
          state.recoverOnReturn=false;
          try{const meta=await fetch("/api/status",{cache:"no-store",headers:authHeaders(),signal:ctrl.signal});
            if(meta.ok&&rev===sessionRevision)readSessionMetadata(await meta.json());}catch{}
          return;
        }
        readSessionMetadata(info);state.sessionMode="live";state.pane=false;state.restoreError="";
        state.saveNotice="已使用本机密钥重新连接，当前为默认账号范围。先前操作不会重发，如回执不明请先核对官方记录。";
        await refresh("");if(state.view==="settings"&&!state.pane)await settingsUI.load();
      }
      return;
    }
    if(state.data&&(!sameWorkspace(state.data,out)||state.data.mode!==out.mode)){
      settingsUI.leave();invalidateWorkspaceScope();
    }
    state.sessionMode=out.mode;state.pane=false;state.recoverOnReturn=false;state.restoreError="";state.statusUnknown=false;
    if(!state.data||reason==="boot"||reason==="manual"){await refresh("");if(state.view==="settings"&&!state.pane)await settingsUI.load();}
  }catch{
    if(rev!==sessionRevision||state.closed||state.mutating)return;
    if(state.desktop||capability){state.desktop=true;maskForRecovery("本机连接暂时不可用，旧记录已隐藏。恢复后可重试，不会自动重发任何操作。");}
    else{state.statusUnknown=true;state.error="无法确认本机服务状态，点刷新重试。";}
  }finally{clearTimeout(timer);if(ticket===recoveryTicket){state.recovering=false;state.booting=false;render();}}
}
function markAccess(){
  lastAccess=Date.now();clearTimeout(expiryTimer);
  if(!state.desktop||state.sessionMode!=="live")return;
  const idle=()=>{
    if(state.closed||state.sessionMode!=="live")return;
    if(state.mutating||state.actionBusy||state.recovering){expiryTimer=setTimeout(idle,3000);return;}
    maskForRecovery(state.vault?.saved?"已隐藏长时间未刷新的记录，返回窗口时会重新核对账号。":"仅本次连接已闲置，请重新输入密钥。",!!state.vault?.saved);
    // A focused-but-unattended computer is not evidence the person returned.
    // Keep the snapshot masked; only activation or an explicit retry may reveal it.
  };
  expiryTimer=setTimeout(idle,IDLE_MS);
}
function checkReturning(){
  if(state.sessionMode==="live"&&lastAccess&&Date.now()-lastAccess>=IDLE_MS&&!state.actionBusy&&!state.mutating&&!state.recovering){
    maskForRecovery("正在核对本机连接，已隐藏旧记录。",true);
  }
  return reconcile("return");
}
window.addEventListener("focus",checkReturning);
function onPresent(e){
  if(e.isTrusted!==true||!state.pane||!state.recoverOnReturn||!state.vault?.saved||
    e.target?.closest?.("button,input,a,select,textarea,label,[contenteditable]"))return;
  void checkReturning();
}
window.addEventListener("pointerdown",onPresent);
window.addEventListener("keydown",onPresent);
window.addEventListener("pageshow",e=>{if(e.persisted)checkReturning();});
window.addEventListener("online",()=>{if(state.pane&&state.vault?.saved&&!state.mutating&&!state.recovering&&state.retryWhenOnline)void reconcile("manual");});
document.addEventListener?.("visibilitychange",()=>{if(document.visibilityState==="visible")checkReturning();});
const DASHBOARD = "https://agentphone.ai/dashboard";
const fmtNumber = new Intl.NumberFormat("zh-CN");
const fmtDate = new Intl.DateTimeFormat("zh-CN", { year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false });

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}
function lookup(dict, value, fallback) {
  return typeof value === "string" && Object.hasOwn(dict,value.toLowerCase()) ? dict[value.toLowerCase()] : fallback;
}
function integer(n) { return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? fmtNumber.format(n) : "—"; }
function stamp(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? fmtDate.format(date) : "";
}
function headingName(val) { return typeof val === "string" && val.trim() ? val : "号码不可用"; }
// Format strict NANP values for display only; selectors, API calls and clipboard keep their original values.
function displayNumber(value) {
  return value.replace(/^\+1([0-9]{3})([0-9]{3})([0-9]{4})$/, "+1 ($1) $2-$3");
}
function status(raw) {
  if (!raw) return null;
  const [label,tone] = lookup(statusLabels,raw,["状态未识别",""]);
  const node = pill(label,tone); node.className += " status"; return node;
}
function pill(label, tone) {
  const e = el("span","pill",label);
  if (tone) e.dataset.tone = tone;
  return e;
}
function timeNode(value) {
  const s = stamp(value);
  const n = el("time",undefined,s || "时间不可用");
  if (s) n.dateTime = new Date(value).toISOString();
  return n;
}
function duration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "时长未提供";
  const secs = Math.floor(seconds);
  return secs < 60 ? `${secs} 秒` : `${Math.floor(secs / 60)} 分 ${secs % 60} 秒`;
}
function sourceLink(text,url) {
  const a = el("a",undefined,text);
  a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
  a.setAttribute("aria-label",text.replace(/\s*↗$/, "") + "（在浏览器中打开）");
  return a;
}
function panel(title, trailing) {
  const box = el("section","panel");
  const row = el("div","panel-top");
  row.append(el("h2",null,title));
  if (trailing) row.append(trailing);
  box.append(row);
  return box;
}
function empty(primary, secondary) {
  const e = el("div","empty");
  e.append(el("p",null,primary));
  if (secondary) e.append(el("p",null,secondary));
  return e;
}
function metric(label, value) {
  const e = el("div","metric");
  e.append(el("dt",null,label),el("dd",null,value)); return e;
}
function emptyOrFailure(d,key, fallback) {
  return d.errors?.[key] ? empty("暂时无法读取",d.errors[key]) : empty(fallback);
}
function qualityNote(d,key) {
  return typeof d.warnings?.[key] === "string" && d.warnings[key] ? el("p","quality-note",d.warnings[key]) : null;
}
function countNote(d,key) {
  if (!d.truncated?.[key]) return "";
  const limit = integer(d.limits?.[key]);
  return limit === "—" ? "仅显示当前接口返回的部分记录。" : `仅显示最近 ${limit} 条记录，筛选基于已加载的记录。`;
}
function copyNumber(phone) {
  const btn = el("button","button","复制号码");
  btn.type = "button";
  btn.addEventListener("click",async () => {
    try { await navigator.clipboard.writeText(phone); btn.textContent = "已复制"; }
    catch { btn.textContent = "未能复制"; }
  });
  return btn;
}
function recordSubject(row) {
  return headingName(dirOf(row) === "inbound" ? row.from : dirOf(row) === "outbound" ? row.to : (row.from || row.to));
}
function recentActivity(d) {
  const box = panel("最近通信"); box.className += " activity-panel";
  const all = [];
  for (const key of ["messages","calls"]) {
    if (d.errors?.[key]) { box.append(el("p","quality-note",(key === "messages" ? "短信" : "通话") + "暂时无法读取。")); continue; }
    for (const row of d[key]) all.push({row,key});
  }
  all.sort((a,b)=>(Date.parse(b.row.createdAt) || 0) - (Date.parse(a.row.createdAt) || 0));
  const list = el("ul","recent-list");
  for (const {key,row} of all.slice(0,3)) {
    const item=el("li","recent-row");
    const dir=dirOf(row), subject=recordSubject(row);
    const label=key==="messages" ? ({inbound:"收到短信",outbound:"发出短信"})[dir] || "短信" : ({inbound:"来电",outbound:"去电"})[dir] || "通话";
    const labelNode=el("span","event-label",label);
    labelNode.dataset.kind=key;
    item.append(labelNode,el("span","recent-peer",subject==="号码不可用" ? subject : maskNumber(subject)),timeNode(row.createdAt));
    list.append(item);
  }
  if (all.length) box.append(list);
  else if (!d.errors?.messages && !d.errors?.calls) box.append(empty("这个号码还没有通信记录。"));
  return box;
}
function renderNumbers(d, deep) {
  const picker = !deep && d.numbers.length > 1 ? numberSelect(d,true) : null;
  const p = panel(deep ? "已分配的号码" : "当前号码",picker);
  p.className += deep ? " directory-panel" : " current-number";
  if(!deep){const art=byId("connect-panel").querySelector(".route-art")?.cloneNode(true); if(art) p.append(art);}

  const quality = qualityNote(d,"numbers"); if (quality) p.append(quality);
  if (d.errors?.numbers || !d.numbers.length) {
    p.append(emptyOrFailure(d,"numbers","没有可显示的号码。")); return p;
  }
  const grid = el("div","numbers");
  for (const num of (deep ? d.numbers : d.numbers.filter(n=>n.id===d.selectedNumberId))) {
    const card = el("article","number-card");
    const top = el("div","number-line"), phone = headingName(num.phoneNumber);
    top.append(el("span","phone",displayNumber(phone)));
    if (phone !== "号码不可用") top.append(copyNumber(phone));
    card.append(top);
    const meta = el("div","number-meta"), st = status(num.status), type = lookup(typeLabels,num.type,"");
    if (st) meta.append(st);
    if (type) meta.append(el("span","number-type",type));
    if (meta.children.length) card.append(meta);
    if (deep) {
      const facts=el("dl","number-facts");
      function fact(key,value) {const block=el("div"); block.append(el("dt",null,key),el("dd",null,value)); facts.append(block);}
      if (typeof num.inboundCallsEnabled === "boolean") fact("来电",num.inboundCallsEnabled?"允许接听":"已关闭");
      const out=status(typeof num.outboundSms==="object" && num.outboundSms!==null?num.outboundSms.status:num.outboundSms);
      if(out) fact("短信发送",out.textContent);
      if(stamp(num.createdAt)) fact("分配时间",stamp(num.createdAt));
      if(stamp(num.renewsAt)) fact("下次续期",stamp(num.renewsAt));
      if(stamp(num.expiresAt)) fact("释放时间",stamp(num.expiresAt));
      if(facts.children.length) card.append(facts);
      if(!stamp(num.renewsAt)) card.append(el("p","fine-print","下次续期时间未提供，请到官方后台核对。"));
    }
    const links=el("div","number-actions");
    for (const [view,caption] of [["messages","查看短信"],["calls","查看通话"]]) {
      const btn=el("button","button quick-link",caption);
      btn.type="button"; btn.disabled=state.busy; btn.setAttribute("aria-label",phone+"："+caption);
      btn.addEventListener("click",async()=>{
        const originalView=state.view;
        if(num.id!==state.selected && !(await refresh(num.id))) return;
        if(state.view!==originalView || num.id!==state.selected) return;
        state.query[view]=""; state.directions[view]="all"; state.reveal[view]=false; go(view);
      }); links.append(btn);
    }
    card.append(links); grid.append(card);
  }
  p.append(grid);
  const note=countNote(d,"numbers"); if(note) p.append(el("p","fine-print",note));
  return p;
}
function numberSelect(d,compact=false) {
  if (!d.numbers.length) return null;
  const s = el("select");
  s.setAttribute("aria-label","选择号码");
  for (const n of d.numbers) {
    const item = el("option",null,displayNumber(headingName(n.phoneNumber)));
    item.value = n.id;
    s.append(item);
  }
  const effective = d.selectedNumberId || state.selected;
  if (effective && d.numbers.some(n => n.id === effective)) s.value = effective;
  s.disabled = state.busy || state.actionBusy;
  s.addEventListener("change",async () => {
    const view = state.view;
    const restore = document.activeElement === s;
    await refresh(s.value);
    if (restore && view === state.view && document.activeElement === document.body) CONTENT.querySelector('select[aria-label="选择号码"]')?.focus();
  });
  if (compact) { const wrap=el("label","switch-number"); const caption=el("span",null,"切换号码"); caption.setAttribute("aria-hidden","true"); wrap.append(caption,s); return wrap; }
  return s;
}
function directionSelect(key) {
  const s = el("select");
  s.setAttribute("aria-label","筛选通信方向");
  for (const [k,label] of [["all","全部方向"],["inbound",key==="calls"?"来电":"收到"],["outbound",key==="calls"?"去电":"发出"],...(key==="calls"?[["other","网页通话／未标明"]]:[["other","未标明"]])]) {
    const op = el("option",null,label); op.value = k; s.append(op);
  }
  s.value = state.directions[key];
  return s;
}
function dirOf(record) {
  if (record.direction === "inbound" || record.direction === "incoming") return "inbound";
  if (record.direction === "outbound" || record.direction === "outgoing") return "outbound";
  return "other";
}
function maskNumber(raw) {
  const digits = raw.replace(/[^0-9]/g,"");
  return digits.length > 4 ? "•••• " + digits.slice(-4) : "号码已隐藏";
}
function rowFor(row,key) {
  const card=el("article","entry");
  let subject=recordSubject(row);
  if(subject!=="号码不可用") subject=state.reveal[key]?displayNumber(subject):maskNumber(subject);
  const sender=el("div","entry-person");
  sender.append(el("h3",null,subject));
  if(key==="messages") { const ch=lookup(channels,row.channel,""); if(ch) sender.append(el("span","subtext",ch)); }
  const direction=key==="calls" && dirOf(row)!=="other" ? (dirOf(row)==="inbound"?"来电":"去电") : lookup(directionLabels,row.direction,"方向未标明");
  const way=el("span","entry-direction",direction);
  const stateNode=el("span","entry-status"); stateNode.append(status(row.status)||el("span","subtext","未提供状态"));
  const last=el("div","entry-extra");
  if(key==="calls") {
    last.append(el("span",null,duration(row.durationSeconds)));
    if(dirOf(row)==="outbound"&&ACTIVE_CALLS.has(row.status)&&canCommunicate(state.data)){
      const stop=actionButton("结束外呼","button");stop.disabled=state.actionBusy||!!state.unresolvedOutbound;
      stop.addEventListener("click",()=>{state.composer.endId=row.id;return prepareCommunication({kind:"end",numberId:state.selected,callId:row.id});});last.append(stop);
    }
  }
  else if(typeof row.body==="string" && row.body.length) {
    const details=el("details","body-disclosure"), summ=el("summary",null,"显示短信内容");
    details.append(summ);
    details.addEventListener("toggle",()=>{
      summ.textContent=details.open?"隐藏短信内容":"显示短信内容";
      card.dataset.open=String(details.open);
      if(details.open) details.append(el("pre","message-text",row.body));
      else details.querySelector(".message-text")?.remove();
    });
    last.append(details);
    const peer=dirOf(row)==="inbound"?row.from:row.to;
    if(normalizedNumber(peer)&&canCommunicate(state.data)){
      const reply=actionButton("编辑回复","button");
      reply.disabled=state.actionBusy||!!state.unresolvedOutbound;
      reply.addEventListener("click",()=>{state.composer.to=peer;state.composer.review=null;state.composer.note="";render(); CONTENT.querySelector(".compose-panel")?.scrollIntoView?.({block:"start"});});
      last.append(reply);
    }
  } else last.append(el("span","subtext","无正文"));
  const event=el("div","entry-event"); event.append(timeNode(row.createdAt));
  const metadata=el("div","entry-meta"); metadata.append(way,stateNode);
  card.append(sender,metadata,event,last); return card;
}
function renderCommunication(d,key) {
  const noun = key === "calls" ? "通话" : "短信";
  const controls = el("div","controls");
  const number = numberSelect(d);
  if (number) controls.append(number);
  const direction = directionSelect(key);
  const q = el("input");
  const searchLabel = key === "messages" ? "搜索号码或短信内容" : "搜索对方号码";
  q.type = "search"; q.placeholder = searchLabel; q.setAttribute("aria-label",searchLabel);
  q.autocomplete = "off"; q.spellcheck = false; q.value = state.query[key];
  const reveal = el("button","button",state.reveal[key]?"隐藏对方号码":"显示对方号码");
  reveal.type = "button"; reveal.setAttribute("aria-pressed",String(state.reveal[key]));
  controls.append(direction,q);
  const p = el("section","panel records-panel");
  p.setAttribute("aria-label",noun+"筛选与记录"); p.append(controls);
  const quality = qualityNote(d,key); if (quality) p.append(quality);
  const filters = el("div","filter-summary");
  const result = el("span","filters-count");
  result.setAttribute("role","status"); result.setAttribute("aria-live","polite");
  const reset = el("button","text-button","清除筛选");
  reset.type = "button";
  const actions=el("div","filter-actions"); actions.append(reset,reveal); filters.append(result,actions);
  const list = el("div","rows");
  list.setAttribute("aria-label",noun+"列表");
  const labels=el("div","list-columns");
  labels.setAttribute("aria-hidden","true");
  for(const v of ["对方号码","方向","状态","时间",key==="messages"?"正文":"时长"]) labels.append(el("span",null,v));
  p.append(filters,labels,list);
  const note = countNote(d,key);
  if (note) p.append(el("p",null,note));
  function draw() {
    reset.hidden = state.query[key] === "" && state.directions[key] === "all";
    result.textContent = "";
    if (d.errors?.[key] || d.errors?.numbers) {
      list.replaceChildren(empty("暂时无法读取",d.errors[key] || d.errors.numbers));
      return;
    }
    if (!d.selectedNumberId) {
      list.replaceChildren(empty(`没有可读取${noun}的号码。`));
      return;
    }
    const search = state.query[key].trim().toLowerCase();
    const direction = state.directions[key];
    const digits = /^[+0-9().\s-]+$/.test(search) ? search.replace(/\D/g,"") : "";
    const records = d[key].filter(r => {
      if (direction !== "all" && dirOf(r) !== direction) return false;
      if (!search) return true;
      if (key === "messages" && typeof r.body === "string" && r.body.toLowerCase().includes(search)) return true;
      const numbers = dirOf(r) === "inbound" ? [r.from] : dirOf(r) === "outbound" ? [r.to] : [r.from,r.to];
      return numbers.some(n => typeof n==="string" && (n.toLowerCase().includes(search) || (digits && n.replace(/\D/g,"").includes(digits))));
    });
    result.textContent = reset.hidden ? `已加载 ${d[key].length} 条${noun}` : `匹配 ${records.length} 条 / 已加载 ${d[key].length} 条`;
    if (records.length) list.replaceChildren(...records.map(r=>rowFor(r,key)));
    else list.replaceChildren(empty(d[key].length ? "当前筛选没有匹配记录。" : `这个号码暂无${noun}记录。`));
  }
  reset.addEventListener("click",()=>{
    state.query[key]=""; q.value=""; state.directions[key]="all"; direction.value="all";
    draw(); q.focus();
  });
  direction.addEventListener("change",()=>{state.directions[key]=direction.value;draw();});
  reveal.addEventListener("click",()=>{
    state.reveal[key]=!state.reveal[key];
    reveal.textContent=state.reveal[key]?"隐藏对方号码":"显示对方号码";
    reveal.setAttribute("aria-pressed",String(state.reveal[key]));
    draw();
  });
  q.addEventListener("input",()=>{state.query[key]=q.value;draw();});
  draw(); return p;
}
const ACTIVE_CALLS = new Set(["queued","ringing","answered","in-progress","in_progress","initiated","pending"]);
const emptyComposer = () => ({to:"",body:"",review:null,note:"",endId:""});
state.composer=emptyComposer();
// A paid action with an unknown outcome is session state, not draft state.
state.unresolvedOutbound=null;
state.actionBusy=false;
function clearComposer(){state.composer=emptyComposer();}
function canCommunicate(d){
  return workspaceOK(d) && !!d.selectedNumberId && !d.errors?.numbers && !state.error && !state.busy &&
    (d.mode==="demo" || (d.mode==="live" && state.desktop && !!capability));
}
function actionButton(label, className="button"){
  const b=el("button",className,label);b.type="button";return b;
}
function normalizedNumber(raw){
  const n=String(raw||"").replace(/[ ()-]/g,"");
  return /^\+[1-9]\d{6,14}$/.test(n)?n:null;
}
async function outboundFetch(path,input){
  const ac=new AbortController(), time=setTimeout(()=>ac.abort(),30000);
  try{
    const r=await fetch("/api/outbound/"+path,{method:"POST",headers:{...authHeaders(),"Content-Type":"application/json"},cache:"no-store",referrerPolicy:"same-origin",signal:ac.signal,body:JSON.stringify(input)});
    const out=await r.json();
    if(!r.ok){const e=Error(typeof out.error==="string"?out.error:"本机没有确认操作。");e.code=out.code||"REJECTED";throw e;}
    return out;
  }finally{clearTimeout(time);}
}
async function prepareCommunication(draft){
  if(state.actionBusy || state.unresolvedOutbound || !canCommunicate(state.data))return;
  const rev=sessionRevision,c=state.composer,account=state.data,from=normalizedNumber(account.numbers.find(n=>n.id===draft.numberId)?.phoneNumber);
  if(!from)return;
  state.actionBusy=true;c.review=null;c.note="正在确认所选号码与通信能力…";render();
  try{
    const out=await outboundFetch("prepare",{...draft,expectedScopeId:account.scopeId,expectedWorkspaceVersion:account.workspaceVersion});
    if(rev!==sessionRevision||c!==state.composer)return;
    if(!out?.token||!out.preview||!sameWorkspace(account,state.data)||!sameWorkspace(account,out)||!sameWorkspace(account,out.preview)||normalizedNumber(out.preview.from)!==from||out.mode!==state.data?.mode||out.preview.numberId!==state.selected||out.preview.kind!==draft.kind||
      (draft.kind==="end" ? out.preview.callId!==draft.callId : out.preview.to!==normalizedNumber(draft.to))||
      (draft.kind==="sms"&&out.preview.body!==draft.body))throw Error("本机预览与待确认内容不一致，未执行。");
    c.review=out;c.note="请核对下面的完整内容，然后确认。";
  }catch(e){
    if(c===state.composer && e?.code==="SESSION_CHANGED"){
      settingsUI.leave();invalidateWorkspaceScope();state.actionBusy=false;await refresh("");
      state.notice="工作范围已改变，旧草稿已清除。请核对新范围后重新编辑。";
    }else if(c===state.composer)c.note=e?.code?e.message:"未能完成预览，未发送或拨号。请检查连接。";
  }
  finally{state.actionBusy=false;render(); if(c.review) CONTENT.querySelector(".confirm-outbound")?.focus();}
}
async function commitCommunication(){
  const c=state.composer, review=c.review;
  if(!review||state.actionBusy||state.unresolvedOutbound||!canCommunicate(state.data)||!sameWorkspace(state.data,review.preview))return;
  const rev=sessionRevision, kind=review.preview.kind;
  c.review=null;state.actionBusy=true;c.note="正在提交，禁止重复操作…";render();
  let refreshNeeded=false;
  try{
    const result=await outboundFetch("commit",{token:review.token});
    if(rev!==sessionRevision||c!==state.composer)return;
    if(result?.accepted!==true||!sameWorkspace(review.preview,result)||!sameWorkspace(state.data,result)||result.mode!==review.mode||result.kind!==kind||typeof result.id!=="string")throw Error("未确认");
    const demo=result.mode==="demo", prefix=demo?"演示：未发起真实通信。":"官方已受理请求，";
    const outcome=status(result.status)?.textContent;
    c.note=prefix+(kind==="sms"?"短信最终送达请查看记录。":kind==="call"?"外呼不代表已接听；刷新记录可查询状态或结束外呼。":"结束请求已受理，不代表通话已结束。")+(outcome?" 当前状态："+outcome+"。":"");
    c.to="";c.body="";c.endId="";refreshNeeded=true;
  }catch(e){
    if(rev!==sessionRevision||c!==state.composer)return;
    const uncertain=!e?.code||e.code==="OUTCOME_UNKNOWN"||e.code==="SESSION_CHANGED";
    if(uncertain){
      state.unresolvedOutbound={kind}; // Keep only the operation type; no body, destination or key.
      clearComposer();
    }else c.note=e.message;
  }finally{
    state.actionBusy=false;
    if(refreshNeeded&&c===state.composer)await refresh(state.selected);
    if(rev===sessionRevision)render();
  }
}
// Read-only readiness guidance uses only the selected scope and number snapshot.
// Campaign approval and sender attachment are separate; neither is inferred here.
function smsReadinessReason(num,scopeId){
  if(num.type!=="sms")return "此发件号码不是标准 SMS 号码，请选择已支持普通短信的号码。";
  if(num.outboundSms==="enabled")return "";
  const scope="当前范围："+settingsUI.scopeName(scopeId)+"。";
  if(num.outboundSms==="activating")return scope+"这个发件号码正在激活（activating）。请稍后刷新，不要重新登记或用发送短信来测试。";
  if(num.outboundSms==="registration_required")return scope+"这个发件号码报告 registration_required。请先到官网核对同一账号范围内的既有短信登记，再核对上方发件号码是否已激活。登记获批不等于号码已激活；不要为查询状态重复付费登记。";
  return scope+"尚未取得这个发件号码可外发短信的确认。请刷新并到官网核对号码及登记状态，不要据此发起付费登记。";
}
function renderCompose(d,key){
  const isSms=key==="messages", c=state.composer;
  const p=panel(isSms?"编辑短信":"语音 Agent 外呼",pill(d.mode==="demo"?"演示 · 不收费":"手动确认",d.mode==="demo"?"warn":"good"));
  p.className+=" compose-panel";
  const num=d.numbers.find(n=>n.id===d.selectedNumberId);
  const reason=!canCommunicate(d)?"当前连接未确认或仅支持读取；真实通信请使用桌面版。":
    !num||num.status!=="active"?"当前号码状态不支持通信。":
    isSms?smsReadinessReason(num,d.scopeId):
    num.type!=="sms"||num.voiceRouting==="sip_trunk"||num.agentAttached!==true?"此号码没有已确认的语音 Agent 绑定。请到官方后台检查。":"";
  const label=el("p","compose-sender","发件／主叫号码："+displayNumber(headingName(num?.phoneNumber)));p.append(label);
  const picker=numberSelect(d); if(picker && d.numbers.length>1){picker.setAttribute("aria-label","切换发件／主叫号码");p.append(picker);}
  if(!isSms)p.append(el("p","fine-print","由号码绑定的语音 Agent 处理对话，不使用本机麦克风。真人拨号需要另行开通 SIP 并接入软电话；关闭本应用不会挂断外呼。音频录音按请求关闭，但服务商仍可能保留转写。"));
  else p.append(el("p","fine-print","只支持单个国际号码的普通文本 SMS，不发送群组或附件。费用按分段及目的地计，发送前请核对对方同意。"));
  if(reason&&!c.endId)p.append(el("p","quality-note",reason));
  if(c.note){const note=el("p","compose-feedback",c.note);note.setAttribute("role","status");p.append(note);}
  if(state.unresolvedOutbound){
    const kindLabel={sms:"短信发送",call:"语音 Agent 外呼",end:"结束外呼"}[state.unresolvedOutbound.kind];
    const warning=el("p","compose-feedback",kindLabel+"结果未确认，可能已执行。请先在刚才发起操作的账号中核对官方记录；没有记录也不代表未执行。继续后发起的是新的操作，可能再次计费。");
    warning.setAttribute("role","alert");p.append(warning);
    const b=actionButton("已核对，知悉风险并继续编辑");
    b.disabled=state.actionBusy||state.busy||!canCommunicate(d);
    b.addEventListener("click",()=>{if(state.actionBusy||state.busy||!canCommunicate(state.data)||!state.unresolvedOutbound)return;state.unresolvedOutbound=null;clearComposer();render();});
    p.append(b);return p;
  }
  if(c.review){
    const r=c.review.preview;
    const box=el("section","compose-review");box.setAttribute("aria-label","确认通信内容");
    box.append(el("h3",null,d.mode==="demo"?"确认演示操作":r.kind==="end"?"确认结束外呼":r.kind==="sms"?"确认发送短信":"确认语音 Agent 外呼"),
      el("p",null,"工作范围："+settingsUI.scopeName(d.scopeId??null)),el("p",null,"主叫／发件："+r.from),el("p",null,"对方号码："+r.to));
    if(r.kind==="sms")box.append(el("pre","message-text",r.body));
    if(r.kind==="call")box.append(el("p","fine-print","由已绑定 Agent（"+r.agentId+"）按其现有配置通话，不是本人语音。"));
    box.append(el("p","fine-print",d.mode==="demo"?"不会访问运营商或产生费用。":"操作可能产生 AgentPhone 通信费用；确认后不会自动重试。预览 2 分钟内有效。"));
    const actions=el("div","compose-actions");
    const edit=actionButton("返回编辑"),send=actionButton(r.kind==="sms"?"确认发送":r.kind==="call"?"确认外呼":"确认结束","button primary confirm-outbound");
    edit.disabled=send.disabled=state.actionBusy;edit.addEventListener("click",()=>{c.review=null;c.endId="";c.note="";render();});
    send.addEventListener("click",commitCommunication);
    actions.append(edit,send);box.append(actions);p.append(box);return p;
  }
  const fields=el("div","compose-fields");
  const recipientLabel=el("label",null,"对方号码"), recipient=el("input");
  recipient.type="tel";recipient.autocomplete="off";recipient.placeholder="+12025550123";recipient.maxLength=35;
  recipient.setAttribute("aria-label","收件／拨号号码");recipient.value=c.to;recipient.disabled=!!reason||state.actionBusy;recipient.addEventListener("input",()=>{c.to=recipient.value;});
  recipientLabel.append(recipient);fields.append(recipientLabel);
  if(isSms){
    const bodyLabel=el("label",null,"短信正文"), field=el("textarea");
    field.setAttribute("aria-label","短信正文");field.rows=4;field.maxLength=1600;field.autocomplete="off";field.spellcheck=false;field.value=c.body;
    field.placeholder="输入要发送的短信…";field.disabled=!!reason||state.actionBusy;
    const count=el("small","fine-print",String(c.body.length)+" / 1600 字符（不等于计费分段）");
    field.addEventListener("input",()=>{c.body=field.value;count.textContent=String(c.body.length)+" / 1600 字符（不等于计费分段）";});
    bodyLabel.append(field,count);fields.append(bodyLabel);
  }
  const review=actionButton(isSms?"预览短信":"预览外呼","button primary");review.disabled=!!reason||state.actionBusy;
  review.addEventListener("click",()=>prepareCommunication({kind:isSms?"sms":"call",numberId:d.selectedNumberId,to:c.to,...(isSms?{body:c.body}:{})}));
  fields.append(review);p.append(fields);return p;
}

function renderUsage(d,overview) {
  const payment = sourceLink("去官方后台充值 ↗",DASHBOARD);
  payment.className = "button payment-link";
  const p = panel(overview ? "账单与充值" : "计费说明",payment); p.className += " billing-panel";
  const text = el("p",null,"在官方后台管理余额、账单、付款方式与自动充值。点击会打开浏览器，不会自动充值。");
  p.append(text);
  if (!overview) {
    const note = el("p",null,"近 30 天的账户用量不是账单金额。短信可能按多段计费，通话取决于模式与时长。查看 ");
    note.append(sourceLink("官方计费说明 ↗","https://docs.agentphone.ai/usage"),document.createTextNode("。")); p.append(note);
  }
  const hookCount = d.usage?.webhookDeliveriesLast30d;
  const summary = el("p",null,`近 30 天回调投递：${integer(hookCount)} · 号码额度：${integer(d.usage?.numbersUsed)} /${integer(d.usage?.numbersLimit)} · 剩余可分配号码：${integer(d.usage?.numbersRemaining)}`);
  if (!overview && d.usage) p.append(summary);
  if (d.errors?.usage) p.append(emptyOrFailure(d,"usage","当前用量不可用。"));
  return p;
}
function renderMetrics(d) {
  const wrap=panel("项目概况",el("span","period-label","整个项目")); wrap.className+=" project-area";
  const e=el("dl","metrics");
  e.append(metric("当前已分配号码",d.errors?.numbers?"—":integer(d.numbers.length)),metric("近 30 天短信",integer(d.usage?.messagesLast30d)),metric("近 30 天通话",integer(d.usage?.callsLast30d)));
  wrap.append(e,el("p","fine-print","短信和通话按整个项目统计，不随所选号码改变。"+(d.truncated?.numbers||d.warnings?.numbers?"号码仅统计已加载的清单。":"")));
  return wrap;
}
function applyHeader() {
  byId("view-title").textContent=headings[state.view];
  document.querySelectorAll(".nav [data-view]").forEach(b=>{
    if (b.dataset.view===state.view) b.setAttribute("aria-current","page");
    else b.removeAttribute("aria-current");
  });
}
function render() {
  applyHeader();
  if(state.closed){
    byId("connect-panel").hidden=true;byId("refresh").hidden=true;byId("account").hidden=true;
    byId("quit-app").hidden=true;byId("leave-demo").hidden=true;byId("setup-guide").hidden=true;
    byId("view-title").textContent="应用已退出";byId("mode").dataset.mode="setup";
    byId("mode-label").textContent="已退出";byId("updated").textContent="";byId("error").hidden=true;
    byId("context").textContent="已清除本次连接，可以关闭此窗口。";
    CONTENT.hidden=false;CONTENT.replaceChildren(empty("下次使用时，重新打开 Xiaosi-AgentPhone 号码管理台。"));CONTENT.setAttribute("aria-busy","false");
    document.querySelectorAll(".nav [data-view]").forEach(b=>{b.disabled=true;});return;
  }
  if(accountView()){
    byId("view-title").textContent="账号连接";
    document.querySelectorAll(".nav [data-view]").forEach(b=>{b.removeAttribute("aria-current");});
    byId("mode").dataset.mode=state.sessionMode==="demo"?"demo":"setup";
    modeLabel.textContent=state.sessionMode==="demo"?"演示模式":"本机连接";
    byId("context").textContent=state.recovering?"正在检查本机连接…":state.mutating?"正在更新本机连接…":"只在这台电脑上连接你的号码。";
    byId("updated").textContent="";byId("setup-guide").hidden=true;byId("error").hidden=true;
    CONTENT.replaceChildren();CONTENT.setAttribute("aria-busy","false");return;
  }
  const d = state.data;
  const failed = Object.keys(d?.errors || {}).filter(key => d.errors[key]);
  const sections = {numbers:"号码",messages:"短信",calls:"通话",usage:"用量"};
  const warned = Object.keys(d?.warnings || {}).filter(key => d.warnings[key]);
  const noLiveData = d?.mode === "live" && failed.includes("numbers") && failed.includes("usage");
  const mode = state.error ? (d ? "stale" : "error") : !d ? "loading" : d.mode === "demo" ? "demo" : noLiveData ? "error" : failed.length || warned.length ? "partial" : "live";
  byId("mode").dataset.mode = mode;
  modeLabel.textContent = ({live:"实号已同步",demo:"演示模式",partial:"实号部分同步",stale:"刷新失败",error:"未连通",loading:"正在连接"})[mode];
  byId("refresh").setAttribute("aria-disabled",String(state.busy));
  const banner = byId("error");
  banner.hidden = !state.error; banner.textContent = state.error;
  byId("updated").textContent = d?.updatedAt && stamp(d.updatedAt) ? (noLiveData ? "最近读取尝试：" : "数据时间：") + stamp(d.updatedAt) : "";
  const guide = byId("setup-guide"); guide.hidden = state.desktop || mode === "loading" || (d?.mode === "live" && mode === "live");
  byId("setup-title").textContent = mode === "demo" ? "连接自己的号码" : "检查本机连接设置";
  const context = byId("context");
  if(state.busy) context.textContent = d ? "正在刷新，以下仍是上次读取的结果…" : "正在获取数据…";
  else if(state.error) context.textContent = d ? `本次刷新失败。以下是上次读取的${d.mode==="demo"?"演示":"实号"}结果，不是最新状态。` : "未加载到数据。检查本地服务后可点「刷新」重试。";
  else if(mode==="demo") context.textContent = "当前展示虚构样例，未使用你的账户数据。";
  else if(noLiveData) context.textContent = "官方号码和用量均未能读取。请检查网络与项目密钥，然后刷新。";
  else if(mode==="partial") {
    const names = keys => keys.map(k=>sections[k] || "其他").join("、");
    context.textContent = [failed.length && ("未能同步：" + names(failed) + "。"),warned.length && ("部分记录未显示：" + names(warned) + "。")].filter(Boolean).join(" ");
  }
  else if(mode==="live") context.textContent = "已从官方接口读取 · 时间按本机时区显示";
  if(d?.mode==="live"&&state.saveNotice)context.textContent+=" "+state.saveNotice;
  if (!state.busy && state.notice) context.textContent += " " + state.notice;
  if(state.view!=="settings"&&d?.scopeId)context.textContent+=" · 当前子账号："+d.scopeId;
  if(state.unresolvedOutbound)context.textContent += " 上次通信结果未确认，请到短信或通话页核对；切换页面或刷新不会解除提醒。";
  CONTENT.setAttribute("aria-busy",String(state.busy));
  if(state.view==="settings"){
    CONTENT.setAttribute("aria-busy",String(settingsUI.isLoading()));
    CONTENT.replaceChildren(settingsUI.view());return;
  }
  if (!d) {
    CONTENT.replaceChildren(el("div","placeholder",state.busy ? "正在读取，请稍候…" : "可点击右上角刷新重试。")); return;
  }
  if (state.view === "numbers") CONTENT.replaceChildren(renderNumbers(d,true));
  else if (state.view === "messages" || state.view === "calls") CONTENT.replaceChildren(renderCompose(d,state.view),renderCommunication(d,state.view));
  else if (state.view === "usage") CONTENT.replaceChildren(renderMetrics(d),renderUsage(d,false));
  else { const opener=el("div","overview-grid"); opener.append(renderNumbers(d,false)); if(d.selectedNumberId && !d.errors?.numbers) opener.append(recentActivity(d)); CONTENT.replaceChildren(opener,renderMetrics(d),renderUsage(d,true)); }
}
function go(view) {
  if (!Object.hasOwn(headings,view) || view===state.view || state.actionBusy) return;
  window.location.hash = view;
}
window.addEventListener("hashchange",()=>{
  const view = window.location.hash.slice(1);
  if (!Object.hasOwn(headings,view) && view) return;
  if(state.actionBusy){window.history.replaceState(null,"",window.location.pathname+window.location.search+"#"+state.view);return;}
  if(state.view!==(view||"overview")){clearComposer();if(state.view==="settings")settingsUI.leave();}
  state.view = view || "overview";
  render(); byId("view-title").focus?.();
  if(state.view==="settings")void settingsUI.load();
});
async function refresh(id = state.selected) {
  if(state.actionBusy)return false;
  state.composer.review=null;
  const run = ++serial;
  activeRequest?.abort();
  const controller = new AbortController(); activeRequest=controller;
  state.busy=true; state.error=""; state.notice=""; render();
  const timeout=setTimeout(()=>controller.abort(),30000);
  try {
    const opt={cache:"no-store",signal:controller.signal,headers:authHeaders()};
    let res=await fetch(id ? "/api/overview?"+new URLSearchParams({numberId:id}) : "/api/overview",opt);
    const lostSelection = res.status===404 && !!id;
    if (lostSelection) {
      if (run!==serial) return;
      res=await fetch("/api/overview",opt);
    }
    const d=await res.json();
    if (run!==serial) return;
    if(!res.ok && state.desktop && (res.status===403 || (res.status===409 && ["SESSION_REQUIRED","SESSION_CHANGED"].includes(d?.code)) || d?.mode==="setup")){
      const canRecover=res.status!==403&&!!state.vault?.saved;
      maskForRecovery(res.status===403?"本机授权已失效，请重新打开应用。":"连接状态已改变，已隐藏旧数据。",canRecover);
      if(canRecover&&!state.recovering)await reconcile("return");
      return false;
    }
    if(!res.ok) throw new Error(typeof d.error==="string"? d.error : "无法读取号码数据，请稍后重试。");
    if(!d || !["demo","live"].includes(d.mode) || !Array.isArray(d.numbers) || !Array.isArray(d.messages) || !Array.isArray(d.calls)) throw new Error("服务返回的数据格式不正确。");
    if(state.data && (!sameWorkspace(state.data,d)||state.data.mode!==d.mode)){
      clearWorkspaceInputs();settingsUI.observe(d);state.notice="工作范围已改变，旧草稿与显示选项已清除。";
    }
    if (state.selected !== (d.selectedNumberId||"") || state.data?.mode !== d.mode) {
      state.reveal.messages = false; state.reveal.calls = false; clearComposer();
    }
    state.data=d; state.selected=d.selectedNumberId||"";markAccess();
    if (lostSelection) state.notice="原号码不在当前清单中，已重置选择。";
    return true;
  } catch(e) {
    if(run!==serial) return;
    state.error=e?.name==="AbortError" ? "获取超时，请稍后重试。" : (e instanceof SyntaxError || e instanceof TypeError ? "无法连接本地服务，请确认管理台仍在运行。" : "读取失败：" + e.message);
    if (id && state.selected && id !== state.selected) state.notice="切换号码失败，仍显示之前选中的号码。";
    return false;
  } finally {
    clearTimeout(timeout);
    if(run===serial){ state.busy=false;render(); }
  }
}
document.querySelectorAll(".nav [data-view]").forEach(button => button.addEventListener("click",()=>go(button.dataset.view)));
byId("skip").addEventListener("click",event=>{event.preventDefault();byId("main").focus();});
byId("refresh").addEventListener("click",async()=>{
  if(state.busy||state.booting||state.actionBusy)return;
  if(state.statusUnknown)await reconcile("boot");else if(state.view==="settings"){await refresh();await settingsUI.load();}else await refresh();
});
byId("account").addEventListener("click",()=>{if(state.sessionMode==="live")changeSession("setup");else beginConnect();});
byId("leave-demo").addEventListener("click",()=>changeSession("leaveDemo"));
byId("quit-app").addEventListener("click",async()=>{
  if(!state.desktop || !capability || state.mutating || state.actionBusy) return;
  clearTimeout(retryTimer);
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),10000);
  state.mutating=true;render();
  try {
    const r=await fetch("/api/quit",{method:"POST",headers:authHeaders(),cache:"no-store",signal:controller.signal,referrerPolicy:"same-origin"});
    if(!r.ok || !(await r.json())?.closed) throw Error();
    dropSnapshot();byId("api-key").value="";capability="";try{window.sessionStorage?.removeItem("ap-launch");}catch{}
    state.closed=true;render();byId("view-title").focus?.();
  } catch {state.restoreError="未能确认应用已退出，请重试。"; if(!state.pane)state.error=state.restoreError;}
  finally{clearTimeout(timer);state.mutating=false;render();}
});
byId("remember-key").addEventListener("change",()=>{state.rememberChoice=byId("remember-key").checked;render();});
byId("restore-saved").addEventListener("click",()=>state.sessionMode==="demo"?changeSession("leaveDemo"):reconcile("manual"));
byId("forget-saved").addEventListener("click",()=>changeSession("setup"));
byId("try-demo").addEventListener("click",()=>changeSession("demo"));
byId("connect-form").addEventListener("submit",event=>{event.preventDefault();changeSession("live");});
window.addEventListener("pagehide",()=>{byId("api-key").value="";});
const start = window.location.hash.slice(1);
if(Object.hasOwn(headings,start)) state.view=start;
reconcile("boot");
