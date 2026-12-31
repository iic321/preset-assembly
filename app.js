(async () => {
  'use strict';
  const C = PresetCore;
  const R = PresetRecipe;
  const F = PresetFormat;
  const N = PresetNavigation;
  const X = PresetRegex;
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const escape = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${window.PRESET_ICONS?.[name] || ''}</svg>`;
  const STORAGE = 'preset-assembly-draft-v1';
  let state = { left: null, right: null, tray: [], selected: null, checked: [] };
  let undoStack = [], redoStack = [], sortables = [];
  document.addEventListener('pointerdown',()=>document.documentElement.classList.remove('keyboard-nav'),true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Tab'||e.key.startsWith('Arrow'))document.documentElement.classList.add('keyboard-nav');
  },true);
  const phoneLayout=matchMedia('(max-width:820px)');
  const layoutKey=()=>phoneLayout.matches?'phone':'desktop';
  const densities={phone:'mini',desktop:'compact'};
  let queries = { left: '', right: '' }, density = densities[layoutKey()];
  function restoreDensity(saved){
    for(const key of Object.keys(densities)){
      const mode=saved.densities?.[key];
      if(['expanded','compact','mini'].includes(mode))densities[key]=mode;
    }
    density=densities[layoutKey()];
  }
  const views = { left: {}, right: {} };
  let preferences = { title: '预设条目拆解与合并', listMode: 'groups', expandMode: 'multiple' };
  const expandedGroups = { left: new Set(), right: new Set() };
  const regexExpanded = { left: new Set(), right: new Set(), tray: new Set() };
  const regexSearchClosed = { left: new Set(), right: new Set() };
  const groupRows = new Map();
  const trayClosed=new Set();
  let importSide = 'left', editing = null, comparing = null, toastTimer, restored = false;
  let replay = null, liveChanges = new Map();
  let saveRevision = 0, savePending = 0, saveFailed = false;
  let semanticController = null, semanticResults = null;
  let connections = { profiles: [], selected: '' }, modelController = null, stitchController = null, stitchPlan = null;
  let saveTimer = null, stateRevision = 0, dragSnapshot = null;
  let formatSession = null;
  let workspaceMode = 'prompts', regexEditing = null;
  const regexQueries = { left: '', right: '' };
  const rowCache = new Map();
  const mountedRows = new Map();
  const listOrders = new Map();
  let renderedDensity = density;
  const operationNames = { insert: '新增', edit: '修改', remove: '移出', place: '位置', settings: '开关', unlist: '移出排序' };
  const fieldNames = { name: '名称', content: '正文', role: '消息角色', enabled: '启用状态', injection_position: '注入位置', injection_depth: '注入深度', injection_order: '注入顺序' };

  function hydrateIcons(parent = document) {
    parent.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); });
  }
  function toast(message, error = false) {
    const el = $('#toast');
    el.textContent = message;
    el.className = `toast show${error ? ' error' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), error ? 7000 : 3500);
  }
  function checkState(value) {
    if (!value || !Array.isArray(value.tray)) throw Error('工程文件缺少临时箱。');
    const keys = new Set();
    for (const side of ['left', 'right']) {
      const doc = value[side];
      if (!doc) continue;
      if (!Array.isArray(doc.items) || !doc.raw || !Number.isInteger(doc.profile) || !doc.raw.prompt_order?.[doc.profile]) throw Error('工程中的预设结构不完整。');
      C.validateDocument(doc);
      for (const item of doc.items) {
        if (!item.key || keys.has(item.key) || !item.prompt || !item.meta) throw Error('工程里有重复或缺少编号的条目。');
        keys.add(item.key);
      }
    }
    for (const item of value.tray) {
      if (!item.key || keys.has(item.key) || !item.prompt?.identifier || !item.meta) throw Error('临时箱的条目格式有误。');
      C.validate({ prompts: [item.prompt] });
      keys.add(item.key);
      if (item.origin && (!Array.isArray(item.origin.references) || !Number.isInteger(item.origin.index))) throw Error('条目来源记录不完整。');
    }
    if (!value.tray.some(i => i.key === value.selected)) value.selected = null;
    PresetAIStitch.restoreGroups(value.right,value.tray);
    value.checked = (value.checked || (value.selected ? [value.selected] : [])).filter(key => value.tray.some(i => i.key === key));
    if (value.recipe) R.validate(value.recipe);
    X.check(value, keys);
  }
  function persist() {
    clearTimeout(saveTimer);
    const revision = ++saveRevision;
    saveTimer = setTimeout(() => { saveTimer = null; writeDraft(revision); }, 180);
    $('#save-status').textContent = '正在保存草稿';
  }
  async function writeDraft(revision) {
    savePending++;
    $('#save-status').textContent = '正在保存草稿';
    try {
      await PresetDraft.write({ version: 1, state, densities });
      saveFailed = false;
      if (revision === saveRevision) $('#save-status').textContent = `草稿已保存 · ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    } catch {
      saveFailed = true;
      $('#save-status').textContent = '草稿保存失败，请保存工程';
      toast('浏览器草稿保存失败。点击“保存工程”下载当前全部内容。', true);
    } finally { savePending--; }
  }
  function transact(label, operation, { snapshot = null, drop = false } = {}) {
    const started = performance.now();
    const before = snapshot?.revision === stateRevision ? snapshot.value : JSON.stringify(state);
    try {
      operation();
      checkState(state);
      {
        undoStack.push(before);
        while (undoStack.length > 1 && (undoStack.length > 50 || undoStack.reduce((sum, snapshot) => sum + snapshot.length * 2, 0) > 40 * 1024 * 1024)) undoStack.shift();
        redoStack = [];
        stateRevision++;
        persist();
        $('#activity').textContent = label;
      }
      render({ drop });
      $('#activity').dataset.actionMs = (performance.now() - started).toFixed(1);
      return true;
    } catch (error) {
      state = JSON.parse(before);
      render({drop});
      toast(error.message, true);
      return false;
    }
  }
  function history(direction) {
    const source = direction === 'undo' ? undoStack : redoStack;
    const destination = direction === 'undo' ? redoStack : undoStack;
    if (!source.length) return;
    destination.push(JSON.stringify(state));
    state = JSON.parse(source.pop());
    stateRevision++;
    persist(); render();
    $('#activity').textContent = direction === 'undo' ? '已撤销上一步' : '已重做';
  }
  function ask(title, text, yes = '继续') {
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    $('#confirm-yes').textContent = yes;
    const dialog = $('#confirm');
    dialog.showModal();
    return new Promise(resolve => {
      const done = result => {
        dialog.close();
        $('#confirm-yes').onclick = null;
        $('#confirm-no').onclick = null;
        dialog.oncancel = null;
        resolve(result);
      };
      $('#confirm-yes').onclick = () => done(true);
      $('#confirm-no').onclick = () => done(false);
      dialog.oncancel = event => { event.preventDefault(); done(false); };
    });
  }
  function selected() { return state.tray.find(i => i.key === state.selected) || state.tray.find(i => state.checked.includes(i.key)); }
  function filtered(side) {
    const view = views[side];
    return Boolean(queries[side]?.trim() || view.group || view.category || view.status);
  }
  function clearView(side) {
    views[side] = { docId: state[side]?.id, profile: state[side]?.profile };
    queries[side] = ''; $(`[data-search="${side}"]`).value = '';
  }
  function renderNavigation(side, catalog) {
    const view = views[side], panel = $(`.panel[data-side="${side}"]`);
    if (!catalog.groups.some(group => group.id === view.group)) view.group = '';
    if (!catalog.categories.some(category => category.label === view.category)) view.category = '';
    const group = catalog.groups.find(group => group.id === view.group);
    panel.querySelector('.directory-label').textContent = group ? group.label : '全部分组';
    panel.querySelector('.directory-count').textContent = `${catalog.groups.length} 组`;
    const records = [{ id: '', label: '全部条目', keys: state[side]?.items || [] }, ...catalog.groups];
    const directory = panel.querySelector('.group-grid');
    const html = records.map(group => `<button class="group-choice${(view.group || '') === group.id ? ' active' : ''}" data-group="${escape(group.id)}" aria-pressed="${(view.group || '') === group.id}" title="${escape(group.label)}${group.source ? ` · ${group.source}` : ''}"><span>${escape(group.label)}</span><b>${group.keys.length}</b></button>`).join('');
    if (directory.innerHTML !== html) directory.innerHTML = html;
    const select = panel.querySelector('[data-category]');
    const options = '<option value="">全部类型</option>' + catalog.categories.map(category => `<option value="${escape(category.label)}" data-count="${category.count}">${escape(category.label)} · ${category.count}</option>`).join('');
    if (select.innerHTML !== options) select.innerHTML = options;
    select.value = view.category || '';
    panel.querySelector('[data-status]').value = view.status || '';
    panel.querySelector('[data-clear-view]').disabled = !filtered(side);
    const grouped = preferences.listMode === 'groups';
    panel.querySelector('.directory-toggle').hidden = preferences.listMode !== 'directory';
    panel.querySelector('.group-directory').hidden = preferences.listMode !== 'directory';
    let tools = panel.querySelector('.section-tools');
    if (!tools) {
      tools = document.createElement('div'); tools.className = 'section-tools';
      tools.innerHTML = '<button type="button">展开全部</button>';
      panel.querySelector('.directory-bar').prepend(tools);
      panel.querySelector('.directory-bar').insertBefore(Object.assign(document.createElement('button'),{className:'create-group',type:'button',textContent:'＋ 新建分类'}),panel.querySelector('[data-clear-view]'));
    }
    const create=panel.querySelector('.create-group');
    create.dataset.createGroup=side;create.disabled=!state[side];
    tools.hidden = !grouped;
    panel.querySelector('.footer-tag').textContent = filtered(side) ? '清除筛选后拖拽排序' : grouped ? '展开分组后拖拽排序' : '拖拽排序';
  }
  function updateFoldButton(side, records, regex) {
    const sections = records.filter(record => record.kind === 'group');
    const button = $('#' + side + '-list').closest('.panel').querySelector(regex ? '.regex-fold-tools button' : '.section-tools button');
    const collapse = sections.some(section => section.open);
    button.disabled = !sections.length;
    button.textContent = collapse ? '收起全部' : '展开全部';
    button.setAttribute('aria-controls', side + '-list');
    button.onclick = () => {
      const searching = regex ? regexQueries[side].trim() : filtered(side);
      const set = searching
        ? regex ? regexSearchClosed[side] : (views[side].searchCollapsed ||= new Set())
        : regex ? regexExpanded[side] : expandedGroups[side];
      for (const { section } of sections) {
        if (searching ? collapse : !collapse) set.add(section.id);
        else set.delete(section.id);
      }
      render();
      $('#' + side + '-list').scrollTop = 0;
    };
  }
  function sectionRecord(side, section, open) {
    const enabled = section.items.filter(item => item.listed && !item.missing && item.meta.enabled !== false).length;
    return { kind: 'group', key: `group:${state[side].id}:${side}:${section.id}`, side, section, open, enabled, signature: [section.label, section.continuation, open, enabled, section.items.length, section.items[0]?.key] };
  }
  function updateGroup(cached, record) {
    const { section, open, enabled, side } = record;
    if(record.review){
      cached.node.className='list-section prompt-group tray-section';
      cached.node.dataset.side='tray';cached.node.dataset.anchor=section.items[0].key;
      cached.node.innerHTML=`<button class="section-toggle" data-fold-section="${escape(section.id)}" aria-expanded="${open}"><span class="section-chevron">${icon('chevron-down')}</span><span class="section-name">${escape(section.label)}</span><span class="section-count">${record.range} · ${section.items.length} 条</span></button><button class="tray-accept" aria-label="整组放入目标预设" title="整组放入目标预设" ${state.left?'':'disabled'}>${icon('arrow-left')}整组放入</button>`;
      cached.signature=record.signature;return;
    }
    if (!cached.button) {
      cached.node.className = 'list-section';
      cached.node.innerHTML = `<button type="button" class="section-toggle"><span class="section-chevron">${icon('chevron-down')}</span><span class="section-name"></span><span class="section-count"></span></button>`;
      cached.button = cached.node.querySelector('button'); cached.label = cached.node.querySelector('.section-name'); cached.count = cached.node.querySelector('.section-count');
    }
    cached.node.dataset.side = side; cached.node.dataset.anchor = section.items[0]?.key||'';
    cached.node.classList.toggle('empty-group',!section.items.length);
    cached.node.querySelector('.empty-actions')?.remove();
    cached.node.querySelector('.remove-group')?.remove();
    if(workspaceMode!=='regex'&&/^(members|toolkit):/.test(section.groupId)){
      cached.node.insertAdjacentHTML('beforeend',`<button class="remove-group icon-button mini" title="删除分类，保留条目" aria-label="删除分类，保留条目">${icon('x')}</button>`);
    }
    if(!section.items.length&&open){
      cached.node.insertAdjacentHTML('beforeend','<div class="empty-actions"><button class="empty-add" type="button">＋ 新建条目</button><button class="empty-fill" type="button">放入选中</button></div>');
    }
    cached.node.classList.toggle('regex-group', workspaceMode === 'regex');
    cached.node.classList.toggle('prompt-group', workspaceMode !== 'regex');
    if (workspaceMode === 'regex' && !cached.button.querySelector('.regex-group-handle')) cached.button.insertAdjacentHTML('afterbegin', `<span class="regex-group-handle" title="拖动整组正则">${icon('grip-vertical')}</span>`);
    cached.button.dataset.foldSection = section.id;
    cached.button.setAttribute('aria-expanded', String(open));
    cached.button.title = `${enabled} 条启用，共 ${section.items.length} 条`;
    cached.label.textContent = `${section.label}${section.continuation ? ' · 续' : ''}`;
    cached.count.textContent = section.items.length?`${enabled}/${section.items.length}`:'0 条';
    cached.signature = record.signature;
  }
  function syncList(list, records, empty, force = false) {
    if (!records.length) {
      unmountRows([...list.children].map(node => rowCache.get(node.dataset.key)).filter(cached => cached?.mounted));
      mountedRows.delete(list); listOrders.delete(list); if (list.innerHTML !== empty) list.innerHTML = empty; return 0;
    }
    let reused = 0;
    const order = records.map(record => record.key), previousOrder = listOrders.get(list);
    const reorder = force || !previousOrder || previousOrder.length !== order.length || order.some((key, index) => key !== previousOrder[index]);
    if (reorder) {
      const desired = new Set(order);
      const removed = [...list.children].filter(child => !desired.has(child.dataset.key));
      unmountRows(removed.map(node => rowCache.get(node.dataset.key)).filter(cached => cached?.mounted));
      for (const child of removed) child.remove();
    }
    let cursor = reorder ? list.firstElementChild : null;
    records.forEach((record, index) => {
      const cache = record.kind === 'group' ? groupRows : rowCache;
      let cached = cache.get(record.key);
      if (!cached) {
        const node = document.createElement(record.kind === 'group' ? 'div' : 'article');
        node.className = record.kind === 'group' ? 'list-section' : record.kind === 'regex' ? 'entry regex-entry entry-shell' : 'entry entry-shell'; node.dataset.key = record.key;
        cached = { node, mounted: false, signature: [] }; cache.set(record.key, cached);
      } else if (!record.signature.some((value, index) => value !== cached.signature[index])) reused++;
      cached.record = record;
      if (record.kind === 'group') {
        if (record.signature.some((value, index) => value !== cached.signature[index])) updateGroup(cached, record);
        if (reorder) { if (cursor !== cached.node) list.insertBefore(cached.node, cursor); else cursor = cursor.nextElementSibling; }
        return;
      }
      if (cached.side !== record.side) {
        cached.node.dataset.side = record.side; cached.node.tabIndex = record.side === 'tray' ? 0 : -1; cached.side = record.side;
      }
      const name = record.kind === 'regex' ? record.item.script.scriptName || '未命名正则' : record.side === 'tray' ? `临时条目 ${record.item.prompt.name}` : record.item.prompt.name || record.item.prompt.identifier;
      if (cached.name !== name) { cached.node.setAttribute('aria-label', name); cached.name = name; }
      if (reorder) {
        if (cursor !== cached.node) list.insertBefore(cached.node, cursor);
        else cursor = cursor.nextElementSibling;
      }
    });
    listOrders.set(list, order);
    hydrateList(list);
    return reused;
  }
  function unmountRows(rows) {
    const heights = rows.map(cached => cached.node.offsetHeight);
    rows.forEach((cached, index) => {
      cached.height = heights[index]; cached.node.style.height = `${cached.height}px`;
      cached.node.replaceChildren(); cached.node.classList.add('entry-shell'); cached.mounted = false;
    });
  }
  function hydrateList(list) {
    const atEnd = list.scrollTop > 0 && list.scrollHeight - list.scrollTop - list.clientHeight < 2;
    const visible = new Set(PresetMotion.visibleRows(list, 500).map(node => node.dataset.key));
    const previous = mountedRows.get(list) || new Set();
    const dragged = typeof Sortable !== 'undefined' ? Sortable.dragged?.dataset.key : null;
    if (dragged && previous.has(dragged)) visible.add(dragged);
    const focused = document.activeElement?.closest('.entry');
    if (focused?.parentElement === list) visible.add(focused.dataset.key);
    const leaving = [...previous].filter(key => !visible.has(key)).map(key => rowCache.get(key)).filter(cached => cached?.mounted && cached.node.parentElement === list);
    unmountRows(leaving);
    const mounted = new Set();
    for (const key of visible) {
      const cached = rowCache.get(key);
      if (!cached?.record || cached.node.parentElement !== list) continue;
      const record = cached.record;
      if (!cached.mounted || record.signature.some((value, index) => value !== cached.signature[index])) {
        const template = document.createElement('template');
        template.innerHTML = record.kind === 'regex' ? regexHTML(record) : entryHTML(record.item, record.side, record.index, record.match, record.evidence);
        const content = template.content.firstElementChild;
        const highlight = cached.node.classList.contains('new-entry');
        cached.node.className = content.className;
        if (highlight) cached.node.classList.add('new-entry');
        cached.node.replaceChildren(...content.childNodes);
        cached.node.style.removeProperty('height');
        cached.signature = record.signature; cached.mounted = true;
      }
      const number = cached.node.querySelector('.entry-index'), label = String(record.index + 1).padStart(2, '0');
      if (number && number.textContent !== label) number.textContent = label;
      mounted.add(key);
    }
    mountedRows.set(list, mounted);
    if (atEnd && !document.body.classList.contains('is-dragging')) list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
  }
  function rowRecord(item, side, index, match, evidence = C.describe(item)) {
    const p = item.prompt;
    const signature = [side, p.identifier, p.name, p.content, p.marker, p.role, p.injection_position, p.injection_depth, item.meta.enabled, item.listed, item.missing,
      evidence.category, evidence.basis, item.context?.map(group => group.label).join('、'), state.selected === item.key, state.checked.includes(item.key),
      side === 'left' ? liveChanges.get(p.identifier)?.join(',') : '', match?.reason, match?.original, item.origin?.name, Boolean(item.semantic && item.semantic.content !== String(p.content || ''))];
    return { key: item.key, item, side, index, match, evidence, signature };
  }
  function allRowKeys() {
    return new Set([...state.tray, ...(state.left?.items || []), ...(state.right?.items || []), ...(state.regexTray || [])].map(item => item.key).concat(state.left?.regexKeys || [], state.right?.regexKeys || []));
  }
  let renderedMode = null;
  const badgePaths={
    switch:'M3 8h17l-5-5M21 16H4l5 5',
    settings:'M10 3h4l.6 2.4 2 .9 2.2-1.2 2 3.5-1.9 1.7v3.4l1.9 1.7-2 3.5-2.2-1.2-2 .9L14 21h-4l-.6-2.4-2-.9-2.2 1.2-2-3.5 1.9-1.7v-3.4L3.2 8.6l2-3.5 2.2 1.2 2-.9ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    help:'M6.5 8a5.5 5 0 1 1 8.6 4.2Q12 14 12 15.5M12 20h.01'
  };
  for(const el of all('[data-mode-switch],#tray-mode,#appearance-open,#help-guide')){
    const kind=el.id==='appearance-open'?'settings':el.id==='help-guide'?'help':'switch';
    el.classList.add('mouse-control');
    el.insertAdjacentHTML('beforeend','<span aria-hidden="true" class="mouse-badge '+kind+'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="'+badgePaths[kind]+'"/></svg></span>');
  }
  const modeTip=document.createElement('div'),seenTips=new Set();
  modeTip.className='mode-tip';
  modeTip.setAttribute('role','status');
  document.body.append(modeTip);
  let tipTimer;
  function hideTip(){clearTimeout(tipTimer);modeTip.classList.remove('visible');}
  function showModeTip(button,back){
    hideTip();
    const key='preset-tip-'+(back?'back':'regex');
    if(seenTips.has(key))return;
    try{if(localStorage.getItem(key))return;}catch{}
    const visible=el=>el&&el.offsetWidth&&el.getBoundingClientRect().bottom>0&&el.getBoundingClientRect().top<innerHeight;
    if(!visible(button))button=all('[data-mode-switch],#tray-mode').find(visible);
    if(!button)return;
    const r=button.getBoundingClientRect();
    modeTip.textContent=back?'点我返回预设':'点我切换正则';
    const left=Math.max(8,Math.min(innerWidth-modeTip.offsetWidth-8,r.left+r.width/2-25));
    const above=r.bottom+52>innerHeight||button.id==='tray-mode';
    modeTip.classList.toggle('above',above);
    modeTip.style.left=left+'px';
    modeTip.style.top=(above?r.top-modeTip.offsetHeight-7:r.bottom+7)+'px';
    modeTip.style.setProperty('--pointer',r.left+r.width/2-left+'px');
    modeTip.classList.add('visible');
    seenTips.add(key);
    try{localStorage.setItem(key,'1');}catch{}
    tipTimer=setTimeout(hideTip,4000);
  }
  document.addEventListener('pointerdown',hideTip,true);
  window.addEventListener('resize',hideTip);
  function toggleWorkspace(button){
      workspaceMode = workspaceMode === 'regex' ? 'prompts' : 'regex';
      render(); all('.list-area').forEach(list => { list.scrollTop = 0; hydrateList(list); });
      hideTip();
      if(workspaceMode==='regex')showModeTip(button,true);
  }
  function renderModeChrome() {
    if (renderedMode === workspaceMode) return;
    renderedMode = workspaceMode;
    const regex = workspaceMode === 'regex';
    document.body.classList.toggle('regex-mode', regex);
    const trayButton=$('[data-mode-switch="tray"]');
    trayButton.title=regex?'返回临时条目':'查看临时正则';
    trayButton.setAttribute('aria-label',trayButton.title);
    trayButton.setAttribute('aria-pressed',String(regex));
    for (const side of ['left', 'right']) {
      const panel = $(`.panel[data-side="${side}"]`), button = panel.querySelector('[data-mode-switch]');
      const label = regex ? '返回预设条目' : '查看预设正则';
      button.title = label; button.setAttribute('aria-label', label); button.setAttribute('aria-pressed', String(regex));
      panel.querySelector('h2').firstChild.textContent = `${side === 'left' ? '目标' : '取材'}${regex ? '正则' : '预设'} `;
      panel.querySelector('[data-import]').innerHTML = `${icon('upload')}${regex ? '导入正则' : '导入 JSON'}`;
      panel.querySelector('[data-add]').title = regex ? '新建正则' : '新建条目';
      panel.querySelector('[data-add]').setAttribute('aria-label', regex ? `在${side === 'left' ? '左' : '右'}侧新建正则` : `在${side === 'left' ? '左' : '右'}侧新建条目`);
      const input = panel.querySelector('[data-search]');
      input.value = regex ? regexQueries[side] : queries[side]; input.placeholder = regex ? '查找名称或表达式' : '查找名称或正文';
      panel.querySelector('[data-profile]').hidden = regex; panel.querySelector('.entry-browser').hidden = regex;
      panel.querySelector('.regex-fold-tools').hidden = !regex;
      if (panel.querySelector('[data-new]')) panel.querySelector('[data-new]').hidden = regex;
    }
    for (const selector of ['.format-entrypoint', '#semantic-open', '#rf-open', '#open-recipe', '#demo']) $(selector).hidden = regex;
    $('.tray-explanation p').innerHTML = regex ? '从右侧取出正则，再拖入左侧<small>勾选后也可点击下方 ← 放入选中</small>' : '点击条目可高亮定位左侧同名项<small>勾选需要合并的条目后点击下方 ← 放入选中</small>';
  }
  function regexCurrent() { return state.regexTray.find(item => item.key === state.regexSelected) || state.regexTray.find(item => state.regexChecked.includes(item.key)); }
  function selectRegex(key) {
    state.regexSelected = key;
    const current = regexCurrent();
    if (current) for (const section of X.groups(X.items(state.left))) {
      if (section.items.some(item => current.script.id && current.script.id === item.script.id || current.script.scriptName && current.script.scriptName === item.script.scriptName)) {
        if (preferences.expandMode === 'single') regexExpanded.left.clear();
        regexExpanded.left.add(section.id); regexSearchClosed.left.delete(section.id);
        break;
      }
    }
    render(); persist();
    const node = $('#left-list .matched');
    if (node) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  async function regexAction(action, side, key, button) {
    const item = regexFind(side, key); if (!item) return;
    if (action === 'select') selectRegex(key);
    if (action === 'edit') openRegexEditor(side, key);
    if (action === 'export') download(item.script, `${item.script.scriptName || '正则'}.json`);
    if (action === 'check') {
      state.regexChecked = state.regexChecked.filter(id => id !== key);
      if (button.checked) { state.regexChecked.push(key); state.regexSelected = key; }
      render(); persist();
    }
    if (action === 'stage') transact('已将正则移入临时箱', () => { X.stage(state, side, key); state.regexSelected = key; state.regexChecked.push(key); });
    if (action === 'toggle') transact('已调整正则启用状态', () => { item.script.disabled = item.script.disabled !== true; });
    if (action === 'up' || action === 'down') {
      const rows = X.items(state[side]), index = rows.findIndex(row => row.key === key), to = index + (action === 'up' ? -1 : 1);
      if (to >= 0 && to < rows.length) transact('已调整正则顺序', () => X.move(state[side], key, to));
    }
    if (action === 'discard' && await ask('移除临时正则', `移除「${item.script.scriptName || '未命名正则'}」，可以撤销恢复。`, '移除')) transact('已移除临时正则', () => { state.regexTray = state.regexTray.filter(row => row.key !== key); });
  }
  function regexFind(side, key) { return (side === 'tray' ? state.regexTray : X.items(state[side])).find(item => item.key === key); }
  function regexRecord(item, side, index, match = '') {
    const s = item.script;
    return { kind: 'regex', key: item.key, item, side, index, match, signature: ['regex', side, index, s.scriptName, s.findRegex, s.replaceString, s.disabled, JSON.stringify(s.placement), s.markdownOnly, s.promptOnly, state.regexSelected === item.key, state.regexChecked.includes(item.key), match] };
  }
  function regexHTML({ item, side, index, match }) {
    const s = item.script, name = s.scriptName || '未命名正则', attrs = `data-side="${side}" data-key="${escape(item.key)}"`;
    const action = (name, glyph, title) => `<button class="icon-button" data-action="rx-${name}" ${attrs} aria-label="${title}" title="${title}">${icon(glyph)}</button>`;
    return `<article class="entry regex-entry${s.disabled ? ' disabled' : ''}${match ? ' matched' : ''}${state.regexSelected === item.key ? ' selected' : ''}"><div class="entry-top"><span class="drag-handle" title="拖动正则">${icon('grip-vertical')}</span>${side === 'tray' ? `<input class="tray-checkbox" type="checkbox" data-action="rx-check" ${attrs} aria-label="放入 ${escape(name)}" ${state.regexChecked.includes(item.key) ? 'checked' : ''}>` : `<span class="entry-index">${String(index + 1).padStart(2, '0')}</span>`}<button class="entry-name" data-action="rx-${side === 'tray' ? 'select' : 'edit'}" ${attrs} title="${escape(name)}">${escape(name)}</button>${side === 'tray' ? '' : `<button class="entry-check" role="switch" aria-checked="${s.disabled !== true}" aria-label="启用 ${escape(name)}" data-action="rx-toggle" ${attrs}></button>`}</div><p class="entry-preview" title="查找表达式">${escape(s.findRegex || '未填写查找表达式')}</p><p class="entry-preview regex-replacement" title="替换内容">替换：${escape((s.replaceString || '空文本').slice(0,200))}</p>${match ? `<div class="entry-match">${escape(match)}</div>` : ''}<div class="entry-bottom"><div class="entry-tags"><span class="type-tag">正则</span>${s.markdownOnly ? '<span class="meta-tag">Markdown</span>' : ''}${s.promptOnly ? '<span class="meta-tag">提示词</span>' : ''}</div><div class="entry-actions">${side === 'tray' ? action('edit', 'sliders-horizontal', '编辑临时正则') + action('discard', 'x', '移除临时正则') : action('export', 'download', '导出这条正则') + action('up', 'arrow-up', '上移正则') + action('down', 'arrow-down', '下移正则') + action('stage', side === 'right' ? 'arrow-left' : 'arrow-right', '移入临时箱')}</div></div>${side === 'tray' ? `<div class="entry-origin">来自 ${escape(item.origin?.name || '新建正则')}</div>` : ''}</article>`;
  }
  function regexEmpty(side, imported) {
    if(!imported&&side!=='tray')return importEmpty(side,true);
    return `<div class="empty${side==='tray'?'':' no-regex'}"><span class="empty-illustration" aria-hidden="true"></span><h3>${side === 'tray' ? '临时箱里还没有正则' : '这个预设没有正则'}</h3><p>${side === 'tray' ? '在取材正则里点 ←，或把正则拖到这里' : '支持单条正则 JSON、正则列表和预设中的正则'}</p></div>`;
  }
  function renderRegex({ drop, motion, started }) {
    const current = regexCurrent();
    const activeHeaders = new Set();
    for (const side of ['left', 'right']) {
      const doc = state[side], list = $(`#${side}-list`), q = regexQueries[side].trim().toLowerCase(), rows = X.items(doc);
      $(`#${side}-name`).textContent = doc?.name || '尚未导入'; $(`#${side}-count`).textContent = rows.length;
      const visible = rows.filter(item => !q || `${item.script.scriptName}\n${item.script.findRegex}\n${item.script.replaceString}`.toLowerCase().includes(q));
      list.classList.add('grouped'); list.classList.toggle('searching', Boolean(q));
      const recordFor = item => {
        const same = side === 'left' && current && (current.script.id && current.script.id === item.script.id || current.script.scriptName && current.script.scriptName === item.script.scriptName);
        return regexRecord(item, side, rows.indexOf(item), same ? '左侧已有同编号或同名正则' : '');
      };
      const records = []; let foundCount = 0;
      const appendSection = section => {
        const labelMatch = Boolean(q) && section.label.toLowerCase().includes(q);
        const shown = q ? section.items.filter(item => visible.includes(item) || labelMatch) : section.items;
        if (!shown.length) return;
        foundCount += shown.length;
        const open = q ? !regexSearchClosed[side].has(section.id) : regexExpanded[side].has(section.id);
        const enabled = section.items.filter(item => item.script.disabled !== true).length;
        const header = { kind: 'group', key: `group:${doc.id}:${side}:${section.id}`, side, section, open, enabled, signature: [section.label, section.continuation, open, enabled, section.items.length, section.items[0].key] };
        activeHeaders.add(header.key); records.push(header);
        if (open) records.push(...shown.map(recordFor));
      };
      for (const section of X.groups(rows)) appendSection(section);
      updateFoldButton(side, records, true);
      syncList(list, records, q ? emptyHTML(side, 'search') : regexEmpty(side, Boolean(doc)), drop);
      $(`#${side}-summary`).textContent = `${rows.filter(item => item.script.disabled !== true).length} 条启用 · ${rows.length} 条正则${q ? ` · 找到 ${foundCount} 条` : ''}`;
      $(`.panel[data-side="${side}"] .footer-tag`).textContent = q ? '清空搜索后拖拽排序' : '拖拽调整正则顺序';
    }
    const tray = state.regexTray;
    $('#tray-list').classList.add('grouped'); $('#tray-count').textContent = tray.length;
    const trayRecords = [];
    for (const section of X.groups(tray)) {
      const open = regexExpanded.tray.has(section.id), enabled = section.items.filter(item => item.script.disabled !== true).length;
      const header = { kind: 'group', key: `group:tray:${section.id}`, side: 'tray', section, open, enabled, signature: [section.label, false, open, enabled, section.items.length, section.items[0].key] };
      activeHeaders.add(header.key); trayRecords.push(header);
      if (open) trayRecords.push(...section.items.map(item => regexRecord(item, 'tray', tray.indexOf(item))));
    }
    syncList($('#tray-list'), trayRecords, regexEmpty('tray', true), drop);
    fitPhoneTray();
    $('#undo').disabled = !undoStack.length; $('#redo').disabled = !redoStack.length;
    $('#export-left').disabled = !state.left; $('#export-right').disabled = !state.right;
    $('#ai-stitch-open').disabled=!state.left||!tray.length;
    $('#insert-selected').disabled = !state.left || !state.regexChecked.length;
    $('#return-selected').disabled = !current?.origin || state[current.origin.side]?.id !== current.origin.docId;
    all('[data-add]').forEach(button => { button.disabled = !state[button.dataset.add]; });
    $('#match-summary').textContent = '搬入时自动合并规则和设置完全相同的正则，保留已有项。规则不同的同编号正则会生成新编号。';
    alignRegexEmpty();
    if (!sortables.length) installDrag();
    sortables.forEach(sortable => sortable.option('disabled', sortable.el.dataset.list !== 'tray' && Boolean(regexQueries[sortable.el.dataset.list]?.trim())));
    for (const key of groupRows.keys()) if (!activeHeaders.has(key)) groupRows.delete(key);
    const keys = allRowKeys(); for (const key of rowCache.keys()) if (!keys.has(key)) rowCache.delete(key);
    if (motion) PresetMotion.play(motion);
    $('#activity').dataset.renderMs = (performance.now() - started).toFixed(1);
  }
  function fillRegexEditor() {
    const s = regexEditing.script, form = $('#regex-form');
    form.elements.scriptName.value = s.scriptName || ''; form.elements.findRegex.value = s.findRegex;
    form.elements.replaceString.value = s.replaceString || ''; form.elements.enabled.checked = s.disabled !== true;
    $('#regex-raw').value = JSON.stringify(s, null, 2);
  }
  function openRegexEditor(side, key = null) {
    const item = key ? regexFind(side, key) : null;
    regexEditing = { side, key, script: item ? C.clone(item.script) : { id: C.uid(), scriptName: '新正则', findRegex: '', replaceString: '', trimStrings: [], placement: [2], disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null } };
    fillRegexEditor(); $('#regex-editor').showModal();
  }
  async function importRegex(side, file) {
    if (!file) return;
    try {
      const scripts = X.parse(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
      let adjusted = 0, merged = 0;
      if (transact(`已导入 ${scripts.length} 条正则`, () => {
        if (!state[side]) state[side] = C.importPreset(blankPreset(), file.name.replace(/\.json$/i, ''));
        for (const script of scripts) { const result = X.add(state[side], script); if (result.changedId) adjusted++; if (result.merged) merged++; }
      })) toast(`已新增 ${scripts.length - merged} 条正则${merged ? ` · 已合并 ${merged} 条重复正则` : ''}${adjusted ? ` · ${adjusted} 条已生成新编号` : ''}`);
    } catch (error) { toast(error.message, true); }
  }
  function insertRegexChecked() {
    if (!state.left) return;
    const keys = state.regexTray.filter(item => state.regexChecked.includes(item.key)).map(item => item.key);
    let adjusted = 0, merged = 0;
    if (keys.length && transact(`已放入 ${keys.length} 条正则`, () => { for (const key of keys) { const result = X.insert(state, key, 'left'); if (result.changedId) adjusted++; if (result.merged) merged++; } state.regexSelected = null; })) toast(`已新增 ${keys.length - merged} 条正则${merged ? ` · 已合并 ${merged} 条重复正则` : ''}${adjusted ? ` · ${adjusted} 条已生成新编号` : ''}`);
  }
  function returnRegex() {
    const item = regexCurrent(); if (!item?.origin) return;
    transact('已放回原正则位置', () => { X.insert(state, item.key, item.origin.side, null, true); state.regexSelected = null; });
  }
  function dragRegex(from, to, key, nextKey, snapshot, afterKey = null) {
    const target = to === 'tray' ? state.regexTray : X.items(state[to]);
    const remaining = from === to ? target.filter(item => item.key !== key) : target;
    const index = afterKey ? remaining.findIndex(item => item.key === afterKey) + 1 : N.dropIndex(target, key, nextKey, from === to);
    let adjusted = false, merged = 0;
    transact('已调整正则位置', () => {
      if (from === to) {
        if (to === 'tray') { const at = state.regexTray.findIndex(item => item.key === key), [item] = state.regexTray.splice(at, 1); state.regexTray.splice(index, 0, item); }
        else X.move(state[to], key, index);
      } else if (to === 'tray') { const item = X.stage(state, from, key); state.regexTray.pop(); state.regexTray.splice(index, 0, item); state.regexSelected = key; state.regexChecked.push(key); }
      else { const result = from === 'tray' ? X.insert(state, key, to, index) : X.transferGroup(state, from, to, [key], index); adjusted = result.changedId || result.changedIds > 0; merged = Number(result.merged); state.regexSelected = null; }
    }, { snapshot, drop: true });
    all('.list-area').forEach(list => list.style.scrollBehavior = '');
    if (merged) toast('已合并重复正则，保留目标已有项'); else if (adjusted) toast('已放入正则，同编号已改为新编号');
  }
  function dragRegexGroup(from, to, keys, nextKey, afterKey, snapshot) {
    const target = to === 'tray' ? state.regexTray : X.items(state[to]);
    const remaining = from === to ? target.filter(item => !keys.includes(item.key)) : target;
    const index = afterKey ? remaining.findIndex(item => item.key === afterKey) + 1 : N.dropIndex(remaining, null, nextKey, false);
    let result;
    if (transact('已移动整组正则', () => { result = X.transferGroup(state, from, to, keys, index); }, { snapshot, drop: true })) toast(`已移动 ${result.count - result.merged} 条正则${result.merged ? ` · 已合并 ${result.merged} 条重复正则` : ''}${result.changedIds ? `，${result.changedIds} 条已生成新编号` : ''}`);
    all('.list-area').forEach(list => list.style.scrollBehavior = '');
  }
  let currentHints=[];
  function render({ drop = false } = {}) {
    const started = performance.now();
    const motion = drop ? null : PresetMotion.capture();
    document.body.classList.toggle('compact', density==='compact');
    document.body.classList.toggle('mini-view', density==='mini');
    if (renderedDensity !== density) {
      for (const cached of rowCache.values()) if (!cached.mounted) cached.node.style.removeProperty('height');
      renderedDensity = density;
    }
    if ($('#density').value!==density) $('#density').value=density;
    renderModeChrome();
    const regexView=workspaceMode==='regex';
    $('#phone-count').textContent=(regexView?state.regexTray:state.tray)?.length||0;
    $('#tray-hint').textContent=Number($('#phone-count').textContent)?'上拉展开，下拉收起':regexView?'在取材正则里点 ← 收进来':'在取材预设里点 ← 收进来';
    $('#phone-mode span:last-child').textContent=regexView?'条目':'正则';
    $('#tray-mode').setAttribute('aria-label',regexView?'返回临时条目':'查看临时正则');
    $('#tray-mode').setAttribute('aria-pressed',String(regexView));
    $('#phone-save').disabled=!state.left;
    $('#phone-undo').disabled=!undoStack.length;
    $('#phone-rf').disabled=!state.left&&!state.tray.length;
    if (workspaceMode === 'regex') { renderRegex({ drop, motion, started }); return; }
    const current = selected();
    currentHints=C.insertionHints(state.left,current);
    const hint=currentHints[0];
    const matchMap=new Map(currentHints.map(m=>[m.key,m]));
    let reused = 0;
    liveChanges = R.summary(state.left);
    const activeHeaders = new Set();
    for (const side of ['left', 'right']) {
      const doc = state[side];
      if (views[side].docId !== doc?.id || views[side].profile !== doc?.profile) { clearView(side); expandedGroups[side].clear(); }
      $(`#${side}-name`).textContent = doc?.name || '尚未导入';
      $(`#${side}-name`).title = doc?.name || '';
      $(`#${side}-count`).textContent = doc?.items.length || 0;
      const select = $(`[data-profile="${side}"]`);
      const options = doc ? doc.raw.prompt_order.map((p, index) => `<option value="${index}">${profileName(p.character_id)}</option>`).join('') : '<option>排序方案</option>';
      if (select.innerHTML !== options) select.innerHTML = options;
      if (doc) select.value = String(doc.profile);
      select.disabled = !doc;
      const q = queries[side].trim().toLowerCase();
      const catalog = N.catalog(doc);
      renderNavigation(side, catalog);
      const items = N.filter(doc, catalog, { ...views[side], query: q });
      const list = $(`#${side}-list`);
      list.classList.toggle('searching', filtered(side));
      list.classList.toggle('grouped', preferences.listMode === 'groups');
      const positions = new Map(doc?.items.map((item, index) => [item.key, index]) || []);
      let records;
      if (preferences.listMode === 'groups') {
        records = [];
        const sections=N.sections(items,catalog);
        for (const section of sections) {
          const open = filtered(side) ? !views[side].searchCollapsed?.has(section.id) : expandedGroups[side].has(section.id);
          const header = sectionRecord(side, section, open); activeHeaders.add(header.key); records.push(header);
          if (open) records.push(...section.items.map(item => rowRecord(item, side, positions.get(item.key), matchMap.get(item.key), catalog.descriptions.get(item.key))));
        }
      } else records = items.map(item => rowRecord(item, side, positions.get(item.key), matchMap.get(item.key), catalog.descriptions.get(item.key)));
      for(const group of catalog.groups){
        if(group.keys.length||filtered(side)&&views[side].group!==group.id)continue;
        const section={id:group.id+':0',groupId:group.id,label:group.label,items:[]};
        const open=filtered(side)?!views[side].searchCollapsed?.has(section.id):expandedGroups[side].has(section.id);
        const header=sectionRecord(side,section,open);
        activeHeaders.add(header.key);
        const at=group.beforeKey?records.findIndex(r=>r.key===group.beforeKey||r.section?.items.some(t=>t.key===group.beforeKey)):-1;
        records.splice(at<0?records.length:at,0,header);
      }
      if (preferences.listMode === 'groups') updateFoldButton(side, records, false);
      reused += syncList(list, records, emptyHTML(side, doc ? filtered(side) ? 'search' : 'empty' : 'import'), drop);
      if (doc) {
        const listed = doc.items.filter(i => i.listed);
        const enabled = listed.filter(i => i.meta.enabled !== false).length;
        const missing = doc.items.filter(i => i.missing).length;
        const unlisted = doc.items.length - listed.length;
        $(`#${side}-summary`).textContent = `${filtered(side) ? `显示 ${items.length} / ${doc.items.length} 条 · ` : ''}${enabled} 条启用${unlisted ? ` · ${unlisted} 条未编排` : ''}${missing ? ` · ${missing} 条缺少定义` : ''}`;
      } else $(`#${side}-summary`).textContent = side === 'left' ? '导入后按原顺序显示' : '点击条目左箭头取材';
    }
    $('#tray-count').textContent = state.tray.length;
    const trayRecords=[],blocks=new Map();
    for(const [index,item] of state.tray.entries()){
      const label=PresetAIStitch.trayLabel(state.left,item);
      if(!label){trayRecords.push(rowRecord(item,'tray',index));continue;}
      if(!blocks.has(label)){
        const key='tray-group:'+label,section={id:key,label,items:[]};
        const header={kind:'group',review:true,side:'tray',key,section,open:!trayClosed.has(key)};
        blocks.set(label,header);activeHeaders.add(key);trayRecords.push(header);
      }
      const header=blocks.get(label);header.section.items.push(item);
      if(header.open)trayRecords.push(rowRecord(item,'tray',index));
    }
    for(const h of blocks.values()){
      const scores=h.section.items.filter(t=>PresetAIStitch.reviewLabel(state.left,t)).map(t=>Math.floor(t.semantic.confidence*100));
      h.range=scores.length?'待确认 '+Math.min(...scores)+(Math.min(...scores)===Math.max(...scores)?'':'–'+Math.max(...scores))+'%':'取材分组';
      h.signature=[h.range,h.open,h.section.items.length,h.section.items[0].key,!!state.left];
    }
    reused += syncList($('#tray-list'),trayRecords,emptyHTML('tray'),drop);
    fitPhoneTray();
    $('#undo').disabled = !undoStack.length;
    $('#redo').disabled = !redoStack.length;
    $('#export-left').disabled = !state.left;
    $('#export-right').disabled = !state.right;
    $('#insert-selected').disabled = !state.checked.length || !state.left;
    $('#return-selected').disabled = !current || !state[current.origin?.side] || state[current.origin.side].id !== current.origin.docId;
    $('#ai-stitch-open').disabled = !state.left || !state.tray.length;
    $('#rf-open').disabled = !state.left && !state.tray.length;
    $('#auto-format').checked = state.autoFormat !== false;
    $('#format-open').disabled = !state.left;
    all('[data-add]').forEach(b => { b.disabled = !state[b.dataset.add]; });
    $('#match-summary').textContent = current ? hint ? currentHints.length+' 个推荐位置 · '+hint.reason : '还没有确定插入位置，可选择正文语义分析。' : '标签优先，结合预设分组和正文语义判断位置。';
    if (typeof Sortable !== 'undefined') { if (!sortables.length) installDrag(); else sortables.forEach(sortable => sortable.option('disabled', sortable.el.dataset.list !== 'tray' && filtered(sortable.el.dataset.list))); }
    else $('#activity').textContent = '拖拽库未加载，请保留 vendor 文件夹；上下移动按钮可调整顺序';
    $('#recipe-count').textContent = liveChanges.size;
    $('#open-recipe').classList.toggle('has-record', Boolean(state.recipe));
    const keys = allRowKeys();
    for (const key of rowCache.keys()) if (!keys.has(key)) rowCache.delete(key);
    for (const key of groupRows.keys()) if (!activeHeaders.has(key)) groupRows.delete(key);
    if (motion) PresetMotion.play(motion);
    $('#activity').dataset.renderMs = (performance.now() - started).toFixed(1);
    $('#activity').dataset.reusedRows = String(reused);
  }
  function profileName(id) {
    return escape(String(id) === '100001' ? '常规' : String(id) === '100000' ? '简单' : `角色 ${id}`);
  }
  function importEmpty(side,regex){
    const name=regex?'正则':'预设';
    const hint=regex?'选一个正则文件或带正则的预设吧。':side==='left'?'选一份想修改的酒馆预设吧。':'选一份预设，从里面挑出想用的条目。';
    const create=!regex&&side==='left'?`<button class="button small phone-create" data-new="left">${icon('plus')}新建预设</button>`:'';
    return `<div class="empty import-empty"><span class="empty-illustration" aria-hidden="true"></span><h3>还没有导入${name}哦</h3><p>${hint}</p><div class="import-actions"><button class="button small" data-import="${side}">${icon('upload')}导入${name}</button>${create}</div></div>`;
  }
  function emptyHTML(side, mode) {
    if (side === 'tray') return `<div class="empty"><span class="empty-illustration" aria-hidden="true"></span><h3>临时箱里还没有条目</h3><p>在右侧列表点击条目旁的 ← 按钮提取至此</p></div>`;
    if (mode === 'search') return `<div class="empty empty-search"><span class="empty-illustration">${icon('search')}</span><h3>没有找到相关条目</h3><p>调整分组、类型或状态，也可清除筛选。</p></div>`;
    if (mode === 'empty') return `<div class="empty"><span class="empty-illustration">${icon('plus')}</span><h3>这个预设还没有条目</h3><p>${side === 'left' ? '把临时箱条目拖到这里，或新建条目。' : '可以重新导入，或把临时条目放回。'}</p><button class="button small" data-add="${side}">${icon('plus')}新建条目</button></div>`;
    return importEmpty(side,false);
  }
  function entryHTML(item, side, index, match, evidence = C.describe(item)) {
    const p = item.prompt;
    const type = evidence.category;
    const disabled = item.meta.enabled === false;
    const typeClass = { '思维链': 'cot', '格式': 'format', '剧情': 'story' }[type] || '';
    const attrs = `data-key="${escape(item.key)}" data-side="${side}"`;
    const action = (name, glyph, title, cls = '') => `<button class="icon-button ${cls}" data-action="${name}" ${attrs} title="${title}" aria-label="${title}">${icon(glyph)}</button>`;
    const injection = Number(p.injection_position) === 1 ? `深度 ${p.injection_depth ?? 4}` : p.marker ? '占位' : p.role || 'system';
    const prefix = item.missing ? '缺少定义 · ' : '';
    const changes = side === 'left' ? liveChanges.get(p.identifier) || [] : [];
    const changeText = changes.includes('insert') ? '新增' : changes.includes('edit') ? '已修改' : changes.includes('place') ? '已移动' : changes.includes('settings') ? '开关已改' : '';
    return `<article class="entry${disabled ? ' disabled' : ''}${match ? ' matched' : ''}${state.selected === item.key ? ' selected' : ''}" ${attrs} tabindex="${side === 'tray' ? '0' : '-1'}" ${side === 'tray' ? `aria-label="临时条目 ${escape(p.name)}"` : ''}>
      <div class="entry-top"><span class="drag-handle" title="拖动调整位置">${icon('grip-vertical')}</span>${side === 'tray' ? `<input class="tray-checkbox" type="checkbox" data-action="check" ${attrs} aria-label="合并 ${escape(p.name)}" ${state.checked.includes(item.key) ? 'checked' : ''}>` : `<span class="entry-index">${String(index + 1).padStart(2, '0')}</span>`}<button class="entry-name" data-action="${side === 'tray' ? 'select' : 'edit'}" ${attrs} title="${escape(p.name || p.identifier)}">${escape(p.name || p.identifier)}</button>${side !== 'tray' ? `<button class="entry-check" role="switch" aria-checked="${!disabled && item.listed}" aria-label="启用 ${escape(p.name)}" title="${disabled || !item.listed ? '启用' : '停用'}" data-action="toggle" ${attrs}></button>` : ''}</div>
      ${match ? `<div class="entry-match">${icon('git-compare-arrows')}${escape(match.reason)} · 可在此插入</div>` : ''}
      ${changeText ? `<span class="change-badge">${escape(changeText)}</span>` : ''}
      <p class="entry-preview">${escape(prefix + (p.content?.trim().slice(0, 240) || (p.marker ? '由酒馆填入对应内容' : '暂无正文')))}</p>
      <div class="entry-bottom"><div class="entry-tags"><span class="type-tag ${typeClass}" title="${escape(evidence.basis)}">${escape(type)}</span>${item.context?.length ? `<span class="group-tag" title="${escape(item.context.map(g => g.label).join('、'))}">${escape(item.context[0].label)}</span>` : ''}<span class="meta-tag">${escape(injection)}${!item.listed && side !== 'tray' ? ' · 未编排' : ''}</span></div><div class="entry-actions">${side === 'tray' ? action('compare', 'git-compare-arrows', '对照左侧条目') + action('edit', 'sliders-horizontal', '编辑临时条目') + action('discard', 'x', '移除临时条目') : action('add-after', 'plus', '在下方新建条目') + action('up', 'arrow-up', '上移条目') + action('down', 'arrow-down', '下移条目') + (item.missing ? '' : action('stage', side === 'right' ? 'arrow-left' : 'arrow-right', '移入临时箱', 'stage-button'))}</div></div>
      ${side === 'tray' ? `<div class="entry-evidence">${escape(evidence.basis)}${item.semantic && item.semantic.content !== String(p.content || '') ? ' · 正文已改，重新分析语义' : ''}</div>` : ''}
      ${match ? `<button class="match-insert" data-action="insert-here" title="${escape(match.reason)}" ${attrs}>${icon('arrow-left')}${match.original ? '插回原位置' : '插到这条后面'}</button>` : ''}
      ${side === 'tray' ? `<div class="entry-origin" title="${escape(item.origin?.name || '')}">来自 ${escape(item.origin?.name || '新建条目')} · 点击选中，双击编辑</div>` : ''}</article>`;
  }
  const dragHandle=()=>phoneLayout.matches?'.entry,.regex-group-handle,.prompt-group .section-toggle':'.drag-handle,.regex-group-handle,.prompt-group .section-toggle';
  const entryControls='button:not(.entry-name),input,textarea,select,a,.entry-actions';
  let lastTap=null;
  function clearTap(){lastTap=null;}
  document.addEventListener('click',event=>{
    if(!phoneLayout.matches||!event.detail)return;
    const card=event.target.closest('.list-area .entry');
    if(!card||event.target.closest(entryControls)){clearTap();return;}
    const side=card.closest('[data-list]').dataset.list,key=card.dataset.key;
    const previous=lastTap;
    lastTap={side,key,time:event.timeStamp,x:event.clientX,y:event.clientY};
    if(previous&&previous.key===key&&previous.side===side&&event.timeStamp-previous.time<360&&Math.hypot(previous.x-event.clientX,previous.y-event.clientY)<32){
      clearTap();
      event.stopPropagation();
      (workspaceMode==='regex'?openRegexEditor:openEditor)(side,key);
    }else if(side!=='tray')event.stopPropagation();
  },true);
  document.addEventListener('scroll',e=>{if(e.target.matches?.('.list-area'))clearTap();},true);
  for(const type of ['selectstart','contextmenu'])document.addEventListener(type,e=>{
    if(phoneLayout.matches&&e.target.closest?.('.list-area :is(.entry,.list-section)')&&!e.target.closest('input,textarea'))e.preventDefault();
  });
  function installDrag() {
    let emptyDrop=null;
    const trackEmpty=event=>{
      if(!document.body.classList.contains('is-dragging')||workspaceMode==='regex')return;
      const point=event.touches?.[0]||event;
      const over=document.elementFromPoint(point.clientX,point.clientY)?.closest('.empty-group');
      const dragged=Sortable.dragged;
      const node=over&&(dragged?.dataset.side==='tray'||dragged?.classList.contains('entry')&&dragged.dataset.side===over.dataset.side)?over:null;
      if(node===emptyDrop)return;
      emptyDrop?.classList.remove('drop-here');emptyDrop=node;
      emptyDrop?.classList.add('drop-here');
    };
    for(const type of ['pointermove','touchmove'])document.addEventListener(type,trackEmpty,{passive:true,capture:true});
    for (const side of ['left', 'tray', 'right']) {
      const list = $(`#${side}-list`);
      const sortable = new Sortable(list, {
        group: { name: 'presets', pull: true, put: (to, from) => {
          const origin = from.el.dataset.list;
          if (workspaceMode === 'regex') return side === 'tray' || Boolean(state[side]);
          if(Sortable.dragged?.classList.contains('empty-group'))return origin===side;
          return origin === side || (side === 'tray' && origin !== 'tray') || (origin === 'tray' && Boolean(state[side]));
        } },
        draggable: '.entry,.regex-group,.prompt-group', handle: dragHandle(), animation: 290,
        filter:e=>phoneLayout.matches&&!!e.target.closest('.entry')&&!!e.target.closest(entryControls),
        preventOnFilter:false,
        onChoose:clearTap,
        easing: 'cubic-bezier(.23,1,.32,1)', forceFallback: true, fallbackOnBody: true,
        fallbackTolerance: 5, delay: 320, delayOnTouchOnly: true, touchStartThreshold: 7,
        scroll: true, scrollSensitivity: 40, scrollSpeed: 12, bubbleScroll: false,
        ghostClass: 'sortable-ghost', chosenClass: 'sortable-chosen', dragClass: 'sortable-fallback',
        disabled: side !== 'tray' && filtered(side),
        onMove: event => {
          const destination = event.to.dataset.list;
          if (workspaceMode === 'regex') return destination === 'tray' || !regexQueries[destination].trim();
          if (destination !== 'tray' && filtered(destination)) return false;
          if(emptyDrop)return false;
          if(event.dragged.classList.contains('prompt-group')&&event.related?.classList.contains('entry')&&destination!=='tray'&&preferences.listMode==='groups')return false;
          return !event.dragged.querySelector('.entry-preview')?.textContent.startsWith('缺少定义');
        },
        onStart: () => { dragSnapshot = { revision: stateRevision, value: JSON.stringify(state) }; document.body.classList.add('is-dragging'); all('.list-area').forEach(el => el.style.scrollBehavior = 'auto'); },
        onEnd: event => {
          document.body.classList.remove('is-dragging');
          const from = event.from.dataset.list, to = event.to.dataset.list;
          const key = event.item.dataset.key;
          if(emptyDrop){
            const section=groupRows.get(emptyDrop.dataset.key).record.section;
            const side=emptyDrop.dataset.side;
            emptyDrop.classList.remove('drop-here');emptyDrop=null;
            const keys=event.item.classList.contains('prompt-group')?groupRows.get(key).record.section.items.map(t=>t.key):[key];
            const snapshot=dragSnapshot;dragSnapshot=null;
            all('.list-area').forEach(el=>el.style.scrollBehavior='');
            setTimeout(()=>{
              if(from==='tray')moveSection('tray',side,keys,section.label,null,snapshot,section.groupId);
              else transact('已移入「'+section.label+'」',()=>{
                const doc=state[side],group=C.regions(doc).find(g=>g.id===section.groupId);
                const item=findItem(side,key);
                if(!item||!group||item.missing)throw Error('请重新选择要移动的条目');
                const index=group.index-Number(doc.items.indexOf(item)<group.index);
                C.move(doc,key,index);
                C.attachGroup(doc,item,group);
              },{snapshot,drop:true});
            },0);return;
          }
          if(event.item.classList.contains('prompt-group')){
            const section=groupRows.get(key).record.section;
            const keys=section.items.map(t=>t.key);
            let next=event.item.nextElementSibling;
            while(next&&(!next.matches('.list-section,.entry')||keys.includes(next.dataset.key)))next=next.nextElementSibling;
            const nextEmpty=next?.classList.contains('empty-group')?groupRows.get(next.dataset.key).record.section.groupId:null;
            while(next?.classList.contains('empty-group'))next=next.nextElementSibling;
            const before=next?.dataset.anchor||next?.dataset.key;
            const snapshot=dragSnapshot;dragSnapshot=null;
            all('.list-area').forEach(el=>el.style.scrollBehavior='');
            if(from===to&&event.oldIndex===event.newIndex){render({drop:true});return;}
            if(!keys.length){
              if(from!==to){render({drop:true});return;}
              transact('已移动分类',()=>PresetStructure.moveEmpty(state[from],section.groupId,before,nextEmpty),{snapshot,drop:true});
              return;
            }
            setTimeout(()=>moveSection(from,to,keys,section.label,before,snapshot),0);return;
          }
          if (workspaceMode === 'regex') {
            const next = event.item.nextElementSibling;
            const nextKey = next?.classList.contains('list-section') ? next.dataset.anchor : next?.dataset.key;
            const previous = event.item.previousElementSibling;
            const afterKey = !next?.classList.contains('entry') && previous?.classList.contains('entry') ? previous.dataset.key : null;
            const snapshot = dragSnapshot; dragSnapshot = null;
            if (event.item.classList.contains('regex-group')) {
              const keys = groupRows.get(key).record.section.items.map(item => item.key);
              let following = event.item.nextElementSibling, preceding = event.item.previousElementSibling;
              while (following?.classList.contains('entry') && keys.includes(following.dataset.key)) following = following.nextElementSibling;
              while (preceding?.classList.contains('entry') && keys.includes(preceding.dataset.key)) preceding = preceding.previousElementSibling;
              const groupNext = following?.classList.contains('list-section') ? following.dataset.anchor : following?.dataset.key;
              const groupAfter = !following?.classList.contains('entry') && preceding?.classList.contains('entry') ? preceding.dataset.key : null;
              if (from === to && event.oldIndex === event.newIndex) { render({ drop: true }); all('.list-area').forEach(list => list.style.scrollBehavior = ''); return; }
              setTimeout(() => dragRegexGroup(from, to, keys, groupNext, groupAfter, snapshot), 0); return;
            }
            setTimeout(() => dragRegex(from, to, key, nextKey, snapshot, afterKey), 0); return;
          }
          const sourceItems = from === 'tray' ? state.tray : state[from].items;
          const targetItems = to === 'tray' ? state.tray : state[to].items;
          const oldIndex = sourceItems.findIndex(item => item.key === key);
          let next = event.item.nextElementSibling;
          while (next && (!next.matches('.entry,.list-section')||next.classList.contains('empty-group'))) next = next.nextElementSibling;
          const nextKey = next?.classList.contains('list-section') ? next.dataset.anchor : next?.dataset.key;
          const index = N.dropIndex(targetItems, key, nextKey, from === to);
          const snapshot = dragSnapshot; dragSnapshot = null;
          if (from === to && oldIndex === index) { all('.list-area').forEach(el => el.style.scrollBehavior = ''); setTimeout(() => render({ drop: true }), 0); return; }
          setTimeout(() => {
            let adapted = null;
            if (from === 'tray' && to === 'left') {
              adapted = prepareFormat([key], { index });
            }
            transact('已调整条目位置', () => {
              if (adapted) { applyFormatState(adapted); return; }
              if (from === to) {
                if (from === 'tray') {
                  const old = state.tray.findIndex(i => i.key === key);
                  if (old < 0) throw Error('条目已变化，请重试。');
                  const [item] = state.tray.splice(old, 1);
                  state.tray.splice(index, 0, item);
                } else if (oldIndex !== index) C.move(state[from], key, index);
              } else if (to === 'tray') {
                const item = C.stage(state, from, key);
                state.tray.pop(); state.tray.splice(index, 0, item);
                state.selected = item.key;
                state.checked.push(item.key);
              } else {
                C.insert(state, key, to, index);
                state.selected = null;
              }
            }, { snapshot, drop: true });
            all('.list-area').forEach(el => el.style.scrollBehavior = '');
            const landed = $(`.entry[data-key="${key}"]`);
            if (landed && matchMotion()) landed.animate([{ scale: '.975' }, { scale: '1.012', offset: .65 }, { scale: '1' }], { duration: 360, easing: PresetMotion.spring });
          }, 0);
        }
      });
      PresetMotion.optimizeSortable(sortable);
      sortables.push(sortable);
    }
  }
  function moveSection(from,to,keys,label,before,snapshot,destinationId){
    transact('已移动「'+label+'」整组 '+keys.length+' 条',()=>{
      if(from==='tray'&&to!=='tray'){
        PresetAIStitch.placeGroup(state,to,keys,label,before,false,destinationId);
        state.selected=null;clearView(to);return;
      }
      const list=to==='tray'?state.tray:state[to].items;
      let items;
      if(from===to)items=list.filter(t=>keys.includes(t.key));
      else{
        items=keys.map(key=>C.stage(state,from,key));
        for(const t of items){t.trayGroup=label;if(from==='right')t.origin.groupLabel=label;state.checked.push(t.key);}
        state.selected=items[0].key;
      }
      const rest=list.filter(t=>!keys.includes(t.key));
      const index=rest.findIndex(t=>t.key===before);
      rest.splice(index<0?rest.length:index,0,...items);
      if(to==='tray')state.tray=PresetAIStitch.groupTray(state.left,rest);
      else{state[to].items=rest;delete state[to].sourceLayout;C.annotate(state[to]);}
    },{snapshot,drop:true});
  }
  function stageEntry(side, key) {
    if (transact('已将条目移入临时箱', () => { state.selected = C.stage(state, side, key).key; state.checked.push(state.selected); })) {
      toast('已移入临时箱');
      showMatches();
    }
  }
  function showMatches(focus=false) {
    const match=currentHints[0];
    if(!match)return;
    if(phoneLayout.matches&&focus){
      if(drawer.dataset.level==='2')setTrayLevel(1);
      selectPhonePane('left');
    }
    if(preferences.listMode==='groups'&&preferences.expandMode!=='single'){
      const keys=new Set(currentHints.map(m=>m.key));
      let changed=false;
      for(const section of N.sections(state.left.items,N.catalog(state.left))){
        if(!expandedGroups.left.has(section.id)&&section.items.some(t=>keys.has(t.key))){
          expandedGroups.left.add(section.id);changed=true;
        }
      }
      if(changed)render();
    }
    const row=revealEntry('left',match.key);
    if(row&&focus)$('#left-list').scrollTo({top:row.offsetTop,behavior:matchMotion()?'smooth':'instant'});
  }
  function revealEntry(side, key) {
    let changed = filtered(side);
    if (changed) clearView(side);
    if (preferences.listMode === 'groups' && state[side]) {
      const section = N.sections(state[side].items, N.catalog(state[side])).find(section => section.items.some(item => item.key === key));
      if (section && !expandedGroups[side].has(section.id)) {
        if (preferences.expandMode === 'single') expandedGroups[side].clear();
        expandedGroups[side].add(section.id); changed = true;
      }
    }
    if (changed) render();
    const row = $(`#${side}-list > .entry[data-key="${CSS.escape(key)}"]`);
    row?.scrollIntoView({ block: 'nearest', behavior: matchMotion() ? 'smooth' : 'instant' });
    return row;
  }
  function matchMotion() { return !matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function selectTray(key) {
    state.selected = key;
    render(); showMatches(true); persist();
  }
  const formatNames = { xml: 'XML 标签', bracket: '方括号标签', field: '字段标签', plain: '直接正文' };
  const formatModes = { direct: '直接正文', variables: '变量汇总', slots: '正文与输出标记' };
  function formatInput(keys, options = {}, choices = {}) { return { target: state.left, tray: state.tray, sources: [state.left, state.right].filter(Boolean), keys, choices, ...options }; }
  function applyFormatState(plan) { state.left = plan.left; state.tray = plan.tray; state.selected = null; }
  function openFormat(keys, options = {}, plan = null) {
    if (!state.left) return toast('先导入左侧目标预设。');
    formatSession = { keys, options, choices: {}, plan };
    drawFormat(plan); $('#format-dialog').showModal();
  }
  const formatNotice=document.createElement('div');
  formatNotice.className='format-notice';
  formatNotice.setAttribute('role','status');
  document.body.append(formatNotice);
  let formatNoticeTimer;
  function warnFormat(){
    formatNotice.textContent='系统无法识别格式，建议手动修改-v-';
    formatNotice.classList.add('visible');
    clearTimeout(formatNoticeTimer);
    formatNoticeTimer=setTimeout(()=>formatNotice.classList.remove('visible'),5200);
  }
  function prepareFormat(keys, options = {}) {
    if (state.autoFormat === false || !keys.some(key => { const item = findItem('tray', key); return item && item.origin?.docId !== state.left.id && !item.prompt.marker && !C.builtin.has(item.prompt.identifier); })) return null;
    try {
      const plan = F.plan(formatInput(keys, options));
      if (plan.issues.length) { warnFormat(); return null; }
      return plan;
    } catch { warnFormat(); return null; }
  }
  function drawFormat(provided = null) {
    const session = formatSession;
    try {
      const plan = provided || F.plan(formatInput(session.keys, session.options, session.choices)); session.plan = plan;
      const profiles = [plan.profile, state.right ? F.profile(state.right) : null];
      $('#format-profiles').innerHTML = profiles.map((profile, index) => `<section class="format-profile"><h3>${index ? '右侧取材格式' : '左侧目标格式'}</h3>${profile ? `<p>${escape(profile.name)} · ${profile.count} 条</p><p>${profile.definitions} 条变量定义 · ${profile.readers} 条变量读取</p><details><summary>${profile.groups.length} 个分组与标签区域</summary><ul>${profile.groups.map(group => `<li>${escape(group.label)}：${formatNames[group.style]} · ${formatModes[group.mode]}</li>`).join('')}</ul></details>` : '<p>尚未导入取材预设</p>'}</section>`).join('');
      $('#format-status').textContent = !session.keys.length ? '在临时箱勾选条目，查看按目标格式转换后的正文。' : plan.issues.length ? plan.issues.join('；') : plan.rows.length ? `${plan.rows.length} 个部分已按目标格式准备。${plan.rows.some(row => row.reader) ? '变量读取位置一起写入目标预设。' : ''}` : '来自当前预设的条目按原设置放回。';
      $('#format-rows').innerHTML = plan.rows.map(row => {
        const group = plan.profile.groups.find(group => group.id === row.groupId), split = plan.rows.filter(other => other.key === row.key).length > 1;
        return `<article class="recipe-row"><div class="recipe-row-head"><b>${escape(row.name)}${row.part ? ` · ${escape(row.part)}` : ''}</b><span class="type-tag">${formatNames[row.from]} → ${formatNames[row.to]}</span></div><p>${escape(row.groupName || '待选择分组')} · ${row.mode === 'variables' ? '写入变量并连接读取位置' : row.mode === 'slots' ? '写入正文并连接输出标记' : '写入直接正文'}</p>${row.reader ? `<p>读取条目：${escape(row.reader)}</p>` : ''}<div class="format-choice"><select data-format-group="${escape(row.id)}" aria-label="${escape(row.name)}的目标分组"><option value="">选择目标分组</option>${plan.profile.groups.map(group => `<option value="${escape(group.id)}" ${group.id === row.groupId ? 'selected' : ''}>${escape(group.label)}</option>`).join('')}</select>${row.mode !== 'direct' ? `<select data-format-reader="${escape(row.id)}" aria-label="${escape(row.name)}的读取条目"><option value="">选择读取条目</option>${(group?.readers || []).map(reader => `<option value="${escape(reader.id)}" ${reader.id === row.readerId ? 'selected' : ''}>${escape(reader.name)}</option>`).join('')}</select>` : ''}${row.mode === 'slots' ? `<label>输出标签<input type="text" data-format-tag="${escape(row.id)}" value="${escape(row.outputTag)}" placeholder="例如 echo"></label>` : ''}${split ? `<label><input type="checkbox" data-format-confirm="${escape(row.id)}" ${session.choices[row.id]?.confirmed ? 'checked' : ''}>确认本部分的目标分组</label>` : ''}</div>${row.issues.length ? `<p class="format-issue">${escape(row.issues.join('；'))}</p>` : ''}<details class="recipe-diff"><summary>查看转换前后正文</summary><div class="field-diff"><section><b>转换前</b><pre>${escape(row.before)}</pre></section><section><b>转换后</b><pre>${escape(row.after)}</pre></section></div></details></article>`;
      }).join('');
      $('#format-apply').disabled = !session.keys.length || Boolean(plan.issues.length);
      $('#format-restore').disabled = !session.keys.some(key => findItem('tray', key)?.adaptation);
    } catch (error) { $('#format-status').textContent = error.message; $('#format-rows').innerHTML = ''; $('#format-apply').disabled = true; }
  }
  $('#auto-format').onchange = event => transact('已调整搬入格式适配', () => { state.autoFormat = event.target.checked; });
  $('#format-open').onclick = () => openFormat(state.tray.filter(item => state.checked.includes(item.key)).map(item => item.key));
  $('#format-rows').onchange = event => {
    const id = event.target.dataset.formatGroup || event.target.dataset.formatReader || event.target.dataset.formatConfirm || event.target.dataset.formatTag;
    if (!id) return;
    const choice = formatSession.choices[id] ||= {};
    if (event.target.dataset.formatGroup) choice.groupId = event.target.value;
    if (event.target.dataset.formatReader) choice.readerId = event.target.value;
    if (event.target.dataset.formatConfirm) choice.confirmed = event.target.checked;
    if (event.target.dataset.formatTag) choice.outputTag = event.target.value.trim();
    drawFormat();
  };
  $('#format-apply').onclick = () => {
    const plan = formatSession?.plan;
    if (!plan || plan.issues.length) return;
    if (F.signature(state.left, state.tray) !== plan.inputSignature) return toast('目标预设或临时箱已经改动，重新打开格式预览。', true);
    if (transact('已按目标格式放入条目', () => applyFormatState(plan))) { $('#format-dialog').close(); if (formatSession.options.replaceKey) $('#compare').close(); toast('已按目标格式放入，原文已保留'); }
  };
  $('#format-restore').onclick = () => {
    if (transact('已还原取材正文', () => { for (const key of formatSession.keys) { const item = findItem('tray', key); if (item?.adaptation) { item.prompt.content = item.adaptation.originalContent; delete item.adaptation; } } })) drawFormat();
  };
  function insertAt(index) {
    if (!selected() || !state.left) return;
    const key = selected().key;
    const recommendation = C.suggestInsertion(state.left, selected());
    const chosenIndex = index ?? recommendation.index;
    const adapted = prepareFormat([key], index === undefined ? {} : { index });
    if (chosenIndex === null && !adapted) return toast(`${recommendation.reason}。点击左侧条目下方的“插到这条后面”，或拖动条目放入。`);
    let inserted;
    if (transact('已将临时条目插入目标预设', () => { if (adapted) { applyFormatState(adapted); inserted = state.left.items.find(item => item.key === key); } else { inserted = C.insert(state, key, 'left', chosenIndex, recommendation.restore && chosenIndex === recommendation.index); if (index === undefined) C.attachGroup(state.left, inserted, recommendation.group); state.selected = null; } })) {
      if (filtered('left')) { clearView('left'); render(); }
      toast('已插入目标预设');
      const row = revealEntry('left', inserted.key);
      row?.classList.add('new-entry');
      row?.scrollIntoView({ block: 'nearest', behavior: matchMotion() ? 'smooth' : 'instant' });
    }
  }
  function insertChecked() {
    if (!state.left || !state.checked.length) return;
    const keys = state.tray.filter(item => state.checked.includes(item.key)).map(item => item.key);
    const adapted = prepareFormat(keys);
    if (transact(`已放入 ${keys.length} 条选中条目`, () => {
      if (adapted) { applyFormatState(adapted); return; }
      for (const key of keys) {
        const item = findItem('tray', key), position = C.suggestInsertion(state.left, item);
        if (position.index === null) throw Error(`「${item.prompt.name}」${position.reason}。点击左侧“插到这条后面”选择位置。`);
        const inserted = C.insert(state, key, 'left', position.index, position.restore);
        C.attachGroup(state.left, inserted, position.group);
      }
      state.selected = null;
    })) { revealEntry('left', keys[0]); toast(`已放入 ${keys.length} 条条目`); }
  }
  function returnSelected() {
    const item = selected();
    if (!item?.origin) return;
    const side = item.origin.side;
    if (state[side]?.id !== item.origin.docId) return toast('原预设已经更换。可拖到当前预设，或撤销更换操作。', true);
    if (transact('已将条目放回原处', () => {
      if (Number.isInteger(item.origin.profile) && state[side].profile !== item.origin.profile) C.switchProfile(state[side], item.origin.profile);
      C.insert(state, item.key, side, C.suggestInsertion(state[side], item).index ?? item.origin.index, true);
      state.selected = null;
    })) { revealEntry(side, item.key); toast('已放回原处'); }
  }
  function download(value, filename) {
    const plain = filename.endsWith('.txt');
    const blob = new Blob([plain ? value : JSON.stringify(value, null, 2)], { type: plain ? 'text/plain;charset=utf-8' : 'application/json;charset=utf-8' });
    saveDownload(blob,filename);
  }
  function saveDownload(blob,filename){
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function mobileExport(data,name){
    const file=new File([JSON.stringify(data,null,2)],name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_'),{type:'application/json'});
    const dialog=$('#phone-export'),pick=$('#export-location'),share=$('#export-share'),save=$('#export-download'),tip=$('#export-tip');
    const files=[file];
    pick.hidden=typeof window.showSaveFilePicker!=='function';
    share.hidden=!(navigator.share&&navigator.canShare?.({files}));
    $('#export-filename').textContent=file.name;
    tip.textContent=pick.hidden?'浏览器未提供目录选择。下载后可在文件管理器的「下载」中移动文件。':'选择位置后，在系统窗口里确认保存。';
    const busy=value=>{for(const b of [pick,share,save])b.disabled=value;};
    busy(false);
    pick.onclick=async()=>{
      busy(true);
      try{
        const handle=await window.showSaveFilePicker({suggestedName:file.name,types:[{description:'JSON',accept:{'application/json':['.json']}}]});
        const writer=await handle.createWritable();
        await writer.write(file);
        await writer.close();
        dialog.close();
        toast('已保存 '+handle.name);
      }catch(e){
        tip.textContent=e.name==='AbortError'?'已取消保存。':'无法写入这个位置，请换个目录或使用浏览器下载。';
      }finally{busy(false);}
    };
    share.onclick=async()=>{
      busy(true);
      try{await navigator.share({files});dialog.close();}
      catch(e){tip.textContent=e.name==='AbortError'?'已取消分享。':'系统无法分享这个文件，请使用浏览器下载。';}
      finally{busy(false);}
    };
    save.onclick=()=>{saveDownload(file,file.name);dialog.close();toast('已交给浏览器下载');};
    dialog.showModal();
  }
  function exportPreset(side) {
    if (!state[side]) return;
    try {
      const data = C.serialize(state[side]);
      const filename=`${state[side].name}${side === 'left' ? '-已拼装' : '-已调整'}.json`;
      if(phoneLayout.matches||/Android/i.test(navigator.userAgent))return mobileExport(data,filename);
      download(data,filename);
      toast(`已导出 ${data.prompts.length} 条，顺序与当前列表一致`);
    } catch (error) { toast(error.message, true); }
  }
  async function importFile(side, file) {
    if (!file) return;
    try {
      const text = await file.text();
      let raw;
      try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw Error('JSON 格式有误，请检查逗号、引号和括号。'); }
      const doc = C.importPreset(raw, file.name);
      if (state[side] && !await ask('更换预设', `将${side === 'left' ? '左侧' : '右侧'}更换为「${doc.name}」。临时箱保留，当前预设可通过撤销恢复。`, '更换')) return;
      if (side === 'left' && state.recipe && state.autoReplay !== false) {
        const plan = R.plan(state.recipe, doc, state.right);
        if (plan.pending) { openReplay(doc, state.recipe); return; }
        applyReplay(plan, doc);
        toast(`新版已自动缝合 · ${plan.ready} 项操作`);
        return;
      }
      transact(`已导入${side === 'left' ? '目标' : '取材'}预设`, () => { state[side] = doc; queries[side] = ''; $(`[data-search="${side}"]`).value = ''; });
      showModeTip($('[data-mode-switch="'+side+'"]'),false);
      toast(`已导入「${doc.name}」 · ${doc.items.length} 条`);
    } catch (error) { toast(error.message, true); }
  }
  function recipeDescription(op) {
    if (op.type === 'place') return op.after ? `放在「${op.after.name || op.after.identifier}」后面` : op.before ? `放在「${op.before.name || op.before.identifier}」前面` : '放到列表末尾';
    if (op.type === 'edit' || op.type === 'settings') return op.changes.map(c => fieldNames[c.field] || c.field).join('、');
    if (op.type === 'insert') return op.material ? `取自「${op.material.name}」的「${op.material.prompt.name}」` : '手动新增的完整条目';
    return op.type === 'remove' ? '移出目标预设' : '从此排序方案移出';
  }
  function recipeDetails(op) {
    const fields = op.changes || [];
    return fields.length ? `<details class="recipe-diff"><summary>查看修改内容</summary>${fields.map(c => `<div><b>${escape(fieldNames[c.field] || c.field)}</b><div class="field-diff"><pre>${escape(c.before === undefined ? '未设置' : typeof c.before === 'string' ? c.before : JSON.stringify(c.before, null, 2))}</pre><pre>${escape(c.remove ? '移除此字段' : typeof c.value === 'string' ? c.value : JSON.stringify(c.value, null, 2))}</pre></div></div>`).join('')}</details>` : '';
  }
  function drawRecipe() {
    const recipe = state.left?.baseline ? R.create(state.left) : null;
    const ops = recipe?.operations || [];
    const types = ['insert', 'edit', 'remove', 'place', 'settings'];
    $('#recipe-overview').innerHTML = types.map(type => `<span><b>${ops.filter(o => o.type === type).length}</b>${operationNames[type]}</span>`).join('');
    $('#recipe-list').innerHTML = ops.length ? ops.map(op => `<article class="recipe-row"><div class="recipe-row-head"><span class="type-tag">${operationNames[op.type]}</span><b>${escape(op.name)}</b></div><p>${escape(recipeDescription(op))}${op.profile !== undefined ? ` · 方案 ${escape(op.profile)}` : ''}</p>${recipeDetails(op)}</article>`).join('') : '<div class="empty"><h3>当前目标还没有修改</h3><p>插入、编辑或移动条目后，改动会显示在这里。</p></div>';
    $('#auto-replay').checked = state.autoReplay !== false;
    $('#saved-recipe-name').textContent = state.recipe ? `已存记录：${state.recipe.name} · ${state.recipe.operations.length} 项操作` : '保存一份缝合记录，更新预设后继续使用。';
    $('#save-recipe').disabled = !ops.length;
    $('#apply-recipe').disabled = !state.recipe || !state.left;
  }
  function openReplay(target, recipe) {
    replay = { target: C.clone(target), recipe: C.clone(recipe), choices: {}, plan: null };
    drawReplay();
    $('#recipe-dialog').close();
    $('#replay-dialog').showModal();
  }
  function drawReplay() {
    const scroll = $('#replay-list').scrollTop;
    replay.plan = R.plan(replay.recipe, replay.target, state.right, replay.choices);
    const plan = replay.plan;
    $('#replay-summary').textContent = `${plan.ready} 项可应用 · ${plan.pending} 项待选择 · ${plan.skipped} 项保留新版`;
    $('#replay-list').innerHTML = plan.rows.map(row => {
      const op = replay.recipe.operations.find(o => o.id === row.id);
      let select = '';
      if (row.status === 'pending') {
        const options = row.kind === 'conflict' ? [['force', '应用我的修改'], ['skip', '保留新版']] : row.kind === 'source' ? [['saved', '使用记录中的条目'], ['skip', '跳过此条目']] : row.kind === 'group' ? [['ungrouped', '插入为未分组条目'], ['skip', '跳过此条目']] : row.kind === 'anchor' ? [['end', '放到列表末尾'], ['skip', '保留新版位置']] : [['skip', '保留新版']];
        select = `<select data-replay-choice="${escape(row.id)}" aria-label="处理 ${escape(row.name)}"><option value="">选择处理方式</option>${options.map(([value, text]) => `<option value="${value}">${text}</option>`).join('')}</select>`;
        if (row.kind === 'target') select += `<select data-replay-target="${escape(row.id)}" aria-label="选择 ${escape(row.name)} 对应的新版条目"><option value="">选择新版条目</option>${replay.target.items.filter(i => !i.missing).map(i => `<option value="${escape(i.prompt.identifier)}">${escape(i.prompt.name || i.prompt.identifier)}</option>`).join('')}</select>`;
        if (row.kind === 'source' && state.right) select += `<select data-replay-source="${escape(row.id)}" aria-label="选择 ${escape(row.name)} 的新版取材"><option value="">选择右侧新版条目</option>${state.right.items.filter(i => !i.missing).map(i => `<option value="source:${escape(i.prompt.identifier)}">${escape(i.prompt.name || i.prompt.identifier)}</option>`).join('')}</select>`;
      }
      return `<article class="recipe-row ${row.status}"><div class="recipe-row-head"><span class="type-tag">${operationNames[row.type]}</span><b>${escape(row.name)}</b><span class="replay-state">${row.status === 'pending' ? '待选择' : row.status === 'skipped' ? '已跳过' : row.status === 'done' ? '已完成' : '已匹配'}</span></div><p>${escape(row.detail)}</p>${row.targetName ? `<small>新版条目：${escape(row.targetName)}</small>` : ''}${row.status === 'pending' && row.kind === 'conflict' && row.changes ? `<details class="recipe-diff"><summary>查看新版与我的修改</summary>${row.changes.map(c => `<b>${escape(fieldNames[c.field] || c.field)}</b><div class="field-diff"><pre>${escape(row.before?.[c.field] ?? '未设置')}</pre><pre>${escape(c.value ?? '移除此字段')}</pre></div>`).join('')}</details>` : recipeDetails(op)}<div class="replay-choices">${select}</div></article>`;
    }).join('');
    $('#replay-list').scrollTop = scroll;
    $('#commit-replay').disabled = plan.pending > 0;
    $('#commit-replay').textContent = plan.pending ? `还有 ${plan.pending} 项待选择` : `应用 ${plan.ready} 项缝合操作`;
  }
  function applyReplay(plan, target) {
    if (plan.pending) return false;
    return transact('已套用缝合记录', () => {
      const archive = { left: C.clone(target), tray: [] };
      const remaining = new Set(plan.doc.items.map(i => i.prompt.identifier));
      for (const item of [...archive.left.items]) if (!item.missing && !remaining.has(item.prompt.identifier)) C.stage(archive, 'left', item.key);
      for (const item of archive.tray) { item.key = C.uid(); state.tray.push(item); }
      state.left = C.clone(plan.doc);
      queries.left = ''; $('[data-search="left"]').value = '';
    });
  }
  function findItem(side, key) {
    return (side === 'tray' ? state.tray : state[side]?.items)?.find(i => i.key === key);
  }
  function getField(name) { return $('#editor-form').elements.namedItem(name); }
  function openEditor(side, key = null, afterKey = null, groupId=null) {
    const item = key ? findItem(side, key) : { prompt: { identifier: C.uid(), name: '新条目', role: 'system', content: '', system_prompt: false, marker: false, injection_position: 0, injection_depth: 4, injection_order: 100 }, meta: { enabled: true }, listed: true };
    if (!item || item.missing) return toast('这个条目只有排序引用，没有正文定义。', true);
    editing = { side, key, afterKey, groupId, prompt: C.clone(item.prompt), type: item.type || '' };
    $('#editor h2').textContent = key ? '编辑条目' : '新建条目';
    fillEditor();
    $('#delete-entry').hidden = !key || side === 'tray';
    $('#editor').showModal();
  }
  function fillEditor() {
    const p = editing.prompt;
    getField('name').value = p.name || p.identifier;
    getField('role').value = p.role || 'system';
    getField('content').value = p.content || '';
    getField('category').value = editing.type;
    getField('position').value = String(p.injection_position ?? 0);
    getField('depth').value = p.injection_depth ?? 4;
    getField('order').value = p.injection_order ?? 100;
    for (const name of ['role', 'content', 'position', 'depth', 'order', 'category']) getField(name).disabled = Boolean(p.marker);
    $('#raw-entry').value = JSON.stringify(p, null, 2);
    $('#editor-chars').textContent = `${(p.content || '').length.toLocaleString()} 字符`;
  }
  function changedValue(object, field, value, initial) {
    if (Object.hasOwn(object, field) || value !== initial) object[field] = value;
  }
  function commitEditor(event) {
    event.preventDefault();
    const p = C.clone(editing.prompt);
    p.name = getField('name').value.trim();
    if (!p.name) return toast('请填写条目名称。', true);
    if (!p.marker) {
      changedValue(p, 'content', getField('content').value, '');
      changedValue(p, 'role', getField('role').value, 'system');
      changedValue(p, 'injection_position', Number(getField('position').value), 0);
      changedValue(p, 'injection_depth', Number(getField('depth').value), 4);
      changedValue(p, 'injection_order', Number(getField('order').value), 100);
    }
    let savedKey = editing.key;
    const success = transact('已保存条目', () => {
      if (editing.key) {
        const item = findItem(editing.side, editing.key);
        if (!item) throw Error('条目已变化，请重新打开。');
        item.prompt = p; item.type = getField('category').value;
      } else {
        const doc=state[editing.side],groups=C.regions(doc);
        const group=groups.find(g=>g.id===editing.groupId);
        const item = C.add(doc,p,editing.afterKey,group);
        item.type = getField('category').value; savedKey = item.key;
      }
    });
    if (success) {
      $('#editor').close(); toast(editing.afterKey ? '新条目已放在下方' : '条目已保存');
      if (!editing.key && filtered(editing.side)) { clearView(editing.side); render(); }
      const row = revealEntry(editing.side, savedKey);
      row?.classList.add('new-entry'); row?.scrollIntoView({ block: 'nearest', behavior: matchMotion() ? 'smooth' : 'instant' });
    }
  }
  function syncRawFromForm() {
    const p = C.clone(editing.prompt);
    p.name = getField('name').value;
    if (!p.marker) {
      changedValue(p, 'content', getField('content').value, '');
      changedValue(p, 'role', getField('role').value, 'system');
      changedValue(p, 'injection_position', Number(getField('position').value), 0);
      changedValue(p, 'injection_depth', Number(getField('depth').value), 4);
      changedValue(p, 'injection_order', Number(getField('order').value), 100);
    }
    $('#raw-entry').value = JSON.stringify(p, null, 2);
  }
  function openCompare(key) {
    const source = findItem('tray', key);
    if (!source || !state.left?.items.length) return toast('请先在左侧导入预设。', true);
    comparing = key;
    state.selected = key; render();
    const matched = C.matches(state.left,source);
    const ranked = [...state.left.items].sort((a, b) => (matched.find(m => m.key === b.key)?.score || 0) - (matched.find(m => m.key === a.key)?.score || 0));
    $('#compare-target').innerHTML = ranked.filter(i => !i.missing).map(i => `<option value="${escape(i.key)}">${escape(i.prompt.name || i.prompt.identifier)}${matched.find(m => m.key === i.key) ? ` · ${escape(matched.find(m => m.key === i.key).reason)}` : ''}</option>`).join('');
    updateCompare(); $('#compare').showModal();
  }
  function itemMeta(item) {
    const p = item.prompt;
    return `${C.describe(item).category} · ${p.role || 'system'} · ${Number(p.injection_position) === 1 ? `深度 ${p.injection_depth ?? 4}，注入顺序 ${p.injection_order ?? 100}` : '列表顺序'} · ${(p.content || '').length.toLocaleString()} 字符`;
  }
  function updateCompare() {
    const source = findItem('tray', comparing);
    const target = findItem('left', $('#compare-target').value);
    if (!source) return;
    $('#compare-source-name').textContent = source.prompt.name;
    $('#compare-right').textContent = source.prompt.content || '由酒馆填入对应内容';
    $('#compare-right-meta').textContent = itemMeta(source);
    $('#compare-left').textContent = target?.prompt.content || (target?.prompt.marker ? '由酒馆填入对应内容' : '暂无正文');
    $('#compare-left-meta').textContent = target ? itemMeta(target) : '';
    $('#replace-entry').disabled = !target || Boolean(source.prompt.marker || target.prompt.marker) && source.prompt.identifier !== target.prompt.identifier;
    const collides = C.collision(state.left, source);
    $('#insert-after').disabled = !target || Boolean(collides && (source.prompt.marker || C.builtin.has(source.prompt.identifier)));
    $('#compare-note').textContent = source.prompt.content && source.prompt.content.trim() === target?.prompt.content?.trim() ? '两条正文相同。' : '插入会保留两条；替换会将左侧原条目移入临时箱。';
  }
  function blankPreset() {
    const prompts = [
      { identifier: 'main', name: '主提示词', role: 'system', content: '', system_prompt: true },
      { identifier: 'worldInfoBefore', name: '世界书（前）', system_prompt: true, marker: true },
      { identifier: 'personaDescription', name: '用户设定', system_prompt: true, marker: true },
      { identifier: 'charDescription', name: '角色描述', system_prompt: true, marker: true },
      { identifier: 'charPersonality', name: '角色性格', system_prompt: true, marker: true },
      { identifier: 'scenario', name: '场景', system_prompt: true, marker: true },
      { identifier: 'worldInfoAfter', name: '世界书（后）', system_prompt: true, marker: true },
      { identifier: 'dialogueExamples', name: '对话示例', system_prompt: true, marker: true },
      { identifier: 'chatHistory', name: '聊天记录', system_prompt: true, marker: true },
      { identifier: 'jailbreak', name: '后置提示词', role: 'system', content: '', system_prompt: true }
    ];
    return { temperature: 1, top_p: 1, prompts, prompt_order: [{ character_id: 100001, order: prompts.map(p => ({ identifier: p.identifier, enabled: true })) }] };
  }
  async function loadDemo() {
    if ((state.left || state.right || state.tray.length) && !await ask('载入示例', '两边预设与临时箱将换成示例内容。现有内容可以通过撤销恢复。', '载入示例')) return;
    const prompt = (identifier, name, content, extra = {}) => ({ identifier, name, content, role: 'system', system_prompt: false, marker: false, injection_position: 0, injection_depth: 4, injection_order: 100, ...extra });
    const left = [
      prompt('demo-main', '基础角色扮演', '根据角色设定和对话历史续写。保持角色的性格、知识范围和行为动机。'),
      prompt('demo-context', '场景与关系', '延续当前场景、时间和人物关系。让动作与对话符合已经发生的事件。'),
      prompt('demo-style', '文风 · 日常叙事', '# writing_style: 日常叙事\n用简洁自然的句子描写日常场景。通过具体动作和对话表现人物，减少重复的情绪解释。'),
      prompt('demo-cot', '思维链 · 回应检查', '回复前检查时间、空间、角色动机和当前话题。正文只输出角色的行动与对话。'),
      prompt('demo-plot', '剧情推进', '让角色根据当前情境作出具体行动。每次回应承接上一段，引出可继续互动的内容。'),
      { identifier: 'chatHistory', name: '聊天记录', marker: true, system_prompt: true },
      prompt('demo-format', '输出格式', '使用中文。对话使用中文双引号。分段清楚，每段表达完整的动作或对话。'),
      prompt('demo-rules', '用词约束', '避免重复上一轮的开头。省去空泛的总结，让细节与人物行为直接表达含义。', { injection_position: 1, injection_depth: 0 })
    ];
    const right = [
      prompt('source-style', '文风 · 细节与节奏', '# writing_style: 细节与节奏\n用可观察的细节组织叙事。对话与动作交替，长短句按节奏调整。用词具体，减少形容词堆叠。'),
      prompt('source-dialogue', '角色对白', '对白符合角色身份与关系。根据语境保留停顿、口语和未说完的句子。'),
      prompt('source-thinking', '思维链 · 连贯性', '检查新回复与已有设定、角色视角和场景因果是否一致。'),
      prompt('source-plot', '剧情 · 主动行动', '让角色提出具体问题，作出能推动当前情境的决定。'),
      prompt('source-format', '格式 · 正文分段', '每段保持适当长度。动作与对白分段，正文直接开始。'),
      prompt('source-banned', '禁词与重复检查', '检查重复句式，删去没有增加信息的说明。')
    ];
    const build = prompts => ({ temperature: .95, top_p: .9, prompts, prompt_order: [{ character_id: 100001, order: prompts.map(p => ({ identifier: p.identifier, enabled: true })) }] });
    transact('示例已载入，可以完整试用拖拽和导出', () => {
      state.left = C.importPreset(build(left), '日常叙事预设.json');
      state.right = C.importPreset(build(right), '细节描写预设.json');
      state.tray = []; state.selected = null; state.checked = [];
      delete state.recipe;
      const staged = C.stage(state, 'right', state.right.items[0].key);
      state.selected = staged.key;
      state.checked = [staged.key];
      queries = { left: '', right: '' };
      all('[data-search]').forEach(el => { el.value = ''; });
    });
    showMatches(true);
    toast('示例已载入，拖动中间条目试试');
  }

  $('#group-form').onsubmit=event=>{
    event.preventDefault();
    const side=$('#group-dialog').dataset.side,label=$('#group-name').value.trim();
    if(!PresetStructure.normalize(label))return $('#group-error').textContent='请填写分类名称';
    if(N.catalog(state[side]).groups.some(g=>PresetStructure.normalize(g.label)===PresetStructure.normalize(label)))return $('#group-error').textContent='已有同名分类';
    const keys=$('#group-include').checked?state.tray.filter(t=>state.checked.includes(t.key)).map(t=>t.key):[];
    let id;
    if(transact('已创建「'+label+'」',()=>{
      id=PresetAIStitch.placeGroup(state,side,keys,label,null,true);
      clearView(side);
      if(!keys.length){
        if(preferences.expandMode==='single')expandedGroups[side].clear();
        expandedGroups[side].add(id+':0');
      }
    })){
      $('#group-dialog').close();
      if(keys.length)revealEntry(side,keys[0]);
      else groupRows.get('group:'+state[side].id+':'+side+':'+id+':0')?.node.scrollIntoView({block:'nearest'});
      toast('已创建「'+label+'」');
    }
  };
  document.addEventListener('click', async event => {
    const create=event.target.closest('[data-create-group]');
    if(create){
      const side=create.dataset.createGroup;
      $('#group-dialog').dataset.side=side;
      $('#group-side').textContent=side==='left'?'目标预设':'取材预设';
      $('#group-options').hidden=!state.checked.length;
      $('#group-size').textContent=state.checked.length;
      $('#group-include').checked=false;$('#group-name').value='';$('#group-error').textContent='';
      $('#group-dialog').showModal();$('#group-name').focus();return;
    }
    const control=event.target.closest('.empty-add,.empty-fill,.remove-group');
    if(control){
      const header=control.closest('.list-section'),side=header.dataset.side;
      const {groupId,label}=groupRows.get(header.dataset.key).record.section;
      if(control.matches('.remove-group')){
        if(await ask('删除分类','删除「'+label+'」的分类信息，保留全部条目和当前顺序。','删除分类')){
          transact('已删除分类，条目已保留',()=>{PresetStructure.removeGroup(state[side],groupId);clearView(side);});
        }
      }else if(control.matches('.empty-add'))openEditor(side,null,null,groupId);
      else{
        const keys=state.tray.filter(t=>state.checked.includes(t.key)).map(t=>t.key);
        if(!keys.length)return toast('请先在临时箱勾选条目');
        moveSection('tray',side,keys,label,null,null,groupId);
      }
      return;
    }
    const accept=event.target.closest('.tray-accept');
    if(accept){
      const section=groupRows.get(accept.parentNode.dataset.key).record.section;
      moveSection('tray','left',section.items.map(t=>t.key),section.label);return;
    }
    const fold = event.target.closest('[data-fold-section]');
    if (fold) {
      const side = fold.closest('[data-side]').dataset.side, id = fold.dataset.foldSection;
      if (workspaceMode === 'regex') {
        const expanded = regexQueries[side]?.trim() ? regexSearchClosed[side] : regexExpanded[side];
        if (expanded.has(id)) expanded.delete(id);
        else { if (!regexQueries[side]?.trim() && preferences.expandMode === 'single') expanded.clear(); expanded.add(id); }
        render(); return;
      }
      if(side==='tray'){
        if(trayClosed.has(id))trayClosed.delete(id);else trayClosed.add(id);
        render();return;
      }
      if (filtered(side)) {
        const closed = views[side].searchCollapsed ||= new Set();
        if (closed.has(id)) closed.delete(id); else closed.add(id);
      } else if (expandedGroups[side].has(id)) expandedGroups[side].delete(id);
      else { if (preferences.expandMode === 'single') expandedGroups[side].clear(); expandedGroups[side].add(id); }
      render(); return;
    }
    const importButton = event.target.closest('[data-import]');
    if (importButton) { importSide = importButton.dataset.import; $(workspaceMode === 'regex' ? '#regex-file' : '#preset-file').click(); return; }
    const addButton = event.target.closest('[data-add]');
    if (addButton) { if (state[addButton.dataset.add]) (workspaceMode === 'regex' ? openRegexEditor : openEditor)(addButton.dataset.add); return; }
    const switchButton=event.target.closest('[data-mode-switch]');
    if(switchButton)return toggleWorkspace(switchButton);
    const newButton = event.target.closest('[data-new]');
    if (newButton) {
      if (state.left && !await ask('新建预设', '当前左侧将换成新预设，保留酒馆的基本占位条目。可以撤销恢复。', '新建')) return;
      transact('已新建目标预设', () => { state.left = C.importPreset(blankPreset(), '新预设'); }); return;
    }
    const closeButton = event.target.closest('[data-close]');
    if (closeButton) { document.getElementById(closeButton.dataset.close).close(); return; }
    const button = event.target.closest('[data-action]');
    if (button) {
      const { action, side, key } = button.dataset;
      if (action.startsWith('rx-')) { await regexAction(action.slice(3), side, key, button); return; }
      const item = findItem(side, key);
      if (!item) return;
      if (action === 'select') selectTray(key);
      if (action === 'check') {
        if (button.checked) { if (!state.checked.includes(key)) state.checked.push(key); state.selected = key; }
        else {
          state.checked = state.checked.filter(id => id !== key);
          if(state.selected===key)state.selected=state.checked.at(-1)||null;
        }
        render(); showMatches(true); persist();
      }
      if (action === 'edit') openEditor(side, key);
      if (action === 'add-after') openEditor(side, null, key);
      if (action === 'stage') stageEntry(side, key);
      if (action === 'compare') openCompare(key);
      if (action === 'insert-here') {
        const current = selected();
        insertAt(current?.origin?.docId === state.left.id && current.origin.profile === state.left.profile ? C.suggestInsertion(state.left, current).index : state.left.items.indexOf(item) + 1);
      }
      if (action === 'toggle') transact('已调整条目启用状态', () => { item.meta.enabled = !item.listed || item.meta.enabled === false; item.listed = true; });
      if (action === 'up' || action === 'down') {
        const index = state[side].items.indexOf(item);
        const to = index + (action === 'up' ? -1 : 1);
        if (to >= 0 && to < state[side].items.length) transact('已调整条目顺序', () => C.move(state[side], key, to));
      }
      if (action === 'discard' && await ask('移除临时条目', `从临时箱移除「${item.prompt.name}」。移除后可以撤销。`, '移除')) transact('已移除临时条目', () => { state.tray = state.tray.filter(i => i.key !== key); if (state.selected === key) state.selected = null; });
      return;
    }
    const trayCard = event.target.closest('#tray-list .entry');
    if (trayCard) { if (workspaceMode === 'regex') selectRegex(trayCard.dataset.key); else selectTray(trayCard.dataset.key); }
  });
  $('#tray-list').addEventListener('dblclick', event => { if(phoneLayout.matches)return; const card = event.target.closest('.entry'); if (card && !event.target.closest('.entry-actions')) (workspaceMode === 'regex' ? openRegexEditor : openEditor)('tray', card.dataset.key); });
  $('#tray-list').addEventListener('keydown', event => {
    if (event.target.matches('.entry') && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); (workspaceMode === 'regex' ? selectRegex : selectTray)(event.target.dataset.key); }
  });
  all('[data-search]').forEach(input => input.addEventListener('input', () => {
    const scrolls = { left: $('#left-list').scrollTop, right: $('#right-list').scrollTop };
    (workspaceMode === 'regex' ? regexQueries : queries)[input.dataset.search] = input.value; views[input.dataset.search].searchCollapsed = new Set(); regexSearchClosed[input.dataset.search].clear(); render();
    $(`#${input.dataset.search}-list`).scrollTop = 0;
    for (const side of ['left', 'right']) if (side !== input.dataset.search) $(`#${side}-list`).scrollTop = scrolls[side];
  }));
  function alignRegexEmpty() {
    if (workspaceMode !== 'regex') return;
    const boxes = all('.no-regex, #tray-list > .empty');
    const slots = boxes.map(box => {
      const list = box.parentElement;
      return { box, top: list.getBoundingClientRect().top, height: list.clientHeight };
    });
    const start = Math.max(...slots.map(s => s.top));
    const end = Math.min(...slots.map(s => s.top + s.height));
    const y = start + Math.max(0, (end - start - 210) / 2);
    for (const slot of slots) slot.box.style.setProperty('--empty-offset', (y - slot.top) + 'px');
  }
  const emptyObserver = new ResizeObserver(alignRegexEmpty);
  all('.list-area').forEach(list => {
    emptyObserver.observe(list);
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; hydrateList(list); });
    };
    list.addEventListener('scroll', schedule, { passive: true });
    new ResizeObserver(schedule).observe(list);
    list.addEventListener('focusin', () => hydrateList(list));
    list.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || !['Home', 'End'].includes(event.key)) return;
      event.preventDefault(); list.scrollTop = event.key === 'Home' ? 0 : list.scrollHeight; schedule();
    });
  });
  all('[data-browser]').forEach(browser => {
    const side = browser.dataset.browser;
    const toggle = browser.querySelector('.directory-toggle');
    const directory = browser.querySelector('.group-directory');
    const close = () => { toggle.setAttribute('aria-expanded', 'false'); directory.classList.remove('open'); directory.inert = true; };
    toggle.onclick = () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open)); directory.classList.toggle('open', open); directory.inert = !open;
    };
    browser.addEventListener('keydown', event => { if (event.key === 'Escape') { close(); toggle.focus(); } });
    browser.addEventListener('click', event => {
      const group = event.target.closest('[data-group]');
      if (group) { views[side].group = group.dataset.group; close(); render(); $(`#${side}-list`).scrollTop = 0; toggle.focus(); }
      if (event.target.closest('[data-clear-view]')) { clearView(side); render(); $(`#${side}-list`).scrollTop = 0; }
    });
    browser.addEventListener('change', event => {
      if (event.target.matches('[data-category]')) views[side].category = event.target.value;
      if (event.target.matches('[data-status]')) views[side].status = event.target.value;
      views[side].searchCollapsed = new Set();
      render(); $(`#${side}-list`).scrollTop = 0;
    });
  });
  all('[data-profile]').forEach(select => select.addEventListener('change', () => transact('已切换排序方案', () => C.switchProfile(state[select.dataset.profile], Number(select.value)))));
  $('#preset-file').addEventListener('change', event => { const file = event.target.files[0]; const side = importSide; event.target.value = ''; importFile(side, file); });
  $('#regex-file').addEventListener('change', event => { const file = event.target.files[0]; event.target.value = ''; importRegex(importSide, file); });
  for (const side of ['left', 'right']) {
    const panel = $(`.panel[data-side="${side}"]`);
    panel.addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); panel.classList.add('drop-file'); } });
    panel.addEventListener('dragleave', event => { if (!panel.contains(event.relatedTarget)) panel.classList.remove('drop-file'); });
    panel.addEventListener('drop', event => { panel.classList.remove('drop-file'); if (event.dataTransfer.files.length) { event.preventDefault(); if (event.dataTransfer.files.length !== 1) return toast('一次导入一个 JSON 文件。', true); (workspaceMode === 'regex' ? importRegex : importFile)(side, event.dataTransfer.files[0]); } });
  }
  $('#undo').onclick = () => history('undo'); $('#redo').onclick = () => history('redo');
  $('#export-left').onclick = () => exportPreset('left'); $('#export-right').onclick = () => exportPreset('right');
  const phoneMore=$('#phone-more');
  const drawer=$('.tray-panel'),handle=$('#tray-handle');
  let gesture=null,draggedHandle=false;
  function fitPhoneTray(){
    if(drawer.dataset.level!=='1'||!phoneLayout.matches)return;
    const list=$('#tray-list'),last=list.children[1]||list.firstElementChild;
    const columns=drawer.parentElement;
    if(!last||last.classList.contains('empty')){
      columns.style.removeProperty('--tray-fit');
      return;
    }
    const height=list.offsetTop+last.offsetTop+last.offsetHeight+14;
    columns.style.setProperty('--tray-fit',height+'px');
  }
  window.addEventListener('resize',fitPhoneTray);
  function setTrayLevel(level){
    drawer.dataset.level=String(Math.max(0,Math.min(2,level)));
    handle.setAttribute('aria-expanded',String(drawer.dataset.level!=='0'));
    drawer.style.removeProperty('height');
    drawer.classList.remove('pulling');
    drawer.parentElement.style.removeProperty('--pull-gap');
    drawer.parentElement.style.removeProperty('--pull-header');
    if(drawer.dataset.level!=='0')hydrateList($('#tray-list'));
    fitPhoneTray();
  }
  const grip=$('#tray-grip');
  grip.onclick=e=>{
    if(!draggedHandle||!e.detail){
      if(e.target.closest('#tray-mode'))toggleWorkspace($('#tray-mode'));
      else setTrayLevel(drawer.dataset.level==='0'?1:0);
    }
    draggedHandle=false;
  };
  handle.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown','Escape'].includes(e.key))return;
    e.preventDefault();
    setTrayLevel(e.key==='Escape'?0:Number(drawer.dataset.level)+(e.key==='ArrowUp'?1:-1));
  };
  grip.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0)return;
    draggedHandle=false;
    (e.target.closest('button')||grip).setPointerCapture(e.pointerId);
    const columns=drawer.parentElement;
    const panel=columns.querySelector('[data-side="'+columns.dataset.pane+'"]');
    gesture={id:e.pointerId,y:e.clientY,height:drawer.offsetHeight,max:columns.clientHeight,empty:!!panel.querySelector('.import-empty')};
  };
  grip.onpointermove=e=>{
    if(gesture?.id!==e.pointerId)return;
    const dy=gesture.y-e.clientY;
    if(!draggedHandle&&Math.abs(dy)<7)return;
    draggedHandle=true;
    drawer.classList.add('pulling');
    const height=Math.min(gesture.max,Math.max(75,gesture.height+dy));
    drawer.style.height=height+'px';
    drawer.parentElement.style.setProperty('--pull-gap',Math.min(height,gesture.max-100)+'px');
    drawer.parentElement.style.setProperty('--pull-header',gesture.empty?'0px':-Math.min(81,height-75)+'px');
  };
  grip.onpointerup=grip.onlostpointercapture=e=>{
    if(gesture?.id!==e.pointerId)return;
    const dy=gesture.y-e.clientY,level=Number(drawer.dataset.level);
    if(draggedHandle)setTrayLevel(e.type!=='pointerup'||Math.abs(dy)<7?level:level+Math.sign(dy)*(Math.abs(dy)>gesture.max*.45?2:1));
    gesture=null;
  };
  drawer.addEventListener('transitionend',e=>{
    if(e.target===drawer&&e.propertyName==='height'){hydrateList($('#tray-list'));fitPhoneTray();}
  });
  const guideButton=document.createElement('button');
  guideButton.className='button quiet';
  guideButton.innerHTML=icon('file-search')+'教程';
  guideButton.id='guide-open';
  function openGuide(){
    const frame=$('#guide-dialog iframe');
    const src=phoneLayout.matches?frame.dataset.mobileSrc:frame.dataset.src;
    if(frame.getAttribute('src')!==src)frame.src=src;
    $('#guide-dialog').showModal();
  }
  guideButton.onclick=openGuide;
  function arrangeTools(){
    const mobile=phoneLayout.matches;
    const ai=$('#ai-settings'),mode=$('#phone-mode');
    ai.lastChild.textContent=mobile?'AI':'AI 连接';
    $('.phone-actions').prepend(mobile?ai:mode);
    $('.view-tools').prepend(mobile?mode:ai);
    if(mobile){
      $('#undo').after(guideButton);
      $('#demo').before($('#redo'));
    }else{
      guideButton.remove();
      $('#undo').after($('#redo'));
    }
    ai.classList.toggle('button',!mobile);
    ai.classList.toggle('quiet',!mobile);
    mode.classList.toggle('button',mobile);
    mode.classList.toggle('quiet',mobile);
    phoneTools(false);
    density=densities[layoutKey()];
  }
  arrangeTools();
  phoneLayout.addEventListener('change',()=>{
    clearTap();
    sortables.forEach(sortable=>sortable.option('handle',dragHandle()));
    arrangeTools();
    if(document.body.dataset.ready==='true')render();
  });
  function scrollTarget(el){
    if(!phoneLayout.matches||el.closest('.list-area,#tray-grip,.group-scroll,.toolbar,.phone-actions'))return;
    const side=el.closest('.tray-panel')?'tray':drawer.parentElement.dataset.pane;
    return $('#'+side+'-list');
  }
  const workspace=$('.workspace');
  let swipe,coast;
  workspace.addEventListener('touchstart',e=>{
    cancelAnimationFrame(coast);
    const list=e.touches.length===1&&scrollTarget(e.target);
    const t=e.touches[0];
    swipe=list?{list,x:t.clientX,y:t.clientY,time:e.timeStamp,speed:0}:null;
  },{passive:true});
  workspace.addEventListener('touchmove',e=>{
    if(!swipe||e.touches.length!==1)return;
    const t=e.touches[0],delta=swipe.y-t.clientY;
    if(!swipe.active){
      if(Math.abs(delta)<7)return;
      if(Math.abs(t.clientX-swipe.x)>Math.abs(delta)){swipe=null;return;}
      swipe.active=true;
    }
    if(e.cancelable)e.preventDefault();
    swipe.list.scrollTop+=delta;
    swipe.speed=delta/Math.max(8,e.timeStamp-swipe.time);
    swipe.y=t.clientY;
    swipe.time=e.timeStamp;
  },{passive:false});
  workspace.addEventListener('touchcancel',()=>{swipe=null;});
  workspace.addEventListener('touchend',e=>{
    const pan=swipe;
    swipe=null;
    if(!pan?.active||e.timeStamp-pan.time>80||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    let time=performance.now();
    function glide(now){
      const dt=Math.min(32,Math.max(1,now-time)),before=pan.list.scrollTop;
      time=now;
      pan.list.scrollTop+=pan.speed*dt;
      pan.speed*=Math.exp(-dt/175);
      if(pan.list.scrollTop!==before&&Math.abs(pan.speed)>.04)coast=requestAnimationFrame(glide);
    }
    coast=requestAnimationFrame(glide);
  },{passive:true});
  workspace.addEventListener('wheel',e=>{
    if(e.ctrlKey||e.metaKey||!e.deltaY)return;
    const list=scrollTarget(e.target);
    if(!list||list.scrollHeight<=list.clientHeight)return;
    e.preventDefault();
    list.scrollTop+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?list.clientHeight:1);
  },{passive:false});
  function phoneTools(open){
    $('.workspace').classList.toggle('tools-open',open);
    phoneMore.setAttribute('aria-expanded',String(open));
  }
  phoneMore.onclick=()=>phoneTools(phoneMore.getAttribute('aria-expanded')!=='true');
  document.addEventListener('click',event=>{
    if(!phoneMore.contains(event.target)&&!event.target.closest('#density')&&phoneMore.getAttribute('aria-expanded')==='true')phoneTools(false);
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape')phoneTools(false);});
  function selectPhonePane(side){
    $('.columns').dataset.pane=side;
    for(const tab of all('.phone-tabs button'))tab.setAttribute('aria-pressed',String(tab.dataset.pane===side));
    hydrateList($('#'+side+'-list'));
  }
  for(const button of all('.phone-tabs button'))button.onclick=()=>{
    setTrayLevel(0);
    selectPhonePane(button.dataset.pane);
  };
  $('#phone-save').onclick=()=>$('#export-left').click();
  $('#phone-undo').onclick=()=>$('#undo').click();
  $('#phone-mode').onclick=()=>$('[data-mode-switch]').click();
  $('#phone-rf').onclick=()=>{
    if(workspaceMode==='regex')$('#phone-mode').click();
    $('#rf-open').click();
  };
  $('#insert-selected').onclick = () => (workspaceMode === 'regex' ? insertRegexChecked : insertChecked)(); $('#return-selected').onclick = () => (workspaceMode === 'regex' ? returnRegex : returnSelected)();
  $('#density').onchange = e => {
    densities[layoutKey()]=density=e.target.value;
    phoneTools(false);
    render();
    persist();
  };
  function refreshConnections() {
    const options = '<option value="">当前填写的连接</option>' + connections.profiles.map(profile => `<option value="${escape(profile.id)}">${escape(profile.name)} · ${escape(profile.model)}</option>`).join('');
    for (const id of ['connection-select', 'stitch-connection','rf-connection']) { $(`#${id}`).innerHTML = options; $(`#${id}`).value = connections.selected; }
  }
  const providerSelect=$('#ai-provider'),endpointInput=$('#semantic-endpoint');
  for(const [name,url] of Object.entries(PresetSemantic.providers))providerSelect.add(new Option(name,url));
  function syncProvider(){
    let base='';
    try{base=PresetSemantic.endpoint(endpointInput.value).replace(/\/chat\/completions$/,'');}catch{}
    providerSelect.value=Object.values(PresetSemantic.providers).includes(base)?base:'';
  }
  providerSelect.onchange=()=>{
    const url=providerSelect.value,name=url?providerSelect.selectedOptions[0].textContent:'';
    connections.selected='';
    fillConnection({url,name});
    refreshConnections();
    $('#connection-status').textContent=url?'已填入接口地址，请填写对应的密钥。':'填写支持 OpenAI Chat Completions 的接口地址。';
  };
  const originOf=value=>{try{return new URL(value).origin;}catch{return '';}};
  let lastOrigin='';
  endpointInput.addEventListener('input',()=>{
    const origin=originOf(endpointInput.value);
    if(lastOrigin&&origin!==lastOrigin){
      $('#semantic-key').value='';
      $('#semantic-model').value='';
      $('#connection-name').value='';
      connections.selected='';
      refreshConnections();
      $('#connection-status').textContent='接口域名已更改，请填写新连接的密钥和模型。';
    }
    lastOrigin=origin;
    modelController?.abort();
    syncProvider();
    $('#model-select').innerHTML='<option value="">选择已拉取模型</option>';
  });
  $('#semantic-key').addEventListener('input',()=>modelController?.abort());
  function fillConnection(profile) {
    $('#connection-name').value = profile?.name || '';
    modelController?.abort();
    endpointInput.value = profile?.url || '';
    lastOrigin=originOf(endpointInput.value);
    syncProvider();
    $('#semantic-key').value = profile?.key || '';
    $('#semantic-model').value = profile?.model || '';
    $('#model-select').innerHTML = `<option value="">选择已拉取模型</option>${profile?.model ? `<option value="${escape(profile.model)}" selected>${escape(profile.model)}</option>` : ''}`;
  }
  function currentConnection() { return { url: $('#semantic-endpoint').value.trim(), model: $('#semantic-model').value.trim(), key: $('#semantic-key').value.trim() }; }
  async function chooseConnection(id) {
    connections.selected = id; fillConnection(connections.profiles.find(profile => profile.id === id)); refreshConnections();
    try { await PresetDraft.writeConnections(connections); $('#connection-status').textContent = '已切换连接。'; } catch { $('#connection-status').textContent = '连接选择保存失败，请重新选择。'; }
  }
  function openAISettings() {
    const groups=state.left?C.regions(state.left):[];
    const selectedItems=state.tray.filter(item=>state.checked.includes(item.key));
    $('#semantic-run').formNoValidate=selectedItems.length>0&&selectedItems.every(item=>PresetAIStitch.localResult(groups,item));
    $('#semantic-status').textContent = `已勾选 ${state.checked.length} 条。结构标签优先，语义分析补充正文用途。`;
    $('#semantic-results').innerHTML = ''; semanticResults = null; $('#semantic-apply').disabled = $('#semantic-stitch').disabled = true;
    $('#semantic-dialog').showModal();
  }
  $('#semantic-open').onclick = openAISettings;
  $('#ai-settings').onclick = openAISettings;
  $('#connection-select').onchange = event => chooseConnection(event.target.value);
  $('#stitch-connection').onchange = event => {stitchController?.abort();stitchPlan=null;$('#stitch-apply').disabled=true;chooseConnection(event.target.value);};
  $('#connection-new').onclick = () => { connections.selected = ''; fillConnection(null); refreshConnections(); $('#connection-status').textContent = '填写新连接后点击保存。'; };
  $('#connection-save').onclick = async () => {
    const button = $('#connection-save'); button.disabled = true;
    try {
      const config = currentConnection(); PresetSemantic.endpoint(config.url);
      if (!config.model) throw Error('先选择或填写模型名称。');
      const profile = { id: connections.selected || C.uid(), name: $('#connection-name').value.trim() || config.model, ...config };
      const next = { selected: profile.id, profiles: [...connections.profiles.filter(item => item.id !== profile.id), profile] };
      await PresetDraft.writeConnections(next); connections = next; refreshConnections();
      $('#connection-name').value = profile.name;
      $('#connection-status').textContent = `已保存「${profile.name}」，包含接口、密钥和模型。`;
    } catch (error) { $('#connection-status').textContent = error.message; }
    finally { button.disabled = false; }
  };
  $('#models-pull').onclick = async () => {
    if (modelController) return;
    modelController = new AbortController(); const controller = modelController;
    const timer = setTimeout(() => controller.abort(), 30000);
    $('#models-pull').disabled = true; $('#connection-status').textContent = '正在拉取模型列表';
    try {
      let resolved;
      const models = await PresetSemantic.models({ ...currentConnection(), signal: controller.signal, onResolved:url=>{resolved=url;} });
      if(controller.signal.aborted)return;
      if(resolved){
        const address=new URL(resolved);
        endpointInput.value=address.pathname==='/chat/completions'?resolved:resolved.replace(/\/chat\/completions$/,'');
        syncProvider();
      }
      const current = $('#semantic-model').value;
      const values = current && !models.includes(current) ? [current, ...models] : models;
      $('#model-select').innerHTML = '<option value="">选择模型</option>' + values.map(model => `<option value="${escape(model)}">${escape(model)}</option>`).join('');
      $('#model-select').value = current;
      $('#connection-status').textContent = `已读取 ${models.length} 个模型，选择后点击保存连接。`;
    } catch (error) { $('#connection-status').textContent = error.name === 'AbortError' ? '拉取已停止，可重新拉取。' : error instanceof TypeError ? '模型列表连接失败，请检查接口地址和跨域设置。' : error.message; }
    finally { clearTimeout(timer); modelController = null; $('#models-pull').disabled = false; }
  };
  $('#model-select').onchange = event => { if (event.target.value) $('#semantic-model').value = event.target.value; };
  $('#semantic-form').onsubmit = async event => {
    event.preventDefault();
    if (semanticController) return;
    const entries = C.clone(state.tray.filter(item => state.checked.includes(item.key)));
    const groups = C.regions(state.left);
    const config = currentConnection();
    semanticResults = null; $('#semantic-apply').disabled = $('#semantic-stitch').disabled = true;
    semanticController = new AbortController();
    const timeout = setTimeout(() => semanticController?.abort(), 90000);
    $('#semantic-run').disabled = true; $('#semantic-run').textContent = '正在分析正文';
    $('#semantic-status').textContent = `正在分析 ${entries.length} 条正文，并匹配目标预设的 ${groups.length} 个分组区域。`;
    try {
      const results = await PresetAIStitch.analyze({ ...config, entries, groups, signal: semanticController.signal });
      if (semanticController.signal.aborted) return;
      for (const result of results) {
        result.semantic.targetId = state.left?.id;
        result.semantic.profile = state.left?.profile;
        entries.find(item=>item.key===result.key).semantic = result.semantic;
      }
      semanticResults = results;
      const route = state.left && PresetAIStitch.fromAnalysis(state.left,entries,entries.map(i=>i.key));
      $('#semantic-results').innerHTML = results.map(result => {
        const item = entries.find(item => item.key === result.key), semantic = result.semantic;
        return `<article class="recipe-row"><div class="recipe-row-head"><b>${escape(item.prompt.name)}</b><span class="type-tag">${escape(semantic.category)}</span><span>${Math.round(semantic.confidence * 100)}%</span></div><p>${escape(semantic.reason)}</p><p>${escape(route?.destinations.get(result.key) || route?.pending.find(p=>p.key===result.key)?.reason || "请导入目标预设")}</p></article>`;
      }).join('');
      $('#semantic-status').textContent = route ? '可拼装 '+route.operations.length+' 条，保留在临时箱 '+route.pending.length+' 条。点击 AI 拼装直接放入，不再请求模型。' : '已分析正文。导入目标预设后可匹配分组。';
      $('#semantic-stitch').disabled = !route?.operations.length&&!entries.some(item=>PresetAIStitch.reviewLabel(state.left,item));
      if(!$('#semantic-stitch').disabled&&!route.operations.length)$('#semantic-status').textContent='把握低于 70%，点击 AI 拼装后在临时箱分组，确认后再放入。';
      $('#semantic-apply').disabled = false;
    } catch (error) {
      $('#semantic-status').textContent = error.name === 'AbortError' ? '分析已停止，可重新点击分析。' : error instanceof TypeError ? '接口连接失败，请检查地址和浏览器跨域设置。' : error.message;
    } finally { clearTimeout(timeout); semanticController = null; $('#semantic-run').disabled = false; $('#semantic-run').textContent = '分析勾选正文'; }
  };
  function assembleAnalyzed(results) {
    const tray = C.clone(state.tray);
    for (const result of results) {
      const item = tray.find(i=>i.key===result.key);
      if (item) item.semantic = C.clone(result.semantic);
    }
    const route = PresetAIStitch.fromAnalysis(state.left,tray,results.map(r=>r.key));
    const review=tray.filter(item=>results.some(r=>r.key===item.key)&&PresetAIStitch.reviewLabel(state.left,item));
    if (!route.operations.length&&!review.length) return false;
    let plan;
    try {
      plan = route.operations.length?PresetAIStitch.plan({target:state.left,tray,source:state.right},route):{left:state.left,tray};
    } catch(error) {
      if ($('#semantic-dialog').open) $('#semantic-status').textContent=error.message;
      else toast(error.message,true);
      return true;
    }
    if (transact('已按正文分析拼装',()=>{
      state.left=plan.left;state.tray=PresetAIStitch.groupTray(state.left,plan.tray);clearView('left');
    })) {
      semanticResults = null;
      $('#semantic-dialog').close();
      if(route.operations.length)revealEntry('left',route.operations[0].tray_id);
      else $('#tray-list').scrollTop=0;
      toast('已拼装 '+route.operations.length+' 条'+(route.pending.length?'，待确认 '+route.pending.length+' 条':'')+'，可撤销');
    }
    return true;
  }
  $('#semantic-stitch').onclick = () => { if(!semanticResults||!state.left)return;
    if(!currentConnection().model)return assembleAnalyzed(semanticResults);
    state.checked=semanticResults.map(t=>t.key);
    $('#semantic-apply').click();
    if(!$('#semantic-dialog').open)$('#ai-stitch-open').click(); };
  $('#semantic-apply').onclick = () => {
    if (!semanticResults) return;
    if (transact('已应用正文语义分类', () => {
      for (const result of semanticResults) {
        const item = state.tray.find(item => item.key === result.key);
        if (!item || String(item.prompt.content || '') !== result.semantic.content || JSON.stringify(item.prompt.tags || []) !== result.semantic.tags) throw Error('条目已经改动，请重新分析正文。');
        item.semantic = C.clone(result.semantic);
      }
      state.tray=PresetAIStitch.groupTray(state.left,state.tray);
    })) { $('#semantic-dialog').close(); showMatches(); toast('正文语义分类已应用'); }
  };
  $('#semantic-dialog').addEventListener('close', () => { semanticController?.abort(); modelController?.abort(); });
  $('#semantic-dialog').addEventListener('cancel', () => { semanticController?.abort(); modelController?.abort(); });
  $('#stitch-settings').onclick = openAISettings;
  const stitchItems=()=>workspaceMode==='regex'?state.regexTray.filter(t=>!state.regexChecked.length||state.regexChecked.includes(t.key)):state.checked.length?state.tray.filter(item=>state.checked.includes(item.key)):state.tray;
  $('#ai-stitch-open').onclick = () => {
    if (!state.left || !stitchItems().length) return;
    const regex=workspaceMode==='regex';
    if(stitchPlan?.workspace!==workspaceMode&&regex)$('#stitch-mode').value='insert';
    $('#stitch-mode').closest('label').hidden=regex;
    $('#ai-stitch-dialog .semantic-notice').textContent=regex?'只转换匹配表达式中的完整标签。替换内容、捕获组和开关保持原样。':'AI 对比取材分组格式和目标条目，由缝纫台转换正文外层和变量。';
    $('#stitch-instruction').placeholder=regex?'例如，把会话标签对应到目标的聊天标签。':'例如，把文风放入目标文风组。';
    const groups=C.regions(state.left);
    const checked = state.tray.filter(item=>state.checked.includes(item.key)).map(item=>{
      const result=semanticResults?.find(r=>r.key===item.key);
      const analyzed=result?{...item,semantic:result.semantic}:item;
      if(PresetAIStitch.analysis(state.left,analyzed)&&!analyzed.semantic.local)return analyzed;
      const local=PresetAIStitch.localResult(groups,item,currentConnection());
      if(local)return {...item,semantic:{...local.semantic,targetId:state.left.id,profile:state.left.profile}};
      return analyzed.semantic?.local?{...item,semantic:null}:analyzed;
    });
    if (!regex&&!currentConnection().model&&checked.length && checked.every(item=>PresetAIStitch.analysis(state.left,item)) && assembleAnalyzed(checked)) return;
    refreshConnections();
    const scope=stitchItems();
    const current = stitchPlan && stitchPlan.workspace===workspaceMode && stitchPlan.sourceId===state.right?.id && stitchPlan.scope===JSON.stringify(scope.map(t=>t.key)) && stitchPlan.mode === $('#stitch-mode').value && PresetAIStitch.signature(state.left, workspaceMode==='regex'?state.regexTray:state.tray) === stitchPlan.inputSignature;
    if (!current) { stitchPlan = null; $('#stitch-apply').disabled = true; $('#stitch-results').innerHTML = ''; }
    $('#stitch-scope').textContent = regex?`对比两边的标签，处理临时箱 ${scope.length} 条正则。`:`本次处理 ${scope.length} 条。发送目标条目、临时条目和取材分组格式。`;
    if (!current) $('#stitch-status').textContent = '生成结果后，检查改动再应用。';
    $('#ai-stitch-dialog').showModal();
    const connection=currentConnection();
    if(!current&&connection.model&&connection.url&&!$('#stitch-instruction').value.trim()&&$('#stitch-mode').value==='insert')$('#stitch-run').click();
  };
  function stitchText(prompt, enabled) {
    if (!prompt) return '';
    if(workspaceMode==='regex')return prompt.content;
    return `${prompt.name || ''}\n${enabled ? '启用' : '停用'} · ${prompt.role || '占位'} · ${Number(prompt.injection_position) === 1 ? `深度 ${prompt.injection_depth ?? 4}，顺序 ${prompt.injection_order ?? 100}` : '列表顺序'}\n\n${prompt.content || (prompt.marker ? '酒馆占位' : '空正文')}`;
  }
  $('#stitch-run').onclick = async () => {
    if (stitchController) return;
    const regex=workspaceMode==='regex',workspace=workspaceMode;
    const input = { source:state.right,compare:Boolean(currentConnection().model),target: C.clone(state.left), tray: C.clone(regex?state.regexTray:state.tray), mode: $('#stitch-mode').value };
    const scope=stitchItems().map(t=>t.key);
    stitchController = new AbortController(); const controller = stitchController;
    const timer = setTimeout(() => controller.abort(), 300000);
    $('#stitch-run').disabled = true; $('#stitch-apply').disabled = true; stitchPlan = null;
    $('#stitch-results').innerHTML = '';
    $('#stitch-status').textContent = 'AI 正在安排条目位置并处理内容冲突';
    try {
      const request={...input,tray:input.tray.filter(t=>scope.includes(t.key)),...currentConnection(),instruction:$('#stitch-instruction').value,signal:controller.signal};
      const proposal=regex?null:await PresetAIStitch.propose(request);
      if(proposal?.operations?.some(op=>op.tray_id&&!scope.includes(op.tray_id)))throw Error('拼装方案引用了未选中的条目。');
      const planned=regex?await PresetAIStitch.regexPlan(request):PresetAIStitch.plan(input,proposal);
      if(controller.signal.aborted||request.instruction!==$('#stitch-instruction').value)throw Error('要求已变动，请重新生成方案。');
      stitchPlan=planned;
      stitchPlan.workspace=workspace;stitchPlan.sourceId=input.source?.id;
      if(regex){
        stitchPlan.mode=input.mode;
        stitchPlan.inputSignature=PresetAIStitch.signature(input.target,input.tray);
      }
      stitchPlan.scope=JSON.stringify(scope);
      const types = { insert: '插入', replace: '替换', edit: '修改', move: '移动', stage: '移入临时箱' };
      $('#stitch-results').innerHTML = stitchPlan.rows.map(row => `<article class="recipe-row"><div class="recipe-row-head"><span class="type-tag">${types[row.type]}</span><b>${escape(row.name)}</b></div><p>${escape(row.position || row.reason)}</p>${row.position && row.reason ? `<p>${escape(row.reason)}</p>` : ''}<details class="recipe-diff"><summary>查看修改前后</summary><div class="field-diff"><section><b>修改前</b><pre>${escape(row.before ? stitchText(row.before, row.beforeEnabled) : '目标中没有此条目')}</pre></section><section><b>修改后</b><pre>${escape(row.after ? stitchText(row.after, row.afterEnabled) : '原条目保留在临时箱')}</pre></section></div></details></article>`).join('');
      $('#stitch-status').textContent = `${stitchPlan.rows.length} 项改动。${stitchPlan.checks.join('、')}检查通过。${stitchPlan.notes || '检查条目位置和修改内容后应用。'}`;
      $('#stitch-apply').disabled = !stitchPlan.rows.length&&!proposal?.review?.length;
    } catch (error) { $('#stitch-status').textContent = error.name === 'AbortError' ? '缝合请求已停止，可重新生成。' : error instanceof TypeError ? '接口连接失败，请检查地址和浏览器跨域设置。' : error.message; }
    finally { clearTimeout(timer); stitchController = null; $('#stitch-run').disabled = false; }
  };
  $('#stitch-apply').onclick = () => {
    if (!stitchPlan) return;
    if (stitchPlan.sourceId!==state.right?.id || stitchPlan.workspace!==workspaceMode || stitchPlan.scope!==JSON.stringify(stitchItems().map(t=>t.key)) || stitchPlan.mode !== $('#stitch-mode').value || PresetAIStitch.signature(state.left, workspaceMode==='regex'?state.regexTray:state.tray) !== stitchPlan.inputSignature) return toast('勾选、缝合方式或预设已变动，请重新生成方案。', true);
    if (transact('已应用 AI 缝合方案', () => { state.left = C.clone(stitchPlan.left);
      if(workspaceMode==='regex'){
        const moved=new Set(stitchPlan.rows.map(r=>r.regexKey));
        state.regexTray=state.regexTray.filter(t=>!moved.has(t.key));
        state.regexChecked=state.regexChecked.filter(k=>!moved.has(k));
        if(moved.has(state.regexSelected))state.regexSelected=null;
        return;
      }
      state.tray = C.clone(stitchPlan.tray); state.selected = null; clearView('left'); })) { $('#ai-stitch-dialog').close(); toast('AI 缝合已应用，整次操作可以撤销'); }
  };
  $('#ai-stitch-dialog').addEventListener('close', () => stitchController?.abort());
  $('#ai-stitch-dialog').addEventListener('cancel', () => stitchController?.abort());
  $('#stitch-instruction').oninput=()=>{stitchPlan=null;$('#stitch-apply').disabled=true;};
  $('#stitch-mode').onchange = () => { stitchController?.abort(); stitchPlan = null; $('#stitch-results').innerHTML = ''; $('#stitch-apply').disabled = true; $('#stitch-status').textContent = '缝合方式已切换，重新生成方案。'; };
  $('#demo').onclick = loadDemo;
  $('#open-recipe').onclick = () => { drawRecipe(); $('#recipe-dialog').showModal(); };
  $('#save-recipe').onclick = () => {
    try {
      const recipe = R.create(state.left);
      if (!recipe.operations.length) return;
      if (transact('已保存缝合记录', () => { state.recipe = recipe; })) {
        download(recipe, `${state.left.name}-缝合记录.json`); drawRecipe(); toast('缝合记录已保存，导入新版目标时会自动套用');
      }
    } catch (error) { toast(error.message, true); }
  };
  $('#load-recipe').onclick = () => $('#recipe-file').click();
  $('#auto-replay').onchange = event => transact('已调整新版自动缝合', () => { state.autoReplay = event.target.checked; });
  $('#recipe-file').onchange = async event => {
    const file = event.target.files[0]; event.target.value = ''; if (!file) return;
    try {
      const recipe = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); R.validate(recipe);
      if (transact('已载入缝合记录', () => { state.recipe = recipe; })) { drawRecipe(); toast('缝合记录已载入'); }
    } catch (error) { toast(error.message, true); }
  };
  $('#apply-recipe').onclick = () => { if (state.recipe && state.left) openReplay(state.left, state.recipe); };
  $('#replay-list').onchange = event => {
    const element = event.target;
    if (element.dataset.replayChoice) replay.choices[element.dataset.replayChoice] = element.value;
    if (element.dataset.replayTarget) replay.choices[`target:${element.dataset.replayTarget}`] = element.value;
    if (element.dataset.replaySource) replay.choices[`source:${element.dataset.replaySource}`] = element.value;
    drawReplay();
  };
  $('#commit-replay').onclick = () => { if (replay && applyReplay(replay.plan, replay.target)) { $('#replay-dialog').close(); toast('缝合记录已应用，点撤销可恢复整次操作'); } };
  $('#help-guide').onclick = openGuide;
  const appearanceFields = () => { $('#appearance-expand-field').hidden = $('#appearance-list').value !== 'groups'; };
  $('#appearance-open').onclick = () => {
    $('#appearance-title').value = preferences.title;
    $('#appearance-list').value = preferences.listMode; $('#appearance-expand').value = preferences.expandMode;
    appearanceFields(); $('#appearance-dialog').showModal();
  };
  $('#appearance-list').onchange = appearanceFields;
  all('[data-title-default]').forEach(button => { button.onclick = () => { $('#appearance-title').value = button.dataset.titleDefault; }; });
  $('#appearance-form').onsubmit = async event => {
    event.preventDefault();
    const title = $('#appearance-title').value.trim();
    if (!title) { $('#appearance-title').focus(); return; }
    const next = { title, listMode: $('#appearance-list').value, expandMode: $('#appearance-expand').value };
    try {
      await PresetDraft.writePreferences(next);
      preferences = next; $('h1').textContent = title;
      for (const side of ['left', 'right']) {
        clearView(side);
        if (next.expandMode === 'single' && expandedGroups[side].size > 1) expandedGroups[side] = new Set([...expandedGroups[side]].slice(-1));
      }
      render(); $('#appearance-dialog').close(); toast('界面设置已保存');
    } catch { toast('界面设置保存失败，请重试。', true); }
  };
  $('#help').onclick = () => {
    const collapsed = $('#help').getAttribute('aria-expanded') === 'true';
    const region = $('#intro-area'), cluster = $('.save-cluster'), toolbar = $('.toolbar');
    const toolbarHeight = toolbar.getBoundingClientRect().height;
    if (collapsed) {
      const height = $('.intro').getBoundingClientRect().height;
      $('.view-tools').append(cluster);
      document.body.classList.add('header-collapsed');
      document.body.style.setProperty('--intro-space', `${Math.max(0, height - (toolbar.getBoundingClientRect().height - toolbarHeight))}px`);
    } else {
      $('.intro').append(cluster);
      document.body.classList.remove('header-collapsed');
    }
    region.inert = collapsed;
    $('#help').setAttribute('aria-expanded', String(!collapsed));
    $('#help').setAttribute('aria-label', collapsed ? '展开上方区域' : '折叠上方区域');
    $('#help').title = collapsed ? '展开上方区域' : '折叠上方区域';
  };
  $('#save-project').onclick = () => { download({ format: 'st-preset-assembly', version: 1, state, densities }, '预设拼装工程.json'); toast('工程已导出，包含两边预设和临时箱'); };
  $('#open-project').onclick = () => $('#project-file').click();
  $('#project-file').onchange = async event => {
    const file = event.target.files[0]; event.target.value = ''; if (!file) return;
    try {
      const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
      if (data.format !== 'st-preset-assembly' || data.version !== 1) throw Error('请选择“保存工程”生成的工程 JSON。');
      checkState(data.state);
      if ((state.left || state.right || state.tray.length) && !await ask('打开工程', '当前内容将换成工程里的预设和临时箱。可以撤销恢复。', '打开')) return;
      transact('已打开工程', () => { state = C.clone(data.state); restoreDensity(data); queries = { left: '', right: '' }; all('[data-search]').forEach(el => { el.value = ''; }); });
      if(selected())showMatches(true);
      toast('工程已恢复');
    } catch (error) { toast(error.message, true); }
  };
  $('#editor-form').onsubmit = commitEditor;
  $('#regex-form').onsubmit = event => {
    event.preventDefault();
    try {
      const form = event.currentTarget, script = C.clone(regexEditing.script);
      script.scriptName = form.elements.scriptName.value.trim(); script.findRegex = form.elements.findRegex.value;
      script.replaceString = form.elements.replaceString.value;
      if ((script.disabled !== true) !== form.elements.enabled.checked) script.disabled = !form.elements.enabled.checked;
      X.validate(script);
      const { side, key } = regexEditing;
      if (transact('已保存正则', () => {
        if (side === 'tray') regexFind(side, key).script = script;
        else if (key) X.update(state[side], key, script);
        else X.add(state[side], script);
      })) $('#regex-editor').close();
    } catch (error) { toast(error.message, true); }
  };
  $('#regex-apply-raw').onclick = () => {
    try { const script = JSON.parse($('#regex-raw').value); X.validate(script); regexEditing.script = script; fillRegexEditor(); toast('JSON 已应用，点击保存正则提交'); }
    catch (error) { toast(error.message, true); }
  };
  getField('content').oninput = () => { $('#editor-chars').textContent = `${getField('content').value.length.toLocaleString()} 字符`; };
  $('#editor-form').addEventListener('input', event => { if (event.target !== $('#raw-entry')) syncRawFromForm(); });
  $('#apply-raw').onclick = () => {
    try {
      const p = JSON.parse($('#raw-entry').value);
      C.validate({ prompts: [p] });
      if (p.identifier !== editing.prompt.identifier) throw Error('条目编号用于排序引用，请保留当前 identifier。');
      if (Boolean(p.marker) !== Boolean(editing.prompt.marker)) throw Error('酒馆占位类型保留原值。');
      editing.prompt = p; editing.type = getField('category').value; fillEditor();
      toast('JSON 已应用，点击“保存条目”提交');
    } catch (error) { toast(error.message, true); }
  };
  $('#delete-entry').onclick = () => { const { side, key } = editing; $('#editor').close(); stageEntry(side, key); };
  $('#compare-target').onchange = updateCompare;
  $('#insert-after').onclick = () => { const key = $('#compare-target').value; const index = state.left.items.findIndex(i => i.key === key); $('#compare').close(); state.selected = comparing; insertAt(index + 1); };
  $('#replace-entry').onclick = async () => {
    const targetKey = $('#compare-target').value;
    const target = findItem('left', targetKey), source = findItem('tray', comparing);
    if (!target || !source) return;
    if (!await ask('替换目标条目', `用「${source.prompt.name}」替换「${target.prompt.name}」。原条目移入临时箱，目标位置保持不变。`, '替换')) return;
    const adapted = prepareFormat([comparing], { replaceKey: targetKey });
    if (transact('已替换条目，原条目保留在临时箱', () => { if (adapted) applyFormatState(adapted); else C.replace(state, comparing, targetKey); state.selected = null; })) { $('#compare').close(); toast('已替换，原条目已保留在临时箱'); }
  };
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey)) return;
    const typing = event.target.matches('input,textarea,select') || event.target.isContentEditable;
    if (event.key.toLowerCase() === 's') { event.preventDefault(); if (!document.querySelector('dialog[open]')) exportPreset('left'); return; }
    if (typing || document.querySelector('dialog[open]')) return;
    if (event.key.toLowerCase() === 'z') { event.preventDefault(); history(event.shiftKey ? 'redo' : 'undo'); }
    if (event.key.toLowerCase() === 'y') { event.preventDefault(); history('redo'); }
  });
  window.addEventListener('beforeunload', event => { if (saveTimer || savePending || saveFailed) { event.preventDefault(); event.returnValue = ''; } });
  try {
    let saved = await PresetDraft.read();
    if (!saved && localStorage.getItem(STORAGE)) {
      saved = JSON.parse(localStorage.getItem(STORAGE));
      checkState(saved.state); await PresetDraft.write(saved); localStorage.removeItem(STORAGE);
    }
    if (saved?.version === 1) { checkState(saved.state); state = saved.state; restoreDensity(saved); restored = true; }
  } catch { toast('上次草稿格式有误。请打开已保存的工程继续。', true); }
  try {
    const saved = await PresetDraft.readConnections();
    if (saved) {
      if (!Array.isArray(saved.profiles) || !saved.profiles.every(profile => ['id', 'name', 'url', 'key', 'model'].every(field => typeof profile[field] === 'string'))) throw Error('format');
      connections = saved;
    }
    refreshConnections();
    const current = connections.profiles.find(profile => profile.id === connections.selected);
    fillConnection(current || { url: state.semanticSettings?.endpoint || '', model: state.semanticSettings?.model || '' });
  } catch { toast('AI 连接配置读取失败，编辑内容已保留。', true); }
  try {
    const saved = await PresetDraft.readPreferences();
    if (saved) {
      if (typeof saved.title === 'string' && saved.title.trim()) preferences.title = saved.title.trim().slice(0, 80);
      if (['groups', 'directory', 'flat'].includes(saved.listMode)) preferences.listMode = saved.listMode;
      if (['single', 'multiple'].includes(saved.expandMode)) preferences.expandMode = saved.expandMode;
    }
  } catch { toast('界面设置读取失败，请在左上角重新设置。', true); }
  $('h1').textContent = preferences.title;
  setupReforge({getState:()=>state, $, escape, icon, ask, download, transact, currentConnection, openAISettings, chooseConnection, refreshConnections, toast,
    syncTray(keys) { state.checked=keys; render(); persist(); }
  });
  X.check(state); hydrateIcons(); render();
  document.body.dataset.ready = 'true';
  if (restored) {
    if(selected())showMatches(true);
    $('#activity').textContent = '已恢复上次草稿'; $('#save-status').textContent = '已恢复本地草稿';
  }
})();
