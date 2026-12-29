(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const C = node ? require('./core.js') : root.PresetCore;
  const S = node ? require('./structure.js') : root.PresetStructure;
  function macros(text) {
    const result = [];
    for (let start = 0; start < text.length - 1; start++) {
      if (text.slice(start, start + 2) !== '{{') continue;
      let depth = 1, end = start + 2;
      for (; end < text.length - 1 && depth; end++) {
        if (text.slice(end, end + 2) === '{{') { depth++; end++; }
        else if (text.slice(end, end + 2) === '}}') { depth--; end++; }
      }
      if (depth) throw Error('正文有未闭合的 {{ 宏，请先补齐。');
      const inner = text.slice(start + 2, end - 2), cuts = [];
      let level = 0;
      for (let i = 0; i < inner.length - 1 && cuts.length < 2; i++) {
        if (inner.slice(i, i + 2) === '{{') { level++; i++; }
        else if (inner.slice(i, i + 2) === '}}') { level--; i++; }
        else if (!level && inner.slice(i, i + 2) === '::') { cuts.push(i); i++; }
      }
      const op = inner.slice(0, cuts[0] ?? inner.length).trim().toLowerCase();
      const key = cuts.length ? inner.slice(cuts[0] + 2, cuts[1] ?? inner.length).trim() : '';
      result.push({ start, end, raw: text.slice(start, end), inner, op, key, value: cuts.length > 1 ? inner.slice(cuts[1] + 2) : null });
      start = end - 1;
    }
    return result;
  }
  const setter = macro => ['setvar', 'setglobalvar'].includes(macro.op) && macro.value !== null && !/[{}]/.test(macro.key);
  const boundary = text => /<!--\s*(START|END)\s*:/i.test(text) || /^(?:\s*<\/?[\p{L}_][\p{L}\p{N}_.:-]*>\s*)+$/u.test(text);
  const variableId = macro => `${macro.op.includes('global') ? 'global' : 'local'}:${macro.key}`;
  function shape(text) {
    const value = text.trim();
    let match = value.match(/^<([\p{L}_][^<>\n]*)>\s*\n([\s\S]*?)\n\s*<\/([^<>\n]+)>$/u);
    if (match && !/[=]/.test(match[1]) && match[1].trim().replace(/\s*:\s*/g, ':') === match[3].trim().replace(/\s*:\s*/g, ':') && !/^(div|span|details|summary|html|style|script|pre|code|table|section)(?:\s|$)/i.test(match[1])) {
      const parameter = match[1].match(/^([\p{L}_][\p{L}\p{N}_.-]*):\s*(.+)$/u);
      return { style: 'xml', label: parameter ? parameter[2].trim() : match[1].trim(), body: match[2], ...(parameter ? { xmlPattern: { tag: parameter[1] } } : {}) };
    }
    match = value.match(/^[\[［【]([^\n\]］】]+)[\]］】]\s*\n([\s\S]*)$/);
    if (match) return { style: 'bracket', label: match[1], body: match[2] };
    match = value.match(/^#{1,6}\s+([\w.-]+)\s*[:：]\s*([^\n]*)\n?([\s\S]*)$/);
    if (match) return { style: 'field', field: match[1], label: match[2], body: match[3] };
    return { style: 'plain', label: '', body: value };
  }
  function pieces(prompt) {
    const content = String(prompt.content || ''), blocks = macros(content), definitions = blocks.filter(setter);
    if (definitions.length) {
      let direct = content;
      for (const block of [...definitions].reverse()) direct = direct.slice(0, block.start) + direct.slice(block.end);
      const meaningful = direct.replace(/\{\{(?:\/\/[^]*?|trim)\}\}/g, '').trim();
      const slots = definitions.filter(block => /^\s*<([\p{L}_][\p{L}\p{N}_.:-]*)>\s*$/u.test(block.value));
      const controls = definitions.filter(block => /^(?:true|false|on|off|开启|关闭|已启用|未启用|-?\d+)$/i.test(block.value.trim()));
      const folded = meaningful ? [...slots, ...controls] : [];
      const parts = definitions.filter(block => !folded.includes(block)).map(block => ({ name: block.key, scope: variableId(block).split(':')[0], body: block.value.trim(), original: block.raw, control: controls.includes(block) }));
      if (meaningful) {
        let original = content;
        for (const block of [...definitions].reverse()) if (!folded.includes(block)) original = original.slice(0, block.start) + original.slice(block.end);
        parts.push({ name: null, body: direct.trim(), original: original.trim(), controls: controls.map(block => block.key), slots: slots.map(block => ({ key: block.key, marker: block.value.trim(), id: variableId(block) })) });
      }
      return parts;
    }
    return [{ name: null, body: content, original: content }];
  }
  function profile(doc) {
    const all = doc.items.filter(item => !item.missing), parsed = new Map();
    for (const item of all) { try { parsed.set(item.key, macros(item.prompt.content || '')); } catch { parsed.set(item.key, []); } }
    const regions = C.regions(doc);
    const sections = regions.filter(group => group.schema.type !== 'section' || !regions.some(other => other.schema.type !== 'section' && other.index === group.index && S.family(other.label) === S.family(group.label)));
    if (!sections.length) sections.push({ id: 'document', label: '未分组正文', indices: doc.items.map((_, index) => index), index: doc.items.length, schema: { type: 'document' }, category: '其他' });
    const groups = sections.map(group => {
      const votes = {}, fields = {}, xmlPatterns = {}, variables = new Set(), slotVariables = new Set(); let definitions = 0, direct = 0, variableEntries = 0;
      for (const index of group.indices) {
        const item = doc.items[index], text = item.prompt.content || '';
        if (!text.trim() || item.prompt.marker || boundary(text)) continue;
        const blocks = parsed.get(item.key), defined = blocks.filter(setter);
        if (defined.length) { definitions++; defined.forEach(block => variables.add(variableId(block))); }
        let parts; try { parts = pieces(item.prompt); } catch { continue; }
        if (parts.some(part => part.name === null)) direct++; else variableEntries++;
        for (const part of parts) {
          for (const slot of part.slots || []) slotVariables.add(slot.id);
          if (boundary(part.body) || part.control) continue;
          const found = shape(part.body); votes[found.style] = (votes[found.style] || 0) + 1; if (found.field) fields[found.field] = (fields[found.field] || 0) + 1;
          if (found.xmlPattern) xmlPatterns[found.xmlPattern.tag] = (xmlPatterns[found.xmlPattern.tag] || 0) + 1;
        }
      }
      const mode = variableEntries > direct ? 'variables' : slotVariables.size ? 'slots' : 'direct', used = mode === 'slots' ? slotVariables : variables;
      const readers = all.map(item => ({ key: item.key, id: item.prompt.identifier, name: item.prompt.name, count: parsed.get(item.key).filter(block => ['getvar', 'getglobalvar'].includes(block.op) && used.has(variableId(block))).length })).filter(reader => reader.count).sort((a, b) => b.count - a.count);
      const style = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || 'plain';
      const xmlTag = Object.keys(xmlPatterns).sort((a, b) => xmlPatterns[b] - xmlPatterns[a])[0];
      return { ...group, style, field: Object.keys(fields).sort((a, b) => fields[b] - fields[a])[0] || '', ...(xmlTag ? { xmlPattern: { tag: xmlTag } } : {}), mode: readers.length ? mode : 'direct', definitions, direct, readers, votes };
    });
    return { name: doc.name, count: all.length, groups, definitions: all.filter(item => parsed.get(item.key).some(setter)).length, readers: all.filter(item => parsed.get(item.key).some(block => ['getvar', 'getglobalvar'].includes(block.op))).length };
  }
  function dictionaries(source, tray, item, target) {
    const definitions = new Map(), available = new Set(), reserved = new Set();
    for (const entry of [...(source?.items || []), ...tray.filter(entry => entry.origin?.docId === item.origin?.docId)]) {
      if (entry !== item && (!entry.listed || entry.meta.enabled === false)) continue;
      let blocks; try { blocks = macros(entry.prompt.content || ''); } catch { continue; }
      for (const block of blocks) if (setter(block)) definitions.set(variableId(block), block.value.trim());
    }
    for (const block of macros(item.prompt.content || '')) if (setter(block)) definitions.set(variableId(block), block.value.trim());
    for (const entry of target.items) {
      let blocks; try { blocks = macros(entry.prompt.content || ''); } catch { continue; }
      for (const block of blocks) {
        if (setter(block) || ['getvar', 'getglobalvar'].includes(block.op)) reserved.add(variableId(block));
        if (setter(block) && entry.listed && entry.meta.enabled !== false) available.add(variableId(block));
      }
    }
    return { definitions, available, reserved };
  }
  function expand(text, dictionary, issues, stack = []) {
    let output = '', cursor = 0;
    for (const block of macros(text)) {
      output += text.slice(cursor, block.start); cursor = block.end;
      if (['getvar', 'getglobalvar'].includes(block.op)) {
        const id = variableId(block);
        if (stack.includes(id)) { issues.push(`变量「${block.key}」存在循环引用`); output += block.raw; }
        else if (dictionary.definitions.has(id)) output += expand(dictionary.definitions.get(id), dictionary, issues, [...stack, id]);
        else if (dictionary.available.has(id)) output += block.raw;
        else { issues.push(`缺少变量「${block.key}」的定义`); output += block.raw; }
      } else if (setter(block)) {
        issues.push(`正文内还有变量写入「${block.key}」，需要拆出后处理`); output += block.raw;
      } else output += '{{' + expand(block.inner, dictionary, issues, stack) + '}}';
    }
    return output + text.slice(cursor);
  }
  function nearby(doc,index,group){
    if(index==null||!group)return group;
    const votes=new Map();
    for(const [delta,weight] of [[-1,3],[0,3],[-2,2],[1,2],[-3,1]]){
      const i=index+delta,item=doc.items[i];
      if(!group.indices.includes(i)||!item?.listed||item.prompt.marker||C.builtin.has(item.prompt.identifier))continue;
      let parts;
      try{parts=pieces(item.prompt);}catch{continue;}
      const part=parts[0];
      if(parts.length!==1||part.control||part.controls?.length||!part.body.trim()||boundary(part.body)||/^\s*\{\{get(?:global)?var::/i.test(part.body))continue;
      const text=part.body.trim(),found=shape(text);
      const mode=part.name?'variables':part.slots?.length?'slots':'direct';
      const pattern={mode,style:found.style,field:found.field||'',xmlPattern:found.xmlPattern};
      const key=JSON.stringify(pattern);
      if(!votes.has(key)){
        const lead=text.match(/\r?\n(?:[ \t]*\r?\n)*[ \t]*/)?.[0];
        const tail=text.match(/(?:\r?\n[ \t]*)+(?=<\/[^>\n]+>$)/)?.[0];
        const braces=found.style==='bracket'?text[0]:undefined;
        const heading=found.style==='field'?text.match(/^#+\s+[\w.-]+\s*[:：][ \t]*/)?.[0]:undefined;
        const sep=found.xmlPattern?text.match(/^<[^:\n]+(:[ \t]*)/)?.[1]:undefined;
        votes.set(key,{pattern,layout:{lead,tail,braces,heading,sep},score:0,count:0});
      }
      const vote=votes.get(key);vote.score+=weight;vote.count++;
    }
    const ranked=[...votes.values()].sort((a,b)=>b.score-a.score),best=ranked[0];
    if(!best||best.count<2||best.score<=ranked.slice(1).reduce((n,v)=>n+v.score,0))return group;
    return {...group,...best.pattern,layout:best.layout};
  }
  function dress(text, format, title) {
    if (!text.trim()) return text;
    const found = shape(text), label = found.label || title || '新增条目', body = found.body.trim();
    const {lead,tail,braces,heading,sep}=format.layout||{};
    const wrapped=tag=>'<'+tag+'>'+(lead||'\n\n')+body+(tail||'\n\n')+'</'+tag+'>';
    if (format.style === found.style && (format.style !== 'field' || format.field === found.field) && (format.style !== 'xml' || !format.xmlPattern || format.xmlPattern.tag === found.xmlPattern?.tag)) return text;
    if (format.style === 'xml') {
      if (format.xmlPattern) {
        const tag = `${format.xmlPattern.tag}${sep||": "}${label.replace(/[<>\n]/g, '').trim()}`;
        return wrapped(tag);
      }
      const tag = label.normalize('NFKC').replace(/[^\p{L}\p{N}_.:-]+/gu, '_').replace(/^_+|_+$/g, '') || '新增条目';
      const valid = /^[\p{L}_]/u.test(tag) ? tag : `条目_${tag}`;
      return wrapped(valid);
    }
    if(format.style==='bracket'&&braces)return braces+label+({'[':']','【':'】','［':'］'})[braces]+(lead||'\n')+body;
    if(format.style==='field'&&heading)return heading+label+(lead||'\n')+body;
    if (format.style === 'bracket') return `[${label}]\n${body}`;
    if (format.style === 'field') return `# ${format.field}: ${label}\n${body}`;
    return found.style === 'plain' ? text.trim() : body;
  }
  function signature(target, tray) { return JSON.stringify({ target: C.serialize(target), tray }); }
  function plan({ target, tray, sources = [], keys, index, choices = {}, replaceKey = null }) {
    const state = { left: C.clone(target), tray: C.clone(tray) }, rows = [], issues = [], format = profile(state.left);
    let offset = 0;
    for (const key of keys) {
      const original = state.tray.find(item => item.key === key);
      if (!original) throw Error('选中的临时条目已变化。');
      const originalPrompt = C.clone(original.prompt), recommendation = C.suggestInsertion(state.left, original);
      const same = original.origin?.docId === target.id;
      if (same || original.prompt.marker || C.builtin.has(original.prompt.identifier)) {
        if (replaceKey) C.replace(state, key, replaceKey);
        else if (recommendation.index != null || index != null) C.insert(state, key, 'left', index == null ? recommendation.index : index + offset++, recommendation.restore);
        else issues.push(`「${original.prompt.name}」需要选择位置`);
        continue;
      }
      const source = sources.find(doc => doc?.id === original.origin?.docId);
      let fragments, dictionary;
      try { fragments = pieces(original.prompt); dictionary = dictionaries(source, state.tray, original, state.left); }
      catch (error) { issues.push(`「${original.prompt.name}」${error.message}`); continue; }
      const replaced = replaceKey && state.left.items.find(item => item.key === replaceKey);
      if (replaced && !replaced.adaptation?.binding) {
        const nativeVariables = macros(replaced.prompt.content || '').filter(setter).map(variableId);
        const referenced = state.left.items.some(item => item.key !== replaced.key && macros(item.prompt.content || '').some(block => ['getvar', 'getglobalvar'].includes(block.op) && nativeVariables.includes(variableId(block))));
        if (referenced) { issues.push(`「${replaced.prompt.name}」有原生变量引用，使用新增方式放入`); continue; }
      }
      if (boundary(original.prompt.content || '') || original.context?.some(group => group.schema.syntax === 'xml' && [group.schema.startIdentifier, group.schema.endIdentifier].includes(original.prompt.identifier))) { issues.push(`「${original.prompt.name}」是结构边界，选择里面的正文条目搬入`); continue; }
      for (const [partIndex, part] of fragments.entries()) {
        const rowId = `${key}:${partIndex}`, choice = choices[rowId] || {};
        const thinkingPart = part.name && /(?:_cot$|思维|思考)/i.test(part.name) ? format.groups.filter(group => S.family(group.label) === 'thinking') : [];
        const equivalent = recommendation.group ? format.groups.filter(group => group.id === recommendation.group.id || S.family(group.label) === S.family(recommendation.group.label)) : [];
        const at=index==null?null:index+offset;
        const adjacent=at==null?null:S.groupAt(state.left,at)||format.groups.find(g=>g.indices[0]===at&&g.schema.type!=='section');
        const requested = choice.groupId || adjacent?.id || (thinkingPart.length === 1 ? thinkingPart[0].id : null) || (equivalent.length === 1 ? equivalent[0].id : recommendation.group?.id) || (recommendation.index != null ? S.groupAt(state.left, recommendation.index)?.id : null) || (format.groups.length === 1 ? format.groups[0].id : null);
        const group = format.groups.find(group => group.id === requested);
        const rowIssues = [];
        if (boundary(part.body)) rowIssues.push('这一部分是结构边界，选择里面的正文条目搬入');
        if (part.control) rowIssues.push('这是控制变量，需要连同读取条目处理');
        if (part.controls?.length) rowIssues.push(`附带控制变量「${part.controls.join('、')}」，删除这些开关或连同对应功能处理`);
        if (!group) rowIssues.push('选择目标分组');
        if (fragments.length > 1 && !choice.confirmed) rowIssues.push('确认这一部分的目标分组');
        const destination = nearby(state.left,index==null?null:index+offset,group) || { style: 'plain', mode: 'direct', readers: [] };
        if(index!=null&&group&&destination===group){
          const counts=Object.values(group.votes).sort((a,b)=>b-a);
          if(!counts.length||counts[0]===counts[1])rowIssues.push('分组格式不明确');
        }
        const expanded = expand(part.body, dictionary, rowIssues);
        let content = dress(expanded, destination, part.name || original.prompt.name), reader = null, outputTag = '';
        const variableBase = `stitch_${original.prompt.identifier.replace(/[^\w]/g, '_')}_${partIndex}`;
        let variableKey = variableBase, suffix = 2;
        while (dictionary.reserved.has(`local:${variableKey}`)) variableKey = `${variableBase}_${suffix++}`;
        if (destination.mode === 'variables' || destination.mode === 'slots') {
          reader = choice.readerId ? state.left.items.find(entry => entry.prompt.identifier === choice.readerId) : destination.readers.length && (destination.readers.length === 1 || destination.readers[0].count > destination.readers[1].count) ? state.left.items.find(entry => entry.prompt.identifier === destination.readers[0].id) : null;
          if(reader&&index!=null&&index+offset>state.left.items.indexOf(reader))rowIssues.push('变量需要放在读取条目前面');
          if (!reader) rowIssues.push('选择读取变量的目标条目');
          else if (!macros(reader.prompt.content || '').some(block => ['getvar', 'getglobalvar'].includes(block.op))) rowIssues.push('读取条目没有独立的变量位置');
          else if (Number(original.prompt.injection_position || 0) !== Number(reader.prompt.injection_position || 0) || Number(original.prompt.injection_position) === 1 && ['injection_depth', 'injection_order'].some(field => original.prompt[field] !== reader.prompt[field])) rowIssues.push('变量定义和读取使用不同注入位置，调整后再放入');
          if (destination.mode === 'slots') {
            outputTag = choice.outputTag || part.slots?.[0]?.marker.match(/^<(.+)>$/)?.[1] || expanded.match(/<([\p{L}_][\p{L}\p{N}_.:-]*)>[\s\S]*<\/\1>/u)?.[1] || '';
            if (!/^[\p{L}_][\p{L}\p{N}_.:-]*$/u.test(outputTag)) rowIssues.push('填写输出标签');
            const duplicate = state.left.items.find(entry => entry.key !== replaceKey && entry.listed && entry.meta.enabled !== false && macros(entry.prompt.content || '').some(block => setter(block) && block.value.trim() === `<${outputTag}>`));
            if (duplicate) rowIssues.push(`目标已启用「${outputTag}」输出块，先关闭或替换现有条目`);
            content += `\n{{setvar::${variableKey}::<${outputTag}>}}`;
          } else content = `{{setvar::${variableKey}::\n${content}\n}}`;
          dictionary.reserved.add(`local:${variableKey}`);
        }
        const row = { id: rowId, key, name: original.prompt.name, part: part.name || (part.slots?.length ? '输出正文' : null), from: shape(part.body).style, to: destination.style, mode: destination.mode, outputTag, groupId: group?.id || '', groupName: group?.label || '', before: part.original, after: content, reader: reader?.prompt.name || '', readerId: reader?.prompt.identifier || '', issues: [...new Set(rowIssues)] };
        rows.push(row); issues.push(...row.issues.map(issue => `「${row.name}${row.part ? ` · ${row.part}` : ''}」${issue}`));
        if (row.issues.length) continue;
        const sourceItem = C.clone(original); sourceItem.key = partIndex ? C.uid() : key;
        if (partIndex) sourceItem.prompt.identifier = C.uid();
        sourceItem.meta.identifier = sourceItem.prompt.identifier;
        sourceItem.prompt.content = content;
        if (fragments.length > 1) sourceItem.prompt.name = `${original.prompt.name} · ${part.name || '正文'}`;
        sourceItem.material = { name: original.origin?.name || source?.name || '', prompt: originalPrompt };
        sourceItem.adaptation = { version: 1, originalContent: part.original, outputContent: content, rule: { fragment: part.name, layout:destination.layout, style: destination.style, field: destination.field || '', ...(destination.xmlPattern ? { xmlPattern: destination.xmlPattern } : {}), mode: destination.mode, variableKey: reader ? variableKey : null, outputTag }, groupLabel: group.label };
        if (reader) sourceItem.adaptation.binding = { docId: state.left.id, readerId: reader.prompt.identifier, call: `{{getvar::${variableKey}}}`, anchors: macros(reader.prompt.content).filter(block => ['getvar', 'getglobalvar'].includes(block.op)).map(block => block.raw).reverse() };
        if (partIndex) state.tray.push(sourceItem);
        else state.tray[state.tray.findIndex(entry => entry.key === key)] = sourceItem;
        const recommended=fragments.length===1&&recommendation.index!=null&&
          (recommendation.group?.id===group.id||!recommendation.group&&(group.schema.type==='document'||group.indices.includes(recommendation.index-1)));
        const position = index != null ? index + offset : reader ? state.left.items.indexOf(reader) : recommended ? recommendation.index : group.schema.type === 'document' ? state.left.items.length : C.regions(state.left).find(region => region.id === group.id)?.index ?? group.index;
        const incoming = replaceKey && !partIndex ? C.replace(state, sourceItem.key, replaceKey) : C.insert(state, sourceItem.key, 'left', position);
        if (group.schema.type !== 'document') C.attachGroup(state.left, incoming, group); offset++;
      }
    }
    C.validateDocument(state.left);
    return { left: state.left, tray: state.tray, rows, issues: [...new Set(issues)], profile: format, inputSignature: signature(target, tray) };
  }
  function replay(prompt, adaptation, source, target) {
    const parts = pieces(prompt), part = parts.find(part => part.name === adaptation.rule.fragment);
    if (!part) throw Error('新版条目中的变量结构已变化，请重新适配。');
    const item = { prompt, key: 'replay', listed: true, meta: { enabled: true } }, issues = [];
    const dictionary = dictionaries(source, [], item, target);
    const group = profile(target).groups.filter(group => S.family(group.label) === S.family(adaptation.groupLabel));
    const format = group.length === 1 ? group[0] : adaptation.rule;
    if (format.mode !== adaptation.rule.mode) throw Error('目标分组的变量结构已变化，重新适配后再套用。');
    const rule = { ...adaptation.rule, style: format.style, field: format.field || '' };
    if (format.xmlPattern) rule.xmlPattern = format.xmlPattern; else delete rule.xmlPattern;
    let binding;
    if (rule.mode !== 'direct') {
      const readers = format.readers || [], reader = readers.find(reader => reader.id === adaptation.binding?.readerId) || (readers.length === 1 || readers[0]?.count > readers[1]?.count ? readers[0] : null);
      const entry = reader && target.items.find(item => item.prompt.identifier === reader.id);
      if (!entry) throw Error('新版没有确定的变量读取条目，重新适配后再套用。');
      const anchors = macros(entry.prompt.content).filter(block => ['getvar', 'getglobalvar'].includes(block.op)).map(block => block.raw).reverse();
      if (!anchors.length) throw Error('新版变量读取位置已变化，重新适配后再套用。');
      binding = { docId: target.id, readerId: entry.prompt.identifier, call: `{{getvar::${rule.variableKey}}}`, anchors };
    }
    let content = dress(expand(part.body, dictionary, issues), rule, part.name || prompt.name);
    if (issues.length) throw Error(issues.join('；'));
    if (rule.mode === 'variables') content = `{{setvar::${rule.variableKey}::\n${content}\n}}`;
    if (rule.mode === 'slots') content += `\n{{setvar::${rule.variableKey}::<${rule.outputTag}>}}`;
    return { content, rule, originalContent: part.original, ...(binding ? { binding } : {}) };
  }
  const api = { macros, shape, pieces, profile, dress, plan, signature, replay };
  if (node) module.exports = api; else root.PresetFormat = api;
})(typeof window !== 'undefined' ? window : globalThis);
