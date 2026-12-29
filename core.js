(function (root) {
  'use strict';
  const S = typeof module !== 'undefined' && module.exports ? require('./structure.js') : root.PresetStructure;
  const clone = value => JSON.parse(JSON.stringify(value));
  const uid = () => globalThis.crypto?.randomUUID?.() || `p-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const builtin = new Set(['main', 'nsfw', 'jailbreak', 'chatHistory', 'dialogueExamples', 'worldInfoBefore', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription', 'enhanceDefinitions']);
  function category(prompt) {
    return S.describe({ prompt }).category;
  }
  function validate(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.prompts)) throw Error('请选择含 prompts 列表的酒馆 Chat Completion 预设 JSON。');
    const ids = new Set();
    for (const p of raw.prompts) {
      if (!p || typeof p !== 'object' || typeof p.identifier !== 'string' || !p.identifier) throw Error('有条目缺少 identifier，请修正文件后导入。');
      if (ids.has(p.identifier)) throw Error(`条目编号重复：${p.identifier}。请修正后导入。`);
      ids.add(p.identifier);
      if (p.content != null && typeof p.content !== 'string') throw Error(`「${p.name || p.identifier}」的正文需要是文本。`);
    }
    if (raw.prompt_order !== undefined && !Array.isArray(raw.prompt_order)) throw Error('prompt_order 需要是列表。');
    const profiles = new Set();
    for (const profile of raw.prompt_order || []) {
      if (!profile || !Array.isArray(profile.order) || !['string', 'number'].includes(typeof profile.character_id)) throw Error('预设的排序方案格式有误。');
      if (profiles.has(String(profile.character_id))) throw Error('排序方案的 character_id 重复。');
      profiles.add(String(profile.character_id));
      const ordered = new Set();
      for (const entry of profile.order) {
        if (!entry || typeof entry.identifier !== 'string') throw Error('排序列表里有条目缺少 identifier。');
        if (ordered.has(entry.identifier)) throw Error(`排序列表重复引用：${entry.identifier}。请修正后导入。`);
        ordered.add(entry.identifier);
      }
    }
  }
  function importPreset(raw, name) {
    validate(raw);
    const doc = { id: uid(), name: name.replace(/\.json$/i, ''), raw: clone(raw), profile: 0, items: [] };
    if (!doc.raw.prompt_order?.length) doc.raw.prompt_order = [{ character_id: 100001, order: doc.raw.prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled !== false })) }];
    const preferred = doc.raw.prompt_order.findIndex(p => String(p.character_id) === '100001');
    doc.profile = preferred < 0 ? 0 : preferred;
    doc.baseline = clone(doc.raw);
    loadProfile(doc);
    return doc;
  }
  function loadProfile(doc) {
    const map = new Map(doc.raw.prompts.map(p => [p.identifier, p]));
    const profile = doc.raw.prompt_order[doc.profile];
    doc.items = profile.order.map(meta => {
      const prompt = map.get(meta.identifier);
      map.delete(meta.identifier);
      return { key: uid(), prompt: clone(prompt || { identifier: meta.identifier, name: meta.identifier, marker: true }), meta: clone(meta), listed: true, missing: !prompt };
    });
    for (const prompt of map.values()) doc.items.push({ key: uid(), prompt: clone(prompt), meta: { identifier: prompt.identifier, enabled: false }, listed: false, missing: false });
    S.annotate(doc);
  }
  function serialize(doc) {
    const raw = clone(doc.raw);
    raw.prompts = doc.items.filter(i => !i.missing).map(i => clone(i.prompt));
    raw.prompt_order[doc.profile].order = doc.items.filter(i => i.listed).map(i => ({ ...clone(i.meta), identifier: i.prompt.identifier }));
    validate(raw);
    return raw;
  }
  function validateDocument(doc) {
    validate({ ...doc.raw, prompts: doc.items.filter(item => !item.missing).map(item => item.prompt), prompt_order: doc.raw.prompt_order.map((profile, index) => index === doc.profile ? { ...profile, order: doc.items.filter(item => item.listed).map(item => item.meta) } : profile) });
  }
  function switchProfile(doc, index) {
    if (!Number.isInteger(index) || !doc.raw.prompt_order[index]) throw Error('找不到这个排序方案。');
    const attributes = new Map(doc.items.map(item => [item.prompt.identifier, Object.fromEntries(['type', 'sourceContext', 'semantic', 'material', 'stitchId', 'adaptation'].filter(key => Object.hasOwn(item, key)).map(key => [key, clone(item[key])]))]));
    doc.raw = serialize(doc);
    doc.profile = index;
    loadProfile(doc);
    doc.items.forEach(item => Object.assign(item, attributes.get(item.prompt.identifier) || {}));
  }
  function move(doc, key, index) {
    delete doc.sourceLayout;
    const from = doc.items.findIndex(i => i.key === key);
    if (from < 0) throw Error('找不到要移动的条目。');
    const [item] = doc.items.splice(from, 1);
    item.listed = true;
    doc.items.splice(Math.max(0, Math.min(index, doc.items.length)), 0, item);
  }
  function add(doc, prompt, afterKey = null, destination = null) {
    delete doc.sourceLayout;
    const previous = afterKey === null ? doc.items.length - 1 : doc.items.findIndex(item => item.key === afterKey);
    if (afterKey !== null && previous < 0) throw Error('原条目已变化，请重新选择新建位置。');
    const index = destination?.index??previous+1, group = destination||S.groupAt(doc, index);
    const item = { key: uid(), prompt: clone(prompt), meta: { identifier: prompt.identifier, enabled: true }, listed: true, missing: false };
    doc.items.splice(index, 0, item);
    if (group) S.attachGroup(doc, item, group);
    S.annotate(doc);
    return item;
  }
  function bindAdaptation(doc, item, attach) {
    const binding = item.adaptation?.binding;
    if (!binding || binding.docId !== doc.id) return;
    const reader = doc.items.find(entry => entry.prompt.identifier === binding.readerId);
    if (!reader) { if (attach) throw Error('变量读取条目已变化，请重新适配。'); return; }
    if (!attach) { reader.prompt.content = reader.prompt.content.replace('\n' + binding.call, '').replace(binding.call, ''); return; }
    if (reader.prompt.content.includes(binding.call)) return;
    const anchor = binding.anchors.find(anchor => reader.prompt.content.includes(anchor));
    if (!anchor) throw Error('变量读取位置已变化，请重新适配。');
    const at = reader.prompt.content.lastIndexOf(anchor) + anchor.length;
    reader.prompt.content = reader.prompt.content.slice(0, at) + '\n' + binding.call + reader.prompt.content.slice(at);
  }
  function sourceLayout(doc,regions=S.regions(doc)){
    const groups=regions.filter(g=>g.indices.length).sort((a,b)=>a.indices[0]-b.indices[0]);
    const native=groups.filter(g=>g.schema.type!=='section');
    const ordered=native.length?native:groups;
    const labels=ordered.map(g=>g.label), entries=new Map();
    ordered.forEach((group,rank)=>{
      group.indices.forEach(index=>{
        const item=doc.items[index];
        if(!entries.has(item.prompt.identifier)||entries.get(item.prompt.identifier).size>group.indices.length)
          entries.set(item.prompt.identifier,{rank,index,size:group.indices.length});
      });
    });
    return {labels,entries:Object.fromEntries(entries)};
  }
  function stage(state, side, key) {
    const doc = state[side];
    const regions = S.annotate(doc);
    const index = doc.items.findIndex(i => i.key === key);
    if (index < 0 || doc.items[index].missing) throw Error('这个条目没有正文定义，保留在原预设中。');
    if(side==='right'&&!doc.sourceLayout?.[doc.profile]){
      doc.sourceLayout ||= {};
      doc.sourceLayout[doc.profile]=sourceLayout(doc,regions);
    }
    const neighbors = { before: doc.items.slice(0, index).map(i => i.prompt.identifier).reverse(), after: doc.items.slice(index + 1).map(i => i.prompt.identifier) };
    doc.raw.prompt_order[doc.profile].order = doc.items.filter(item => item.listed).map(item => ({ ...clone(item.meta), identifier: item.prompt.identifier }));
    const [item] = doc.items.splice(index, 1);
    bindAdaptation(doc, item, false);
    const references = doc.raw.prompt_order.map((p, profile) => ({ profile, index: p.order.findIndex(e => e.identifier === item.prompt.identifier), entry: clone(p.order.find(e => e.identifier === item.prompt.identifier) || null) }));
    for (const p of doc.raw.prompt_order) p.order = p.order.filter(e => e.identifier !== item.prompt.identifier);
    doc.raw.prompts = doc.raw.prompts.filter(p => p.identifier !== item.prompt.identifier);
    const staged = { ...clone(item), origin: { docId: doc.id, side, name: doc.name, profile: doc.profile, index, neighbors, references, prompt: clone(item.prompt) } };
    if(side==='right'){
      const layout=doc.sourceLayout[doc.profile],loc=layout.entries[item.prompt.identifier];
      if(loc&&Number.isInteger(loc.rank)){
        staged.origin.layout={labels:layout.labels,rank:loc.rank,index:loc.index};
        staged.origin.groupLabel=layout.labels[loc.rank];
      }
    }
    state.tray.push(staged);
    return staged;
  }
  function collision(doc, item) {
    return doc.items.find(i => i.prompt.identifier === item.prompt.identifier);
  }
  function insert(state, key, side, index, restore = false, destination = null) {
    if(side==='right')delete state.right.sourceLayout;
    const doc = state[side];
    if (!doc) throw Error('请先导入预设。');
    const trayIndex = state.tray.findIndex(i => i.key === key);
    if (trayIndex < 0) throw Error('临时箱里没有这个条目。');
    const source = state.tray[trayIndex];
    if (restore && source.origin?.docId === doc.id && Number.isInteger(source.origin.profile) && doc.profile !== source.origin.profile) switchProfile(doc, source.origin.profile);
    const existing = collision(doc, source);
    if (existing && (source.prompt.marker || builtin.has(source.prompt.identifier))) throw Error('预设里已有同一酒馆内置条目。请在内容对照中选择替换。');
    const item = clone(source);
    delete item.origin;
    if (source.origin?.docId !== doc.id) item.sourceContext = clone(source.sourceContext || source.context || []);
    if (source.origin?.docId !== doc.id && !item.material) item.material = { name: source.origin?.name || '', prompt: clone(source.origin?.prompt || source.prompt) };
    item.listed = restore && source.origin?.docId === doc.id && source.origin.profile === doc.profile ? source.listed : true;
    if (existing) {
      item.prompt.identifier = uid();
      item.meta.identifier = item.prompt.identifier;
    }
    const targetGroup = restore ? null : destination || S.groupAt(doc, index);
    doc.items.splice(Math.max(0, Math.min(index, doc.items.length)), 0, item);
    bindAdaptation(doc, item, true);
    if (targetGroup) S.attachGroup(doc, item, targetGroup);
    else S.annotate(doc);
    if (source.origin?.docId === doc.id) {
      for (const ref of source.origin.references) {
        if (ref.profile === doc.profile || ref.index < 0 || !doc.raw.prompt_order[ref.profile]) continue;
        const order = doc.raw.prompt_order[ref.profile].order;
        if (!order.some(e => e.identifier === item.prompt.identifier)) order.splice(Math.min(ref.index, order.length), 0, clone(ref.entry));
      }
    }
    state.tray.splice(trayIndex, 1);
    return item;
  }
  function replace(state, key, targetKey) {
    const source = state.tray.find(i => i.key === key);
    const target = state.left?.items.find(i => i.key === targetKey);
    if (!source || !target || target.missing) throw Error('请选择要替换的条目。');
    if (source.prompt.marker !== target.prompt.marker && (source.prompt.marker || target.prompt.marker)) throw Error('酒馆占位条目只能与同一占位条目替换。');
    if (source.prompt.marker && source.prompt.identifier !== target.prompt.identifier) throw Error('请选择同一酒馆占位条目。');
    const incoming = clone(source.prompt);
    incoming.identifier = target.prompt.identifier;
    const old = clone(target);
    bindAdaptation(state.left, target, false);
    old.key = uid();
    old.origin = { docId: state.left.id, side: 'left', name: state.left.name, index: state.left.items.indexOf(target), references: [] };
    target.prompt = incoming;
    target.material = clone(source.material || { name: source.origin?.name || '', prompt: source.origin?.prompt || source.prompt });
    if (source.adaptation) target.adaptation = clone(source.adaptation);
    else delete target.adaptation;
    if (source.type) target.type = source.type;
    else delete target.type;
    target.meta = { ...clone(source.meta), identifier: target.prompt.identifier };
    target.listed = true;
    state.tray = state.tray.filter(i => i.key !== key);
    state.tray.push(old);
    bindAdaptation(state.left, target, true);
    return target;
  }
  function matches(doc, item) {
    if (!doc || !item) return [];
    S.annotate(doc);
    const info = S.describe(item), type = info.category;
    const regions = S.regionCandidates(doc, item);
    const normalized = s => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    return doc.items.flatMap((target, index) => {
      if (target.missing) return [];
      const exact = Boolean(item.prompt.content?.trim()) && target.prompt.content?.trim() === item.prompt.content.trim();
      const sameName = normalized(target.prompt.name) === normalized(item.prompt.name);
      const targetInfo = S.describe(target);
      const sameType = type !== '其他' && type !== '酒馆占位' && targetInfo.category === type;
      const sameId = target.prompt.identifier === item.prompt.identifier;
      const tag = info.tags.find(t => targetInfo.tags.some(other => t.key === other.key));
      const conflict = info.tags.some(t => t.category !== '其他') && targetInfo.tags.some(t => t.category !== '其他') && type !== targetInfo.category || info.tags.length && targetInfo.tags.length && !tag && type === '其他' && targetInfo.category === '其他';
      const region = regions.find(g => g.indices.includes(index));
      const score = sameId ? 100 : conflict ? 0 : exact ? 90 : tag ? 80 : region ? 70 : sameType ? 10 : sameName ? 2 : 0;
      return score ? [{ key: target.key, index, score, reason: sameId ? '同一编号' : exact ? '正文相同' : tag ? `标签相同 · ${tag.label}` : region ? region.reason : sameType ? `同类 · ${type}` : '名称辅助' }] : [];
    }).sort((a, b) => b.score - a.score || a.index - b.index);
  }
  function suggestInsertion(doc, item, ordered) {
    if (!doc || !item) throw Error('请选择临时条目并导入目标预设。');
    const sameDoc = item.origin?.docId === doc.id && item.origin.profile === doc.profile;
    if (sameDoc) {
      const byId = new Map(doc.items.map((entry, index) => [entry.prompt.identifier, index]));
      const next = item.origin?.neighbors?.after.find(id => byId.has(id));
      const previous = item.origin?.neighbors?.before.find(id => byId.has(id));
      return { index: next ? byId.get(next) : previous ? byId.get(previous) + 1 : Math.min(item.origin.index, doc.items.length), restore: true, reason: '原位置' };
    }
    ordered ||= matches(doc, item);
    const strongest = ordered[0];
    if (!sameDoc && strongest?.score >= 90) {
      const tied = ordered.filter(m => m.score === strongest.score);
      if (tied.length === 1) return { index: strongest.index + 1, restore: false, reason: strongest.reason };
      return { index: null, restore: false, reason: '有多个相同条目，请选择插入位置' };
    }
    const regions = S.regionCandidates(doc, item);
    const best = regions[0];
    if (best && !regions.some(g => g.score === best.score && g.index !== best.index)) {
      const within=ordered.filter(m=>best.indices.includes(m.index)&&m.index<best.index);
      const sameTag=within.filter(m=>m.score===80&&!S.tags(doc.items[m.index].prompt).some(t=>['start','end','close'].includes(t.kind)&&t.weight>=75));
      const pick=sameTag.length===1?sameTag[0]:null;
      return { index:pick?pick.index+1:best.index, restore:false, reason:pick?.reason||best.reason, group:best };
    }
    if(strongest?.score===80&&ordered[1]?.score!==80&&!regions.length)
      return {index:strongest.index+1,restore:false,reason:strongest.reason};
    if (S.describe(item).basis === '名称辅助' || S.describe(item).basis === '待识别') return { index: null, restore: false, reason: '需要分析正文或手动选择插入位置' };
    if (ordered.length === 1) return { index: strongest.index + 1, restore: false, reason: strongest.reason };
    if (ordered.length > 1) return { index: null, restore: false, reason: '有多个相关条目，请选择插入位置' };
    return { index: doc.items.length, restore: false, reason: '追加到末尾' };
  }
  function insertionHints(doc,item){
    if(!doc||!item)return [];
    const own=item.origin?.docId===doc.id&&item.origin.profile===doc.profile;
    if(own){
      const at=suggestInsertion(doc,item).index,index=Math.max(0,at-1),anchor=doc.items[index];
      return anchor?[{key:anchor.key,index,original:true,reason:at?'原位置在此条之后':'原位置在此条之前'}]:[];
    }
    if(S.semanticValid(item)&&item.semantic.targetId===doc.id&&item.semantic.confidence<S.autoConfidence)return [];
    const ordered=matches(doc,item);
    const regions=S.regionCandidates(doc,item);
    const best=regions.filter(g=>g.score>=100&&g.score===regions[0].score&&g.indices.length);
    const hints=new Map();
    const include=(index,reason)=>{
      const anchor=doc.items[index];
      if(anchor&&!anchor.missing&&!hints.has(index))hints.set(index,{key:anchor.key,index,reason});
    };
    for(const m of ordered){
      if(m.score>=90){include(m.index,m.reason);continue;}
      if(best.length&&!best.some(g=>g.indices.includes(m.index)&&m.index<g.index))continue;
      if(m.score===80||(!best.length&&m.score===10&&ordered[0].score===10)){
        const boundary=S.tags(doc.items[m.index].prompt).some(t=>t.kind==='start'||t.kind==='end');
        if(!boundary)include(m.index,m.reason);
      }
    }
    for(const g of best)if(!g.indices.some(index=>hints.has(index)))include(g.index-1,g.reason);
    return [...hints.values()].sort((a,b)=>a.index-b.index);
  }
  const api = { sourceLayout, clone, uid, builtin, category, describe: S.describe, regions: S.regions, annotate: S.annotate, attachGroup: S.attachGroup, bindAdaptation, tags: S.tags, validate, validateDocument, importPreset, serialize, switchProfile, move, add, stage, insert, replace, matches, suggestInsertion, insertionHints, collision };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PresetCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
