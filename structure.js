(function (root) {
  'use strict';
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}\uFE0E\uFE0F\u200D]/gu, '');
  function family(label) {
    const key = normalize(label);
    return [
      ['style', /^(writingstyle|文风设定|文风指导|文风)$/],
      ['guidance', /^(writingrequirements|写作指导|写作要求)$/],
      ['thinking', /^(thinking|reasoning|cot|思维链|预设思维|思考规则)$/],
      ['characters', /^(人物活化|角色塑造|人物塑造)$/],
      ['world', /^(预设信息|背景信息|背景设定|世界设定|worldcontext)$/],
      ['intimacy', /^(nsfw|nsfwcontext|涩涩指导|爱欲指南)$/],
      ['head', /^(预设头部|顶部)$/], ['tail', /^(预设尾部|底部)$/],
      ['output', /^(状态栏正文|装饰组件|输出格式)$/]
    ].find(([, pattern]) => pattern.test(key))?.[0] || key;
  }
  const rules = [
    ['文风', /writingstyle|prose|literarystyle|文风|文笔|写作风格|叙事风格/],
    ['思维链', /thinking|reasoning|chainofthought|^think$|^cot$|思维链|预设思维|思考规则|推理流程/],
    ['格式', /output|format|statusbar|newspaper|状态栏|格式|排版|字数|人称/],
    ['约束', /forbidden|constraint|restriction|writingrequirements|rule|写作指导|规范|禁词|限制|约束|禁止/],
    ['角色', /character|persona|roleplay|worldcontext|角色|人物|人设|背景设定/],
    ['剧情', /story|plot|narrative|剧情|情节|故事|伏笔/],
    ['系统', /system|engineconfiguration|engineruntime|semanticfidelity|crossmodal|系统|主提示|越狱|jailbreak/]
  ];
  const labelType = label => rules.find(([, re]) => re.test(normalize(label)))?.[0] || '其他';
  const generic = new Set(['div', 'span', 'p', 'br', 'section', 'content', 'summary', 'details', 'li', 'ul', 'strong', 'h1', 'h2', 'h3', 'h4', 'branch']);
  const cache = new WeakMap();
  function tags(prompt) {
    const content = String(prompt.content || ''), declared = JSON.stringify(prompt.tags || []);
    const old = cache.get(prompt);
    if (old?.content === content && old.declared === declared) return old.tags;
    const result = [];
    const add = (label, kind, weight, position = 0) => {
      const key = normalize(label);
      if (!key || generic.has(key)) return;
      if (!result.some(t => t.key === key && t.kind === kind)) result.push({ key, label: label.trim(), kind, weight, position, category: labelType(label) });
    };
    for (const label of Array.isArray(prompt.tags) ? prompt.tags : typeof prompt.tags === 'string' ? [prompt.tags] : []) if (typeof label === 'string') add(label, 'declared', 110);
    for (const match of content.matchAll(/<!--\s*(START|END)\s*:\s*([^<>]+?)\s*-->/gi)) add(match[2], match[1].toLowerCase(), 100, match.index);
    for (const match of content.matchAll(/^\s*#{1,6}\s+([^\n:：]{1,90})(?:[:：]|$)/gm)) {
      const key = normalize(match[1]);
      const field = /[:：]$/.test(match[0]) || /^(writingstyle|writingrequirements|thinking|reasoning|文风|写作风格|思考规则|输出格式|角色设定|约束规则)$/.test(key);
      add(match[1], 'heading', field ? 85 : 30, match.index);
    }
    for (const match of content.matchAll(/^\s*[\[［【]([^\n\]］】]{1,90})[\]］】]\s*[:：]?\s*$/gm)) add(match[1], 'heading', 85, match.index);
    for (const match of content.matchAll(/^\s*:::([\p{L}_][\p{L}\p{N}_:.-]*)/gmu)) add(match[1], 'wrapper', 75, match.index);
    for (const match of content.matchAll(/<(\/?)\s*([\p{L}_][\p{L}\p{N}_:.-]*)(?:\s[^<>]*?)?\s*\/?>/gu)) {
      const start = content.lastIndexOf('\n', match.index - 1) + 1;
      const prefix = content.slice(start, match.index).trim();
      const structural = !prefix || match.index === content.search(/\S/);
      add(match[2], structural ? match[1] ? 'close' : 'wrapper' : 'reference', structural ? 75 : 15, match.index);
    }
    result.sort((a, b) => b.weight - a.weight || a.position - b.position);
    cache.set(prompt, { content, declared, tags: result });
    return result;
  }
  function groupTable(doc,schema){
    const ext=doc.raw.extensions;
    if(schema.type==='toolkit')return ext.baibaiToolkit.presetPromptGroups.groups;
    return schema.wrapperKey?ext.entryGrouping[schema.wrapperKey]:ext.entryGrouping;
  }
  function groupData(doc,group){
    const s=group.schema,table=groupTable(doc,s);
    return s.type==='toolkit'?table.find(g=>g.id===s.groupId):table[s.entryIndex];
  }
  function removeGroup(doc,id){
    const group=regions(doc).find(g=>g.id===id);
    if(!group||!['members','toolkit'].includes(group.schema.type))throw Error('找不到可删除的分类');
    const table=groupTable(doc,group.schema),data=groupData(doc,group);
    if(group.schema.type==='toolkit'){
      const map=doc.raw.extensions.baibaiToolkit.presetPromptGroups.prompts||{};
      for(const record of Object.values(map))if(record?.groupId===data.id)delete record.groupId;
    }
    table.splice(table.indexOf(data),1);
    delete doc.sourceLayout;
    annotate(doc);
  }
  function moveEmpty(doc,id,beforeKey,nextEmptyId){
    const groups=regions(doc),group=groups.find(g=>g.id===id);
    if(!group||group.indices.length)throw Error('分类已变化，请重新选择');
    const data=groupData(doc,group),table=groupTable(doc,group.schema);
    const anchor=doc.items.find(t=>t.key===beforeKey);
    data.assemblyBefore=anchor?.prompt.identifier??null;
    const next=groups.find(g=>g.id===nextEmptyId)||groups.find(g=>g.schema.type!=='section'&&g.indices[0]===doc.items.indexOf(anchor));
    const nextData=next&&groupData(doc,next);
    table.splice(table.indexOf(data),1);
    table.splice(nextData?table.indexOf(nextData):table.length,0,data);
    if(group.schema.type==='toolkit')table.forEach((g,i)=>g.order=i);
    delete doc.sourceLayout;
  }
  function regions(doc) {
    if (!doc?.items) return [];
    const items = doc.items, result = [], ext = doc.raw.extensions || {};
    const add = (id, label, indices, schema, key = normalize(label)) => {
      if (!indices.length) {
        if (schema.type === 'toolkit' || schema.type === 'members') result.push({ id, label, key, category: labelType(label), indices: [], schema, index: items.length });
        return;
      }
      const end = Math.max(...indices), category = labelType(label);
      const closing = tags(items[end].prompt).some(t => (t.kind === 'end' || t.kind === 'close') && (t.key === key || category !== '其他' && t.category === category));
      result.push({ id, label, key, category, indices, schema, index: closing ? end : end + 1 });
      Object.defineProperty(result.at(-1),'prompts',{value:indices.map(i=>items[i].prompt)});
    };
    const toolkit = ext.baibaiToolkit?.presetPromptGroups;
    if (Array.isArray(toolkit?.groups)) for (const group of toolkit.groups) {
      const indices = items.flatMap((item, i) => item.listed && toolkit.prompts?.[item.prompt.identifier]?.groupId === group.id ? [i] : []);
      add(`toolkit:${group.id}`, group.name || group.id, indices, { type: 'toolkit', groupId: group.id });
    }
    if (!Array.isArray(toolkit?.groups) || !toolkit.groups.length) {
      const wrapperKey = Array.isArray(ext.entryGrouping) ? null : ['groups', 'entries', 'entryGroups', 'items'].find(key => Array.isArray(ext.entryGrouping?.[key]));
      const entries = wrapperKey ? ext.entryGrouping[wrapperKey] : Array.isArray(ext.entryGrouping) ? ext.entryGrouping : [];
      const assigned = new Set();
      entries.forEach((group, entryIndex) => {
        if (!group || typeof group !== 'object') return;
        const id = group.id || String(entryIndex), schema = { entryIndex, wrapperKey };
        if (Array.isArray(group.memberIdentifiers)) {
          const ids = new Set(group.memberIdentifiers.map(String));
          const indices = items.flatMap((item, index) => item.listed && ids.has(item.prompt.identifier) && !assigned.has(item.prompt.identifier) ? [index] : []);
          indices.forEach(i => assigned.add(items[i].prompt.identifier));
          add(`members:${id}`, group.name || id, indices, { ...schema, type: 'members' });
          return;
        }
        const a = items.findIndex(item => item.listed && item.prompt.identifier === group.startIdentifier), b = items.findIndex(item => item.listed && item.prompt.identifier === group.endIdentifier);
        if (a < 0 || b < 0) return;
        const exclusive = String(group.mode || 'inclusive').toLowerCase() === 'exclusive';
        const from = Math.min(a, b) + (exclusive ? 1 : 0), to = Math.max(a, b) - (exclusive ? 1 : 0);
        const indices = items.flatMap((item, i) => i >= from && i <= to && item.listed && !assigned.has(item.prompt.identifier) ? [i] : []);
        indices.forEach(i => assigned.add(items[i].prompt.identifier));
        add(`range:${id}`, group.name || id, indices, { ...schema, type: 'range', exclusive });
        if (exclusive && result.at(-1)?.id === `range:${id}`) result.at(-1).index = Math.max(a, b);
      });
    }
    const open = new Map();
    items.forEach((item, index) => {
      for (const token of tags(item.prompt).filter(t => t.kind === 'start' || t.kind === 'end').sort((a, b) => a.position - b.position)) {
        if (token.kind === 'start') { if (!open.has(token.key)) open.set(token.key, { index, label: token.label }); }
        else if (open.has(token.key)) {
          const start = open.get(token.key); open.delete(token.key);
          add(`section:${token.key}:${items[start.index].prompt.identifier}`, start.label, Array.from({ length: index - start.index + 1 }, (_, n) => start.index + n), { type: 'section' }, token.key);
        }
      }
    });
    if (!result.some(group => group.schema.type !== 'section' && !group.id.startsWith('members:assembly-'))) {
      const xml = new Map();
      items.forEach((item, index) => {
        if (!item.listed || item.missing) return;
        const text = item.prompt.content || '';
        for (const token of text.matchAll(/<(\/?)\s*([\p{L}_][^<>\n]*?)\s*>/gu)) {
          const label = token[2].trim(), key = normalize(label), pairKey = label.replace(/\s*:\s*/g, ':'), prefix = text.slice(text.lastIndexOf('\n', token.index - 1) + 1, token.index).trim();
          if (prefix || /[=]/.test(label) || generic.has(normalize(label.split(/[\s:]/)[0]))) continue;
          if (!token[1]) { const stack = xml.get(pairKey) || []; stack.push({ index, label }); xml.set(pairKey, stack); }
          else {
            const start = xml.get(pairKey)?.pop();
            if (!start || start.index === index) continue;
            const indices = Array.from({ length: index - start.index + 1 }, (_, n) => start.index + n);
            add(`xml:${key}:${items[start.index].prompt.identifier}`, start.label, indices, { type: 'section', syntax: 'xml', startIdentifier: items[start.index].prompt.identifier, endIdentifier: item.prompt.identifier }, key);
            const group = result.at(-1);
            if (group.category === '其他') {
              const votes = {};
              for (const i of indices) for (const category of new Set(tags(items[i].prompt).filter(t => t.weight >= 75 && !['close', 'end'].includes(t.kind) && t.category !== '其他').map(t => t.category))) votes[category] = (votes[category] || 0) + 1;
              const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]);
              if (ranked.length && (!ranked[1] || ranked[0][1] > ranked[1][1])) group.category = ranked[0][0];
            }
          }
        }
      });
    }
    for(const group of result)if(!group.indices.length){
      const data=groupData(doc,group);
      const at=items.findIndex(t=>t.prompt.identifier===data.assemblyBefore);
      group.index=at>=0?at:data.assemblyBefore===null?items.length:result.find(g=>g.indices.length&&family(g.label)==='tail')?.indices[0]??items.length;
    }
    return result.filter((group, index) => group.schema.syntax !== 'xml' || !result.slice(0, index).some(other => other.schema.syntax === 'xml' && other.category === group.category && other.indices.length === group.indices.length && other.indices[0] === group.indices[0]));
  }
  function annotate(doc) {
    const groups = regions(doc);
    doc.items.forEach((item, index) => {
      const own = groups.filter(group => group.indices.includes(index)).map(({ id, label, key, category, schema }) => ({ id, label, key, category, schema }));
      item.context = own;
    });
    return groups;
  }
  const autoConfidence=.7;
  function semanticValid(item) {
    return item.semantic && item.semantic.content === String(item.prompt.content || '') && item.semantic.tags === JSON.stringify(item.prompt.tags || []);
  }
  function describe(item) {
    const prompt = item.prompt || item;
    if (prompt.marker) return { category: '酒馆占位', basis: '酒馆占位', tags: [] };
    const tokens = tags(prompt), structural = tokens.filter(t => t.weight >= 75);
    const chosen = structural.find(t => !['end', 'close'].includes(t.kind) && t.category !== '其他');
    if (item.type) return { category: item.type, basis: '手动设置', tags: structural };
    if (chosen) return { category: chosen.category, basis: `标签：${chosen.label}`, tags: structural };
    const context = item.context?.length ? item.context : item.sourceContext || [];
    const section = context.find(g => g.schema.type === 'section' && g.category !== '其他');
    if (section) return { category: section.category, basis: `标签区域：${section.label}`, tags: structural };
    if (semanticValid(item) && item.semantic.confidence >= autoConfidence) return { category: item.semantic.category, basis: `正文语义：${item.semantic.reason}`, tags: structural };
    const group = context.find(g => g.category !== '其他');
    if (group) return { category: group.category, basis: `${item.context?.length ? '分组' : '来源分组'}：${group.label}`, tags: structural };
    if (structural.length) return { category: '其他', basis: `标签：${structural[0].label}`, tags: structural };
    return { category: labelType(prompt.name), basis: labelType(prompt.name) === '其他' ? '待识别' : '名称辅助', tags: structural };
  }
  function regionCandidates(doc, item) {
    const info = describe(item), semantic = semanticValid(item) && item.semantic.confidence >= autoConfidence ? item.semantic : null;
    const keys = new Set(info.tags.map(t => t.key));
    const candidates = regions(doc).map(group => {
      const sourceGroup = [...(item.context || []), ...(item.sourceContext || [])].find(g => g.key === group.key || family(g.label) === family(group.label));
      const sameTag = keys.has(group.key) || group.indices.some(i => tags(doc.items[i].prompt).some(t => t.weight >= 75 && keys.has(t.key)));
      const semanticGroup = semantic && (semantic.groupId === group.id || normalize(semantic.groupLabel) === group.key);
      const module = info.tags.find(t => /^(writingstyle|writingrequirements|thinking|reasoning|cot|nsfwcontext|worldcontext|文风|思维链|思考规则)$/.test(t.key) && !['close', 'end'].includes(t.kind));
      const conflict = module && family(module.label) !== family(group.label) && ['style', 'guidance', 'thinking', 'characters', 'world', 'intimacy'].includes(family(group.label)) || !sourceGroup && info.tags.some(t => t.category !== '其他') && group.category !== '其他' && group.category !== info.category;
      const score = conflict ? 0 : sameTag && sourceGroup ? 140 : sameTag && semanticGroup ? 130 : sourceGroup ? 120 : semanticGroup ? 110 : sameTag ? 100 : info.basis !== '名称辅助' && group.category !== '其他' && group.category === info.category ? 50 : 0;
      return { ...group, score, reason: sameTag ? `标签对应「${group.label}」` : semanticGroup ? `正文语义对应「${group.label}」` : sourceGroup ? `原分组对应「${group.label}」` : `分类对应「${group.label}」` };
    }).filter(g => g.score > 0).sort((a, b) => b.score - a.score || (a.schema.type === 'section' ? -1 : 1) - (b.schema.type === 'section' ? -1 : 1));
    const distinct = [];
    for (const group of candidates) if (!distinct.some(g => g.index === group.index && g.category === group.category)) distinct.push(group);
    return distinct;
  }
  function attachGroup(doc, item, region) {
    if (!region) return;
    if (region.schema.type === 'section') region = regions(doc).find(g => g.schema.type !== 'section' && (g.key === region.key || g.category !== '其他' && g.category === region.category) && g.indices.some(i => region.indices.includes(i)));
    if (!region) return;
    if (region.schema.type === 'toolkit') {
      const data = doc.raw.extensions.baibaiToolkit.presetPromptGroups;
      data.prompts ||= {};
      data.prompts[item.prompt.identifier] = { ...(data.prompts[item.prompt.identifier] || {}), groupId: region.schema.groupId };
    } else if (region.schema.type === 'members' || region.schema.type === 'range') {
      const source = doc.raw.extensions.entryGrouping;
      const data = (region.schema.wrapperKey ? source[region.schema.wrapperKey] : source)[region.schema.entryIndex];
      if (region.schema.type === 'members') {
        for(const other of groupTable(doc,region.schema)){
          if(other!==data&&Array.isArray(other?.memberIdentifiers)&&other.memberIdentifiers.includes(item.prompt.identifier))
            other.memberIdentifiers=other.memberIdentifiers.filter(id=>id!==item.prompt.identifier);
        }
        if (!data.memberIdentifiers.includes(item.prompt.identifier)) data.memberIdentifiers.push(item.prompt.identifier);
      } else if (!region.schema.exclusive) {
        const a = doc.items.findIndex(i => i.prompt.identifier === data.startIdentifier), b = doc.items.findIndex(i => i.prompt.identifier === data.endIdentifier), index = doc.items.indexOf(item);
        if (index > Math.max(a, b)) data[a <= b ? 'endIdentifier' : 'startIdentifier'] = item.prompt.identifier;
        if (index < Math.min(a, b)) data[a <= b ? 'startIdentifier' : 'endIdentifier'] = item.prompt.identifier;
      }
    }
    annotate(doc);
  }
  function groupAt(doc, index) {
    const candidates = regions(doc).filter(g => g.schema.type !== 'section' && g.indices.length && index > Math.min(...g.indices) && index <= g.index);
    if (candidates.length) return candidates.length === 1 ? candidates[0] : null;
    const sections = regions(doc).filter(g => g.schema.type === 'section' && index > Math.min(...g.indices) && index <= g.index).sort((a, b) => a.indices.length - b.indices.length);
    return sections[0] && (!sections[1] || sections[0].indices.length < sections[1].indices.length) ? sections[0] : null;
  }
  const api = { normalize, family, labelType, tags, regions, annotate, describe, semanticValid, autoConfidence, regionCandidates, attachGroup, groupAt, moveEmpty, removeGroup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PresetStructure = api;
})(typeof window !== 'undefined' ? window : globalThis);
