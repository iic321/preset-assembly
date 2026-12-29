'use strict';
window.setupReforge = function ({getState, $, escape:esc, icon, ask, download, transact, currentConnection, openAISettings, chooseConnection, refreshConnections, toast, syncTray}) {

  const R=PresetReforge, D=PresetDraft, by=id=>$('#rf-'+id), dialog=by('dialog');
  let scope, items=[], chosen=new Set(), groups=[], roles=[], preview, controller, record;
  let library={entries:[],active:'',name:'',text:''}, timer, currentDoc;
  const status=s=>by('status').textContent=s;
  const origin=()=>scope==='left'?getState().left:getState();
  const source=()=>scope==='left'?getState().left?.items || []:getState().tray;
  const idOf=i=>scope==='left'?i.prompt.identifier:i.key;
  const mapKey=()=>scope==='left'?'reforgeRoles':'trayRoles';
  const fields={oldAliases:'人设原名与别称',newName:'人设新名字',oldEpithet:'原人设称谓',newEpithet:'新人设称谓',altEpithet:'另一语言的称谓',newAlt:'对应的新称谓',duty:'职能'};
  function drawRoles(){
    by('role-count').textContent=roles.length+' 位';
    by('roles').innerHTML=roles.map((r,i)=>`<div class="rf-role">${Object.entries(fields).map(([key,label])=>`<label class="field">${label}<input data-role="${i}" data-field="${key}" value="${esc(r[key])}"></label>`).join('')}<button class="icon-button" data-remove="${i}" aria-label="删除角色">${icon('trash')}</button></div>`).join('');
  }
  by('roles').oninput=e=>{const {role,field}=e.target.dataset;roles[role][field]=e.target.value;};
  by('roles').onclick=e=>{const b=e.target.closest('[data-remove]');if(b){roles.splice(+b.dataset.remove,1);drawRoles();}};
  by('add').onclick=()=>{roles.push({});drawRoles();by('roles').querySelector('.rf-role:last-child input').focus();};
  by('scan').onclick=()=>{roles=R.scan(items,roles);drawRoles();status('已补充本地识别到的预设人设');};
  by('save-roles').onclick=()=>{
    if(transact('已保存角色映射',()=>{origin()[mapKey()]=structuredClone(roles);}))status('映射已保存到工程');
  };
  function counts(){
    by('count').textContent='已选 '+chosen.size+' 条';
    by('identify-scope').textContent=chosen.size?'AI 识别只发送勾选的 '+chosen.size+' 条。':'未勾选，AI 识别将发送当前范围全部 '+items.length+' 条。';
    by('identify').disabled=!!controller||!items.length;
    for(const box of by('dialog').querySelectorAll('[data-group],#rf-all')){
      const list=box.id?visible:visible.filter(x=>x.group===box.dataset.group);
      const count=list.filter(i=>chosen.has(i.identifier)).length;
      box.checked=!!count && count===list.length;
      box.indeterminate=count>0 && count<list.length;
      if(box.hasAttribute('data-group')){
        box.title=(box.checked?'取消全选':'全选')+'「'+box.dataset.group+'」';
        box.setAttribute('aria-label',box.title);
      }
    }
    for(const id of ['names','body'])by(id).disabled=!!controller||!chosen.size;
    resultCounts();
  }
  function resultCounts(){
    by('discard').hidden=!preview?.rows.length;
    by('apply').disabled=!!controller||!preview?.rows.some(x=>x.checked);
    by('apply').textContent='应用所选'+(preview?' · '+preview.rows.filter(x=>x.checked).length:'');
  }
  let visible=[];
  function drawList(){
    const q=by('search').value.trim().toLowerCase();
    visible=items.filter(i=>!q||(i.name+'\n'+i.content).toLowerCase().includes(q));
    by('list').innerHTML=groups.map((g,index)=>{
      const entries=visible.filter(i=>i.group===g);
      if(!entries.length)return '';
      return `<details ${q||index===0?'open':''}><summary><input type="checkbox" data-group="${esc(g)}">${esc(g)} · ${entries.length}</summary><div>${entries.map(i=>`<label title="${esc(i.name)}"><input type="checkbox" data-entry="${esc(i.identifier)}" ${chosen.has(i.identifier)?'checked':''}><span>${esc(i.name || i.identifier)}</span></label>`).join('')}</div></details>`;
    }).join('')||'没有匹配的条目';
    counts();
  }
  function check(e){
    const b=e.target;
    if(!b.matches('input[type=checkbox]'))return;
    const entries=visible.filter(i=>b.id || (b.hasAttribute('data-entry')?i.identifier===b.dataset.entry:i.group===b.dataset.group));
    for(const i of entries)chosen[b.checked?'add':'delete'](i.identifier);
    for(const el of by('list').querySelectorAll('[data-entry]'))el.checked=chosen.has(el.dataset.entry);
    if(scope==='tray')syncTray(items.filter(i=>chosen.has(i.identifier)).map(i=>i.identifier));
    counts();
  }
  by('search').oninput=drawList;
  by('all').onchange=by('list').onchange=check;
  function loadScope(next,keep=false){
    scope=next;by('scope').value=scope;
    const state=getState(), doc=origin();
    currentDoc=scope==='left'?doc.id:'tray';
    by('doc').textContent=scope==='left'?doc.name:'临时箱';
    const labels=new Map();
    if(scope==='left')for(const g of PresetNavigation.catalog(doc).groups)for(const key of g.keys)labels.set(key,g.label);
    items=source().filter(i=>!i.missing&&!i.prompt.marker).map(i=>({identifier:idOf(i),name:i.prompt.name||'',content:i.prompt.content||'',group:labels.get(i.key)||i.origin?.name||'未分组'}));
    groups=[...new Set(items.map(x=>x.group))];
    chosen=new Set(items.filter(i=>scope==='tray'?state.checked.includes(i.identifier):keep&&chosen.has(i.identifier)).map(i=>i.identifier));
    roles=structuredClone(doc[mapKey()]??R.scan(items));
    by('search').value='';
    preview=null;by('preview').replaceChildren();drawRoles();drawList();
    status('勾选条目后，每批发送一次请求。');
  }
  by('scope').onchange=()=>loadScope(by('scope').value);
  by('settings').onclick=openAISettings;
  by('connection').onchange=e=>chooseConnection(e.target.value);
  const ready=D.readRecord('rf-library').then(value=>{if(value)library=value;}).catch(()=>status('无法读取提示词库'));
  function persist(){
    clearTimeout(timer);
    return D.writeRecord('rf-library',library).catch(()=>status('浏览器保存失败，请导出提示词'));
  }
  function promptStatus(){
    const builtin=by('library').value==='builtin';
    by('length').textContent=builtin?'已启用':library.text.length+' 字';
    by('text').placeholder=builtin?'已导入并使用内置提示词。':'这里导入重塑要求。输入提示词，或拖入 TXT、JSON、Markdown 文件';
  }
  function edit(){
    library.name=by('title').value;library.text=by('text').value;
    if(!library.active&&(library.name||library.text))by('library').value='draft';
    promptStatus();
    clearTimeout(timer);timer=setTimeout(persist,250);
  }
  function showLibrary(){
    by('library').innerHTML='<option value="builtin">内置重塑提示词（默认）</option><option value="draft">新提示词</option>'+library.entries.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('');
    by('library').value=library.active||(library.name||library.text?'draft':'builtin');by('title').value=library.name;by('text').value=library.text;
    by('delete').disabled=!library.active;promptStatus();
  }
  function pick(p={}){
    Object.assign(library,{active:p.id||'',name:p.name||'',text:p.text||''});showLibrary();persist();
  }
  by('text').oninput=by('title').oninput=edit;
  by('library').onchange=e=>{
    if(e.target.value==='draft')return by('new').click();
    pick(library.entries.find(p=>p.id===e.target.value));
  };
  by('save').onclick=()=>{
    edit();
    if(!library.text.trim())return status('先填写提示词');
    const p={id:library.active||PresetCore.uid(),name:library.name.trim()||'提示词 '+(library.entries.length+1),text:library.text};
    const i=library.entries.findIndex(x=>x.id===p.id);
    if(i<0)library.entries.push(p);else library.entries[i]=p;
    pick(p);status('已保存「'+p.name+'」');
  };
  by('new').onclick=()=>{pick();by('library').value='draft';promptStatus();by('title').focus();};
  by('clear').onclick=()=>{by('text').value='';edit();};
  by('delete').onclick=async()=>{
    if(await ask('删除提示词','删除当前保存的提示词？','删除')){
      library.entries=library.entries.filter(p=>p.id!==library.active);pick();
    }
  };
  for(const ext of ['txt','json'])by(ext).onclick=()=>download(ext==='txt'?library.text:{name:library.name,prompt:library.text},(library.name||'重塑提示词')+'.'+ext);
  async function importPrompt(file){
    if(!file)return;
    try{
      let text=(await file.text()).replace(/^\uFEFF/,''),name=file.name.replace(/\.[^.]+$/,'');
      if(/\.json$/i.test(file.name)){
        const obj=JSON.parse(text);
        const extract=v=>typeof v==='string'?v:v?.prompt??v?.content??v?.text??v?.system??v?.instruction;
        const list=Array.isArray(obj)?obj:obj?.messages??obj?.prompts;
        const value=Array.isArray(list)?list.map(extract).filter(x=>typeof x==='string').join('\n\n'):extract(obj);
        if(typeof value==='string' && value.trim())text=value;
        if(typeof obj?.name==='string')name=obj.name;
      }
      pick({name,text});by('prompt-box').open=true;status('已导入「'+name+'」，点击保存可加入提示词库');
    }catch{status('文件读取失败，请检查 JSON 格式和文件编码');}
  }
  by('import').onclick=()=>by('file').click();
  by('file').onchange=e=>{importPrompt(e.target.files[0]);e.target.value='';};
  by('prompt-box').ondragover=e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();by('prompt-box').classList.add('rf-hover');}};
  by('prompt-box').ondragleave=()=>by('prompt-box').classList.remove('rf-hover');
  by('prompt-box').ondrop=e=>{e.preventDefault();by('prompt-box').classList.remove('rf-hover');importPrompt(e.dataTransfer.files[0]);};
  by('open').onclick=async()=>{
    await ready;
    const state=getState();
    by('scope').options[0].disabled=!state.left;by('scope').options[1].disabled=!state.tray.length;
    refreshConnections();showLibrary();
    const next=state.left?'left':'tray';
    loadScope(next,currentDoc===state.left?.id);
    dialog.showModal();
  };

  function showPreview(log,raw){
    const ctx=log.ctx;
    if(log.doc!==currentDoc)throw Error('请先打开这次请求使用的预设或临时箱');
    if(ctx.phase==='identify'){
      const found=R.readIdentities(raw,ctx,roles);
      roles=found.roles;drawRoles();by('role-box').open=true;
      const note=found.count?'AI 识别到 '+found.count+' 位预设人设，核对后点「保存映射」。':'AI 没有识别到原文中出现的人设名称。';
      status(note);return note;
    }
    const result=R.parse(raw,ctx);
    preview={...result,ctx};
    const latest=new Map(source().map(i=>[idOf(i),i.prompt]));
    for(const row of preview.rows){
      const p=latest.get(row.item.identifier);
      row.stale=!p || (p.content||'')!==row.item.content || (p.name||'')!==row.item.name;
      row.checked=!row.stale&&!row.issue;
    }
    by('preview').innerHTML=preview.rows.length?`<div class="rf-bar"><b>修改预览 · ${preview.rows.length}</b><label><input id="rf-select-results" type="checkbox">全选修改</label></div>`+
      preview.rows.map(({item,issue,stale,checked},i)=>`<details class="recipe-row" ${i===0?'open':''}>
      <summary><input type="checkbox" data-result="${i}" aria-label="应用「${esc(item.name||item.identifier)}」" ${checked?'checked':''} ${stale?'disabled':''}>${esc(item.name||item.identifier)} ${stale?' · 原文已变动':esc(issue)}</summary></details>`).join(''):'';
    if(preview.rows.length)showDiff(by('preview').querySelector('details'));
    by('prompt-box').open=by('role-box').open=false;
    const missing=(result.missing||0)+ctx.skipped.length;
    status(`${preview.rows.length} 条改动${missing?'，'+missing+' 条跳过或未返回':''}。${preview.rows.length?'核对后应用。':'可在日志中查看回复。'}`);
    counts();syncResults();
    return by('status').textContent;
  }
  function showDiff(panel){
    if(!panel.open||panel.querySelector('.field-diff'))return;
    const i=panel.querySelector('[data-result]').dataset.result;
    const {item,name,content}=preview.rows[i];
    panel.insertAdjacentHTML('beforeend',`<div class="field-diff"><section><b>修改前</b><pre>${esc(item.content)}</pre></section>
      <section class="field"><b>修改后</b>${name!==item.name?`<input data-title="${i}" aria-label="条目名称" value="${esc(name)}">`:''}<textarea data-edit="${i}" rows="8"></textarea></section></div>`);
    panel.querySelector('textarea').value=content;
  }
  by('preview').addEventListener('toggle',e=>{if(e.target.matches('details'))showDiff(e.target);},true);
  by('discard').onclick=()=>{
    preview=null;by('preview').replaceChildren();resultCounts();
    by('prompt-box').open=true;status('已取消本次修改，原预设保持不变。');
  };
  function syncResults(){
    const all=by('select-results');if(!all)return;
    const rows=preview.rows.filter(r=>!r.stale);
    all.checked=rows.length>0&&rows.every(r=>r.checked);all.indeterminate=!all.checked&&rows.some(r=>r.checked);
  }
  by('preview').oninput=e=>{
    const b=e.target,d=b.dataset;
    if(b===by('select-results')){
      for(const x of by('preview').querySelectorAll('[data-result]:enabled'))preview.rows[x.dataset.result].checked=x.checked=b.checked;
    }else if('result'in d)preview.rows[d.result].checked=b.checked;
    else if('edit'in d)preview.rows[d.edit].content=b.value;
    else if('title'in d)preview.rows[d.title].name=b.value;
    if(b.type==='checkbox'){resultCounts();syncResults();}
  };
  by('apply').onclick=()=>{
    const rows=preview.rows.filter(r=>r.checked);
    const current=new Map(source().map(i=>[idOf(i),i]));
    if(!rows.length)return;
    if(transact('已应用防路由重塑',()=>{
      for(const {item,content,name} of rows){
        const live=current.get(item.identifier);
        if(!live||(live.prompt.content||'')!==item.content||(live.prompt.name||'')!==item.name)throw Error('条目已经变动，请从日志重新预览');
        if(name!==item.name)live.prompt.name=name;
        if(content!==item.content)live.prompt.content=content;
        delete live.semantic;
      }
      if(preview.ctx.phase==='titles'){
        const merged=structuredClone(roles);
        for(const {index,oldNames,...r} of preview.roles){
          const existing=merged.find(x=>R.aliases(x).some(a=>oldNames.includes(a)));
          if(existing)Object.assign(r,{...existing,newName:r.newName,newEpithet:r.newEpithet,newAlt:r.newAlt});
          const used=word=>word&&rows.some(x=>(x.content+'\n'+x.name).includes(word));
          if(used(r.newName)){r.history=R.aliases(r);r.currentName=r.newName;}
          if(used(r.newEpithet)){r.pastEpithets=[...new Set([...(r.pastEpithets||[]),r.currentEpithet].filter(Boolean))];r.currentEpithet=r.newEpithet;}
          if(used(r.newAlt))r.currentAlt=r.newAlt;
          if(existing)Object.assign(existing,r);
          else merged.push(r);
        }
        origin()[mapKey()]=merged;
      }else origin()[mapKey()]=structuredClone(roles);
      if(scope==='left')PresetCore.annotate(origin());
    })){dialog.close();toast('已应用 '+rows.length+' 条修改，可以撤销');}
  };
  let logs=[];
  const historyReady=D.readRecord('rf-logs').then(v=>{logs=v||[];}).catch(()=>{});
  async function saveLog(log){
    await historyReady;
    try{
      await D.writeRecord('rf-log-'+log.id,log);
      logs=[{id:log.id,label:log.label+' · '+log.note},...logs.filter(x=>x.id!==log.id)];
      await D.writeRecord('rf-logs',logs);
    }catch{status('浏览器未能保存日志，请导出本次记录');}
  }
  function busy(on){
    for(const el of dialog.querySelectorAll('button,input,textarea,select')) {
      if(el===by('stop'))continue;
      if(on){el.dataset.before=String(el.disabled);el.disabled=true;}
      else if(el.dataset.before!==undefined){el.disabled=el.dataset.before==='true';delete el.dataset.before;}
    }
    by('stop').hidden=!on;counts();
  }
  async function run(phase){
    if(controller)return;
    const config=currentConnection();
    let ctx;
    try{
      if(!config.model)throw Error('请在连接设置里选择模型');
      PresetSemantic.endpoint(config.url);
      ctx=phase==='identify'?R.identify(items,chosen):R.prepare(items,chosen,roles,phase,library.text);
    }catch(error){return status(error.message);}
    const log={id:PresetCore.uid(),doc:currentDoc,model:config.model,ctx,raw:'',note:'请求中',
      label:new Date().toLocaleString('zh-CN')+' · '+({titles:'改名字和标题',content:'改内容',identify:'AI 识别人设'})[phase]+' · '+ctx.queue.length+' 条'};
    const clean=s=>config.key?String(s).replaceAll(config.key,'[密钥]'):String(s);
    if(phase!=='identify'){preview=null;by('preview').replaceChildren();}
    controller=new AbortController();busy(true);status((phase==='identify'?'正在识别人设，读取 ':'正在生成 ')+ctx.queue.length+' 条，共 1 次请求…');
    try{
      await saveLog(log);
      const res=await PresetSemantic.request({...config,system:R.requestSystem(ctx),payload:ctx.payload,signal:controller.signal});
      log.raw=clean(await res.text());log.http=res.status;log.note='已收到回复';
      await saveLog(log);
      if(!res.ok)throw Error('请求失败，HTTP '+res.status+'。详情见请求日志');
      log.note=showPreview(log,log.raw);
    }catch(error){log.note=error.name==='AbortError'?'已停止':clean(error.message);status(log.note);}
    finally{await saveLog(log);controller=null;busy(false);}
  }
  by('names').onclick=()=>run('titles');by('body').onclick=()=>run('content');
  by('identify').onclick=()=>run('identify');
  by('stop').onclick=()=>controller?.abort();
  dialog.addEventListener('cancel',e=>{if(controller){e.preventDefault();controller.abort();}});
  async function openRecord(){
    const value=by('records').value;
    by('detail').hidden=!value;
    if(!value)return;
    record=await D.readRecord('rf-log-'+value);
    by('request').textContent=JSON.stringify({model:record.model,system:record.ctx.system,payload:record.ctx.payload},null,2);
    by('response').value=record.edited??record.raw;
    by('note').textContent=record.note;
  }
  by('history').onclick=async()=>{
    await historyReady;
    by('records').innerHTML=logs.map(x=>`<option value="${x.id}">${esc(x.label)}</option>`).join('')||'<option value="">暂无请求</option>';
    await openRecord();by('log').showModal();
  };
  by('records').onchange=openRecord;
  by('raw').onclick=()=>by('response').value=record.raw;
  by('export').onclick=()=>{
    const {ctx,...details}=record;
    download({...details,request:{system:ctx.system,payload:ctx.payload},edited:by('response').value},'重塑日志-'+record.id+'.json');
  };
  by('reparse').onclick=async()=>{
    try{
      const raw=by('response').value;
      record.note=showPreview(record,raw);record.edited=raw;by('log').close();await saveLog(record);
    }catch(error){by('note').textContent=error.message;}
  };
};
