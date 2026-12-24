"use strict";
// The renderer only talks to the loopback application. No provider credentials,
// dashboard cookies or user-supplied remote URLs are used here.
const settingsUI = (() => {
  const home = "https://agentphone.ai/settings";
  const dashboard = "https://agentphone.ai/dashboard";
  const idOK = x => typeof x==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(x);
  const goodScope = x => x===null || idOK(x);
  const scopeName = x => x===null?"默认账号（未指定子账号）":idOK(x)?"子账号："+x:"范围尚未核实";
  let current=null, readNo=0, reader=null, loading=false, error="", review=null, draft="", actionNote="", uncertain=null;
  const blank = () => {review=null;draft="";actionNote="";};
  function invalidate(session=false) {
    ++readNo;reader?.abort();reader=null;loading=false;current=null;error="";blank();
    if(session)uncertain=null;
  }
  function eligible(){return state.sessionMode==="demo" || (state.sessionMode==="live"&&state.desktop&&!!capability);}
  function writable(){
    return !state.closed&&!state.pane&&!state.busy&&!state.mutating&&!state.actionBusy&&!state.unresolvedOutbound&&
      !state.error&&!loading&&!error&&!!current&&eligible()&&current.mode===state.data?.mode&&
      sameWorkspace(current,state.data);
  }
  function known(s){return s && Array.isArray(s.subAccounts) && !s.errors?.subAccounts;}
  function validSnapshot(s){
    if(!workspaceOK(s)||!["demo","live"].includes(s.mode)||s.mode!==state.sessionMode||
        !s.errors||typeof s.errors!=="object"||Array.isArray(s.errors))return false;
    if(s.accountId!==null&&!idOK(s.accountId))return false;
    if(s.subAccounts!==null&&(!Array.isArray(s.subAccounts)||s.subAccounts.length>500||
       s.subAccounts.some(row=>!row||!idOK(row.id)||typeof row.name!=="string"||row.name.length>400)))return false;
    if(s.scopeId!==null&&s.subAccounts!==null)return false;
    return true;
  }
  function invalidSession(res,data){
    return state.desktop&&(res.status===403||["SESSION_REQUIRED","SESSION_CHANGED"].includes(data?.code));
  }
  function failClosed(status,duringCommit=false){
    // Losing the local capability must never reveal a previous snapshot. A changed
    // workspace may restore via read-only verification, never by replaying the write.
    const recover=status!==403&&!!state.vault?.saved;
    if(duringCommit)uncertain={kind:"unknown"};
    maskForRecovery("本机授权或账号范围已改变，旧记录已隐藏。请核对连接。"+
      (duringCommit?"若刚才已确认设置操作，请先到官网核对结果，不要重复提交。":""),recover);
    if(recover&&!state.actionBusy&&!state.recovering)void reconcile("return");
  }
  async function load(){
    if(state.view!=="settings"||state.pane||state.closed||state.mutating||state.actionBusy||state.booting||!eligible())return;
    const seq=++readNo,rev=sessionRevision;reader?.abort();const ctrl=new AbortController();reader=ctrl;
    // Clearing the old snapshot makes an unavailable read distinct from an empty result.
    loading=true;current=null;review=null;error="";render();
    const timer=setTimeout(()=>ctrl.abort(),15000);
    try{
      const res=await fetch("/api/settings",{method:"GET",headers:authHeaders(),cache:"no-store",signal:ctrl.signal});
      const out=await res.json();
      if(seq!==readNo||rev!==sessionRevision||state.view!=="settings")return;
      if(!res.ok){if(invalidSession(res,out)){failClosed(res.status);return;}throw Error();}
      if(!validSnapshot(out))throw Error();
      current=out;
      if(state.data?.mode && (out.mode!==state.data.mode || !sameWorkspace(out,state.data))){
        // Never display old numbers while scoped configuration is fresher than overview.
        blank();invalidateWorkspaceScope();await refresh("");
      }
    }catch{
      if(seq===readNo&&rev===sessionRevision)error="未能读取账号设置。请检查连接后刷新；这不代表没有子账号。";
    }finally{clearTimeout(timer);if(seq===readNo){reader=null;loading=false;}render();}
  }
  async function post(path,payload){
    const ctrl=new AbortController(),tm=setTimeout(()=>ctrl.abort(),20000),rev=sessionRevision;
    try{
      const res=await fetch("/api/settings/"+path,{method:"POST",headers:{...authHeaders(),"Content-Type":"application/json"},cache:"no-store",referrerPolicy:"same-origin",signal:ctrl.signal,body:JSON.stringify(payload)});
      const data=await res.json();
      if(!res.ok){if(rev===sessionRevision&&invalidSession(res,data)){failClosed(res.status,path==="commit");throw Error("连接已失效。");}const e=Error(typeof data.error==="string"?data.error:"操作未获确认。");e.code=typeof data.code==="string"?data.code:(path==="prepare"||[400,401,403,404,415,422,429].includes(res.status)?"REJECTED":null);throw e;}
      return data;
    }finally{clearTimeout(tm);}
  }
  function fresh(input,p){
    return p && p.kind===input.kind&&sameWorkspace(p,current)&&
      (input.kind==="create"||p.id===input.id) && (input.kind==="switch"||p.name===input.name) &&
      (input.kind==="create"||input.id===null||current?.subAccounts?.some(s=>s.id===input.id&&s.name===p.previousName));
  }
  async function prepare(input){
    if(!writable()||uncertain)return;
    const rev=sessionRevision;
    let request={...input};
    if("name" in request){request.name=request.name.trim();if(!request.name||[...request.name].length>100){actionNote="请输入 1 至 100 个字符的名称。";render();return;}}
    state.actionBusy=true;review=null;actionNote="正在核对操作范围…";render();
    try{
      const res=await post("prepare",{...request,expectedScopeId:current.scopeId,expectedWorkspaceVersion:current.workspaceVersion});if(rev!==sessionRevision)return;
      if(!fresh(request,res.preview)||!sameWorkspace(res,current)||typeof res.token!=="string"||!/^[a-f0-9]{64}$/.test(res.token)||res.mode!==current.mode)throw Error();
      review={token:res.token,preview:res.preview,mode:res.mode};actionNote="";
    }catch(e){if(rev===sessionRevision)actionNote=e.code?e.message:"未能预览，未执行任何更改。";}
    finally{state.actionBusy=false;render();if(review)CONTENT.querySelector(".settings-confirm")?.focus?.();else if(state.view==="settings")byId("view-title").focus?.();}
  }
  async function commit(){
    if(!writable()||!review||!sameWorkspace(current,review.preview)||uncertain)return;
    const rev=sessionRevision,r=review;review=null;state.actionBusy=true;actionNote="正在提交，请勿重复操作…";render();
    let reload=false,scopeMayChange=false;
    try{
      const result=await post("commit",{token:r.token});if(rev!==sessionRevision)return;
      if(result?.accepted!==true||!workspaceOK(result)||r.preview.kind!==result.kind||result.mode!==r.mode||
        (r.preview.kind==="switch"?result.workspaceVersion===r.preview.workspaceVersion:!sameWorkspace(result,r.preview))||
        !goodScope(result.scopeId)||!goodScope(result.id)||result.scopeId!==(r.preview.kind==="switch"?r.preview.id:r.preview.scopeId)||
        (r.preview.kind!=="create"&&result.id!==r.preview.id)||(r.preview.kind==="create"&&!idOK(result.id)))throw Error();
      scopeMayChange=r.preview.kind==="switch";reload=true;draft="";
      actionNote=r.preview.kind==="switch"?"当前应用范围已切换；旧范围的选择、草稿与预览已清除。":r.preview.kind==="create"?"子账号已创建。":"子账号名称已更新。";
    }catch(e){
      if(rev!==sessionRevision)return;
      if(!e.code||["OUTCOME_UNKNOWN","SESSION_CHANGED"].includes(e.code)){
        uncertain={kind:r.preview.kind};draft="";scopeMayChange=r.preview.kind==="switch";reload=true;actionNote="";
      }else actionNote=e.message;
    }finally{
      state.actionBusy=false;
      if(rev===sessionRevision){
        if(scopeMayChange){invalidateWorkspaceScope();current=null;}
        if(scopeMayChange)await refresh("");
        if(reload)await load();
      }
      render();if(rev===sessionRevision&&state.view==="settings"&&!state.pane)byId("view-title").focus?.();
    }
  }
  const btn=(text,fn,cls="button")=>{const b=actionButton(text,cls);b.addEventListener("click",fn);return b;};
  const note=(text,alert=false)=>{const p=el("p","compose-feedback",text);p.setAttribute("role",alert?"alert":"status");return p;};
  function officialCard(title,desc,action,link=home,danger=false){
    const card=el("article","setting-option"+(danger?" settings-danger":""));
    card.append(el("h3",null,title),el("p",null,desc),sourceLink(action+" ↗",link));return card;
  }
  function official(){
    const p=panel("需要官网确认的操作",pill("在系统浏览器打开",""));
    p.append(el("p","fine-print","这些功能需要官网会话；公开 API 没有提供相应的账户管理接口。打开链接不会提交操作，也不会同步本应用选择的子账号。请先核对官网上的账号和角色。"));
    const grid=el("div","settings-grid");
    grid.append(
      officialCard("个人资料","官网 Settings → Profile 显示姓名与邮箱。本应用不能通过 API 密钥读取个人资料。","在官网查看个人资料"),
      officialCard("项目名称","官网 Settings → Project → Rename：核对项目名称和标识，再重命名。与子账号改名不同。","在官网管理项目"),
      officialCard("团队成员","官网 Settings → Team → Invite：查看成员、角色及加入日期，按邮箱邀请成员。邀请会改变访问权限。","在官网管理团队"),
      officialCard("API 密钥","官网 Settings → API Keys：查看掩码前缀与创建日期，用 New Key 创建、Revoke 撤销。轮换时先验证新密钥再撤销旧密钥，避免其他客户端断连。","在官网管理密钥"),
      officialCard("账单与付款","余额、交易收据、银行卡、自动充值及通话录音加购在 Billing 管理。本机统计不是账单。","在官方后台打开 Billing",dashboard),
      officialCard("删除整个账户","官网 Settings → Danger Zone → Delete account。删除账户会释放账户下的全部号码。这不是断开本机连接，也不等于删除一个子账号。","在官网检查注销条件",home,true)
    );p.append(grid);return p;
  }
  function renderReview(p){
    const r=review.preview;
    const card=el("section","compose-review");
    card.setAttribute("aria-label","设置操作预览");
    card.append(el("h3",null,({create:"确认创建子账号",rename:"确认重命名子账号",switch:"确认切换工作范围"})[r.kind]),el("p",null,"当前范围："+scopeName(r.scopeId)));
    if(r.kind==="switch"){
      card.append(el("p",null,"切换至："+scopeName(r.id)+(r.previousName?"（"+r.previousName+"）":"")),el("p",null,"仅切换本应用，不改变官网登录。旧号码、通信草稿、预览及搜索会清空；后续通信使用新范围，费用仍由主账号承担。"));
    }else if(r.kind==="create")card.append(el("p",null,"新子账号名称："+r.name),el("p",null,"将在当前主账号下新建隔离空间，共享钱包。本操作不会购买号码。"));
    else card.append(el("p",null,"子账号："+r.id),el("p",null,"原名称："+r.previousName),el("p",null,"新名称："+r.name));
    card.append(el("p","fine-print",review.mode==="demo"?"本次为演示，不影响真实账号。":"两分钟内有效；不会自动重试。"));
    const actions=el("div","compose-actions");
    actions.append(btn("返回编辑",()=>{review=null;actionNote="";render();}),btn("确认设置操作",commit,"button primary settings-confirm"));card.append(actions);p.append(card);
  }
  function subscriptions(p){
    const s=current;
    if(actionNote)p.append(note(actionNote));
    if(uncertain){
      p.append(note("上次设置操作结果未确认。先核对真实记录，列表为空并不代表没执行；不会自动重试。",true));
      const a=btn("已核对设置，重新编辑",()=>{if(!writable())return;uncertain=null;blank();render();});a.disabled=!writable();p.append(a);return;
    }
    if(review){renderReview(p);return;}
    if(state.unresolvedOutbound){p.append(note("有一项通信结果未确认。先去短信或通话页核对，再更改设置或切换范围。",true));}
    if(s.scopeId!==null){
      p.append(el("p",null,"只显示当前子账号的号码和通信，不列出主账号的其他子账号。主账号管理密钥、成员和账单。"));
      const b=btn("预览返回默认账号",()=>prepare({kind:"switch",id:null}));b.disabled=!writable();p.append(b);return;
    }
    if(!known(s)){
      p.append(note("子账号列表未能核实，可能无管理权限或服务暂不可用。请在官方设置核对。",true),sourceLink("在官网查看子账号 ↗",home));return;
    }
    p.append(el("p","fine-print","各子账号的号码、消息和通话互相隔离，共享主账号的钱包。在此管理子账号不会自动购号。"));
    const row=el("div","settings-edit");const label=el("label",null,"子账号名称（用于创建或改名）");
    const input=el("input");input.type="text";input.maxLength=200;input.autocomplete="off";input.spellcheck=false;input.value=draft;input.placeholder="例如：客户支持";input.setAttribute("aria-label","子账号名称");input.addEventListener("input",()=>{draft=input.value;});label.append(input);row.append(label);
    const create=btn("预览创建",()=>prepare({kind:"create",name:draft}));create.disabled=!writable();row.append(create);p.append(row);
    if(s.subAccounts.length===0){p.append(el("p","fine-print","已核实：当前列表为空。"));return;}
    const list=el("ul","settings-list");
    for(const sub of s.subAccounts){
      const li=el("li"),a=el("div");a.append(el("strong",null,sub.name||"未命名"),el("small","subtext",sub.id));li.append(a);
      const actions=el("div","settings-actions");
      for(const [title,request] of [["切换至此账号",()=>({kind:"switch",id:sub.id})],["预览改名",()=>({kind:"rename",id:sub.id,name:draft})]]){
        const b=btn(title,()=>prepare(request()));b.setAttribute("aria-label",title+"："+sub.name);b.disabled=!writable();actions.append(b);
      }
      if(sub.createdAt&&stamp(sub.createdAt))a.append(el("small","subtext","创建于 "+stamp(sub.createdAt)));
      const remove=sourceLink("在官网删除子账号 ↗",home);remove.setAttribute("aria-label","在官网核对并删除子账号："+sub.name+"（在浏览器中打开）");actions.append(remove);
      li.append(actions);list.append(li);
    }
    p.append(list,el("p","fine-print","删除子账号请到官网 Settings → Sub-Accounts，在对应行核对名称与 ID 后选择 Delete。此链接不预选或删除任何账号。官方未明确资源级联、费用或恢复规则；涉及号码时先核对官方后果。"));
  }
  function trend(p,title,rows,period){
    const details=el("details","settings-trend");details.append(el("summary",null,title));
    if(!Array.isArray(rows))details.append(el("p",null,"该时段记录不可用。"));
    else if(!rows.length)details.append(el("p",null,"已读取，无返回记录；不推算费用。"));
    else {
      const list=el("ul","trend-list");
      for(const x of rows){if(!x||typeof x[period]!=="string")continue;list.append(el("li",null,x[period]+"：短信 "+integer(x.messages)+" · 通话 "+integer(x.calls)+" · 回调 "+integer(x.webhooks)));}
      details.append(list);
    }p.append(details);
  }
  function view(){
    const wrap=el("div","settings-page"),p=panel("账号与工作范围",pill(state.sessionMode==="demo"?"演示 · 本机模拟":"按当前连接读取",state.sessionMode==="demo"?"warn":""));
    p.append(el("p",null,"先确认你在管理哪个账号，再调整子账号或前往官网处理受保护的设置。"));
    if(!eligible())p.append(note("源码浏览器未开放真实账号设置。请使用桌面应用，或在官网管理。"));
    else if(loading)p.append(note("正在读取账号设置…"));
    else if(error)p.append(note(error,true));
    if(current){
      if(Object.keys(current.errors).length)p.append(note("部分设置未能核对。缺少的项目已单独标示，不会显示成零或空列表。",true));
      p.append(el("p","scope-label","当前范围："+scopeName(current.scopeId)),
        el("p","fine-print","密钥所属账号 ID："+(current.accountId||"不可用")+"（不是当前子账号 ID）。"));
    }
    wrap.append(p);
    const sub=panel("子账号",pill("应用内管理 · 删除在官网",""));
    if(current)subscriptions(sub);else sub.append(el("p","fine-print","本地操作将在设置读取成功后开放。"),sourceLink("在官网查看子账号 ↗",home));
    wrap.append(sub,official());
    if(current){const usage=panel("当前范围用量",pill("计数 · 不是账单",""));
      usage.append(el("p","fine-print","不同消息可能产生不同计费分段；这些统计不能换算成余额或交易金额。"));
      trend(usage,"近 30 天 · 按日查看",current.daily,"date");trend(usage,"近 6 个月 · 按月查看",current.monthly,"month");wrap.append(usage);}
    return wrap;
  }
  function leave(){invalidate(false);}
  function observe(snapshot){if(current&&!sameWorkspace(current,snapshot))invalidate(false);else if(!current)blank();}
  return {load,view,leave,observe,reset:()=>invalidate(true),scopeName,activeScope:()=>current?.scopeId,isLoading:()=>loading};
})();
