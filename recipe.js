(function (root) {
  'use strict';
  const C = typeof module !== 'undefined' && module.exports ? require('./core.js') : root.PresetCore;
  const F = typeof module !== 'undefined' && module.exports ? require('./format.js') : root.PresetFormat;
  const equal = (a, b) => a === b || typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b);
  const normalize = text => String(text || '').toLowerCase().replace(/v?\d+(?:\.\d+)+/g, '').replace(/[\s\p{P}\p{S}]/gu, '');
  const ref = p => C.clone(p);
  const materialBase = item => item?.adaptation ? { ...item.material.prompt, content: item.adaptation.outputContent } : item?.material?.prompt;
  function freshMaterial(fresh, op, source, target) {
    const prompt = ref(fresh);
    let adaptation = null;
    if (op.adaptation) {
      const result = F.replay(fresh, op.adaptation, source, target);
      prompt.content = result.content; adaptation = { ...op.adaptation, ...result, outputContent: result.content };
      delete adaptation.content;
    }
    patch(prompt, op.overrides || []);
    return { prompt, adaptation };
  }
  function diff(before, after) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => k !== 'identifier' && !equal(before[k], after[k])).map(field => ({ field, before: before[field], value: after[field], remove: !Object.hasOwn(after, field) }));
  }
  function patch(object, changes) {
    for (const change of changes) {
      if (change.remove) delete object[change.field];
      else object[change.field] = C.clone(change.value);
    }
  }
  function similarity(a, b) {
    a = normalize(a).slice(0, 6000); b = normalize(b).slice(0, 6000);
    if (!a || !b) return 0;
    if (a === b) return 1;
    const pairs = s => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
    const x = pairs(a), y = pairs(b);
    let shared = 0;
    for (const pair of x) if (y.has(pair)) shared++;
    return x.size + y.size ? 2 * shared / (x.size + y.size) : 0;
  }
  function locate(reference, prompts) {
    const id = prompts.filter(p => p.identifier === reference.identifier);
    if (id.length === 1) return { prompt: id[0], reason: '编号一致' };
    const refTags = C.describe({ prompt: reference }).tags;
    const refCategory = C.category(reference);
    const compatible = prompts.filter(p => {
      const info = C.describe({ prompt: p });
      return !(refTags.some(t => t.category !== '其他') && info.tags.some(t => t.category !== '其他') && refCategory !== info.category);
    });
    const tagged = compatible.filter(p => C.describe({ prompt: p }).tags.some(t => refTags.some(r => r.key === t.key)));
    if (tagged.length === 1) return { prompt: tagged[0], reason: '结构标签一致' };
    const name = normalize(reference.name);
    const names = name ? compatible.filter(p => normalize(p.name) === name) : [];
    if (names.length === 1) return { prompt: names[0], reason: '名称一致' };
    const body = String(reference.content || '').trim();
    const contents = body ? compatible.filter(p => String(p.content || '').trim() === body && Boolean(p.marker) === Boolean(reference.marker)) : [];
    if (contents.length === 1) return { prompt: contents[0], reason: '正文一致' };
    const ranked = compatible.filter(p => !p.marker && !reference.marker).map(prompt => ({ prompt, score: .2 * similarity(reference.name, prompt.name) + .8 * similarity(reference.content, prompt.content) })).sort((a, b) => b.score - a.score);
    if (ranked[0]?.score >= .87 && ranked[0].score - (ranked[1]?.score || 0) >= .14) return { prompt: ranked[0].prompt, reason: '名称与正文接近' };
    return { prompt: null, reason: names.length > 1 || contents.length > 1 ? '匹配到多个条目' : '没有找到对应条目' };
  }
  function stableIds(before, after) {
    const position = new Map(before.map((id, i) => [id, i]));
    const values = after.filter(id => position.has(id));
    const length = [], previous = [];
    let best = -1;
    values.forEach((id, i) => {
      length[i] = 1; previous[i] = -1;
      for (let j = 0; j < i; j++) if (position.get(values[j]) < position.get(id) && length[j] + 1 > length[i]) { length[i] = length[j] + 1; previous[i] = j; }
      if (best < 0 || length[i] > length[best]) best = i;
    });
    const kept = new Set();
    for (let i = best; i >= 0; i = previous[i]) kept.add(values[i]);
    return kept;
  }
  const summaries = new WeakMap();
  function summary(doc) {
    if (!doc?.baseline) return new Map();
    let base = summaries.get(doc.baseline);
    if (!base) { base = new Map(doc.baseline.prompts.map(p => [p.identifier, p])); summaries.set(doc.baseline, base); }
    const profile = doc.baseline.prompt_order.find(p => String(p.character_id) === String(doc.raw.prompt_order[doc.profile].character_id));
    const oldOrder = new Map((profile?.order || []).map(entry => [entry.identifier, entry]));
    const stable = stableIds([...oldOrder.keys()], doc.items.filter(item => item.listed).map(item => item.prompt.identifier));
    const changes = new Map();
    const current = new Set();
    for (const item of doc.items) {
      const id = item.prompt.identifier, original = base.get(id), flags = [];
      current.add(id);
      if (!original && !item.missing) flags.push('insert');
      else if (original && diff(original, item.prompt).length) flags.push('edit');
      if (item.listed && !stable.has(id)) flags.push('place');
      if (item.listed !== oldOrder.has(id) || item.listed && diff(oldOrder.get(id) || {}, item.meta).length) flags.push('settings');
      if (flags.length) changes.set(id, flags);
    }
    for (const id of base.keys()) if (!current.has(id)) changes.set(id, ['remove']);
    return changes;
  }
  function create(doc) {
    if (!doc?.baseline) throw Error('先导入目标预设，再保存缝合记录。');
    C.annotate(doc);
    const base = doc.baseline, current = C.serialize(doc);
    const before = new Map(base.prompts.map(p => [p.identifier, p]));
    for (const item of doc.items) {
      const binding = item.adaptation?.binding;
      if (!binding || binding.docId !== doc.id || before.get(binding.readerId)?.content?.includes(binding.call)) continue;
      const reader = current.prompts.find(prompt => prompt.identifier === binding.readerId);
      if (reader) reader.content = reader.content.replace('\n' + binding.call, '').replace(binding.call, '');
    }
    const after = new Map(current.prompts.map(p => [p.identifier, p]));
    const ops = [];
    for (const p of base.prompts) if (!after.has(p.identifier)) ops.push({ id: `remove:${p.identifier}`, type: 'remove', ref: ref(p), name: p.name || p.identifier });
    for (const p of current.prompts) {
      const old = before.get(p.identifier), item = doc.items.find(i => i.prompt.identifier === p.identifier);
      if (!old) {
        const group = item?.context?.find(g => g.schema.type !== 'section');
        ops.push({ id: `insert:${p.identifier}`, type: 'insert', ref: ref(p), prompt: ref(p), group: group ? { id: group.id, label: group.label } : null, material: item?.material ? C.clone(item.material) : null, overrides: item?.material ? diff(materialBase(item), p) : [], ...(item?.adaptation ? { adaptation: C.clone(item.adaptation) } : {}), name: p.name || p.identifier });
      }
      else {
        const changes = diff(old, p);
        if (changes.length) ops.push({ id: `edit:${p.identifier}`, type: 'edit', ref: ref(old), changes, material: item?.material ? C.clone(item.material) : null, overrides: item?.material ? diff(materialBase(item), p) : [], ...(item?.adaptation ? { adaptation: C.clone(item.adaptation) } : {}), name: p.name || p.identifier });
      }
    }
    for (const profile of current.prompt_order) {
      const original = base.prompt_order.find(p => String(p.character_id) === String(profile.character_id));
      const oldOrder = original?.order || [];
      const stable = stableIds(oldOrder.map(e => e.identifier), profile.order.map(e => e.identifier));
      const reference = id => ref(after.get(id) || before.get(id) || { identifier: id, name: id });
      profile.order.forEach((entry, index) => {
        const old = oldOrder.find(e => e.identifier === entry.identifier);
        const changes = diff(old || {}, entry);
        if (!old || changes.length) ops.push({ id: `settings:${profile.character_id}:${entry.identifier}`, type: 'settings', ref: reference(entry.identifier), changes, profile: profile.character_id, name: after.get(entry.identifier)?.name || entry.identifier });
        const nextStable = profile.order.slice(index + 1).find(e => stable.has(e.identifier));
        if (!stable.has(entry.identifier)) ops.push({ id: `place:${profile.character_id}:${entry.identifier}`, type: 'place', ref: reference(entry.identifier), profile: profile.character_id, after: index ? reference(profile.order[index - 1].identifier) : null, before: nextStable ? reference(nextStable.identifier) : null, name: after.get(entry.identifier)?.name || entry.identifier });
      });
      for (const old of oldOrder) if (after.has(old.identifier) && !profile.order.some(e => e.identifier === old.identifier)) ops.push({ id: `unlist:${profile.character_id}:${old.identifier}`, type: 'unlist', ref: reference(old.identifier), profile: profile.character_id, name: after.get(old.identifier)?.name || old.identifier });
    }
    return { format: 'st-preset-recipe', version: 1, name: `${doc.name}的缝合记录`, targetName: doc.name, createdAt: new Date().toISOString(), operations: ops };
  }
  function validate(recipe) {
    if (recipe?.format !== 'st-preset-recipe' || recipe.version !== 1 || !Array.isArray(recipe.operations)) throw Error('请选择“保存缝合记录”导出的 JSON。');
    const ids = new Set();
    for (const op of recipe.operations) {
      if (!op || !['remove', 'edit', 'insert', 'settings', 'place', 'unlist'].includes(op.type) || !op.id || ids.has(op.id) || typeof op.ref?.identifier !== 'string') throw Error('缝合记录中的操作格式有误。');
      ids.add(op.id);
      if (['edit', 'settings'].includes(op.type) && !Array.isArray(op.changes)) throw Error('缝合记录缺少修改字段。');
      for (const change of [...(op.changes || []), ...(op.overrides || [])]) {
        if (!change || typeof change.field !== 'string' || ['__proto__', 'prototype', 'constructor', 'identifier'].includes(change.field) || (!change.remove && !Object.hasOwn(change, 'value'))) throw Error('缝合记录含有无效的修改字段。');
      }
      if (op.type === 'insert') C.validate({ prompts: [op.prompt] });
    }
  }
  function plan(recipe, target, source = null, choices = {}) {
    validate(recipe);
    const doc = C.clone(target), raw = C.serialize(doc);
    const sourcePrompts = source ? [...new Map([...(source.baseline?.prompts || []), ...C.serialize(source).prompts].map(p => [p.identifier, p])).values()] : null;
    const rows = [], mapped = new Map(), itemNotes = new Map(), blocked = new Set(), groupNotes = new Map();
    const initial = new Map(raw.prompts.map(p => [p.identifier, ref(p)]));
    for (const op of recipe.operations) {
      if (!mapped.has(op.ref.identifier) && op.type !== 'insert') {
        const found = locate(op.ref, raw.prompts);
        if (found.prompt) mapped.set(op.ref.identifier, found.prompt.identifier);
      }
    }
    const resolve = reference => {
      if (!reference) return null;
      if (blocked.has(reference.identifier)) return null;
      const id = mapped.get(reference.identifier);
      const candidates = [...raw.prompts];
      for (const profile of raw.prompt_order) for (const entry of profile.order) if (!candidates.some(p => p.identifier === entry.identifier)) candidates.push({ identifier: entry.identifier, name: entry.identifier, marker: true });
      if (id) return candidates.find(p => p.identifier === id) || null;
      return locate(reference, candidates).prompt;
    };
    const applyPromptChanges = (object, changes) => {
      const conflicts = changes.filter(c => !equal(object[c.field], c.before) && !equal(object[c.field], c.value) && !(c.remove && !Object.hasOwn(object, c.field)));
      return conflicts;
    };
    for (const op of recipe.operations) {
      const row = { id: op.id, type: op.type, name: op.name, status: 'ready', detail: '', fields: op.changes?.map(c => c.field) || [], choice: choices[op.id] || '' };
      rows.push(row);
      if (row.choice === 'skip') { row.status = 'skipped'; row.detail = '保留新版'; if (op.type === 'insert') blocked.add(op.ref.identifier); continue; }
      let p = resolve(op.ref);
      const targetChoice = choices[`target:${op.id}`];
      if (targetChoice) { p = raw.prompts.find(x => x.identifier === targetChoice); if (p) mapped.set(op.ref.identifier, p.identifier); }
      const pending = (detail, kind = 'target') => { row.status = 'pending'; row.detail = detail; row.kind = kind; if (op.type === 'insert') blocked.add(op.ref.identifier); };
      if (op.type === 'insert') {
        let targetGroup = null;
        if (op.group) {
          const candidates = C.regions(doc).filter(g => g.schema.type !== 'section' && (g.id === op.group.id || normalize(g.label) === normalize(op.group.label)));
          if (candidates.length !== 1 && row.choice !== 'ungrouped') { pending(`新版找不到唯一分组「${op.group.label}」`, 'group'); continue; }
          targetGroup = candidates[0];
        }
        let incoming = ref(op.prompt);
        let adaptation = op.adaptation || null, material = op.material;
        if (op.material && sourcePrompts) {
          const sourceChoice = choices[`source:${op.id}`];
          const fresh = sourceChoice?.startsWith('source:') ? sourcePrompts.find(x => x.identifier === sourceChoice.slice(7)) : locate(op.material.prompt, sourcePrompts).prompt;
          row.sourceName = fresh?.name || op.material.prompt.name;
          if (!fresh && row.choice !== 'saved') { pending('新版取材里没有确定的对应条目', 'source'); continue; }
          if (fresh) {
            try {
              const result = freshMaterial(fresh, op, source, doc); incoming = result.prompt; adaptation = result.adaptation;
              if (adaptation) material = { ...op.material, prompt: ref(fresh) };
            } catch (error) { if (row.choice !== 'saved') { pending(error.message, 'source'); continue; } incoming = ref(op.prompt); }
            incoming.identifier = op.prompt.identifier;
          }
        }
        const previousItem = doc.items.find(i => i.stitchId === op.id);
        const already = previousItem ? raw.prompts.find(x => x.identifier === previousItem.prompt.identifier) : raw.prompts.find(x => x.identifier === op.prompt.identifier && (equal(x, op.prompt) || equal(x, incoming)));
        if (already) { incoming.identifier = already.identifier; Object.keys(already).forEach(k => delete already[k]); Object.assign(already, incoming); mapped.set(op.ref.identifier, already.identifier); row.detail = '更新已缝入条目'; }
        else {
          if (raw.prompts.some(x => x.identifier === incoming.identifier)) {
            if (incoming.marker || C.builtin.has(incoming.identifier)) { pending('已有同编号酒馆条目，请保留新版', 'skip'); continue; }
            incoming.identifier = C.uid();
          }
          raw.prompts.push(incoming); mapped.set(op.ref.identifier, incoming.identifier); row.detail = op.material && sourcePrompts ? '采用新版取材正文' : '采用记录中的完整条目';
        }
        itemNotes.set(incoming.identifier, { stitchId: op.id, material, ...(adaptation ? { adaptation } : {}) });
        if (targetGroup) groupNotes.set(incoming.identifier, targetGroup);
        continue;
      }
      if (!p) {
        if (blocked.has(op.ref.identifier)) { row.status = 'skipped'; row.detail = '随所属条目的选择处理'; }
        else if (op.type === 'remove') { row.status = 'done'; row.detail = '新版已无此条目'; }
        else pending('请选择新版中的对应条目');
        continue;
      }
      mapped.set(op.ref.identifier, p.identifier);
      row.targetName = p.name || p.identifier;
      if (op.type === 'remove') {
        raw.prompts = raw.prompts.filter(x => x !== p);
        raw.prompt_order.forEach(profile => { profile.order = profile.order.filter(e => e.identifier !== p.identifier); });
        row.detail = '移出目标预设'; continue;
      }
      if (op.type === 'edit') {
        let changes = op.changes;
        let adaptation = op.adaptation || null, material = op.material;
        if (op.material && sourcePrompts) {
          const sourceChoice = choices[`source:${op.id}`];
          const fresh = sourceChoice?.startsWith('source:') ? sourcePrompts.find(x => x.identifier === sourceChoice.slice(7)) : locate(op.material.prompt, sourcePrompts).prompt;
          if (!fresh && row.choice !== 'saved') { pending('新版取材里没有确定的对应条目', 'source'); continue; }
          if (fresh) {
            try { const result = freshMaterial(fresh, op, source, doc); changes = diff(op.ref, result.prompt); adaptation = result.adaptation; if (adaptation) material = { ...op.material, prompt: ref(fresh) }; }
            catch (error) { if (row.choice !== 'saved') { pending(error.message, 'source'); continue; } }
          }
        }
        const conflicts = applyPromptChanges(p, changes);
        if (conflicts.length && row.choice !== 'force') { pending(`新版也修改了：${conflicts.map(c => c.field).join('、')}`, 'conflict'); row.before = initial.get(p.identifier); row.changes = op.changes; continue; }
        patch(p, changes); row.detail = `修改 ${changes.map(c => c.field).join('、')}`; if (material) itemNotes.set(p.identifier, { material, ...(adaptation ? { adaptation } : {}) }); continue;
      }
      const profile = raw.prompt_order.find(x => String(x.character_id) === String(op.profile));
      if (!profile) { pending(`新版没有排序方案 ${op.profile}`, 'skip'); continue; }
      let entry = profile.order.find(e => e.identifier === p.identifier);
      if (op.type === 'unlist') { profile.order = profile.order.filter(e => e.identifier !== p.identifier); row.detail = '从此排序方案移出'; continue; }
      if (op.type === 'settings') {
        const conflicts = applyPromptChanges(entry || {}, op.changes);
        const isNew = recipe.operations.some(x => x.type === 'insert' && x.ref.identifier === op.ref.identifier);
        if (!isNew && conflicts.length && row.choice !== 'force') { pending('新版也修改了条目开关或排序属性', 'conflict'); continue; }
        if (!entry) { entry = { identifier: p.identifier }; profile.order.push(entry); }
        patch(entry, op.changes); row.detail = '恢复开关与排序属性'; continue;
      }
      if (op.type === 'place') {
        const after = resolve(op.after), before = resolve(op.before);
        if ((op.after || op.before) && !after && !before && row.choice !== 'end') { pending('原来的前后条目均未找到', 'anchor'); continue; }
        const old = profile.order.find(e => e.identifier === p.identifier) || { identifier: p.identifier, enabled: true };
        const remaining = profile.order.filter(e => e.identifier !== p.identifier);
        let index = after ? remaining.findIndex(e => e.identifier === after.identifier) + 1 : before ? remaining.findIndex(e => e.identifier === before.identifier) : remaining.length;
        if ((after && index === 0 || !after && before && index < 0) && row.choice !== 'end') { pending('定位条目未编入当前排序方案', 'anchor'); continue; }
        if (row.choice === 'end') index = remaining.length;
        remaining.splice(Math.max(0, index), 0, old); profile.order = remaining;
        row.detail = row.choice === 'end' ? '放到列表末尾' : after ? `放在「${after.name}」后面` : before ? `放在「${before.name}」前面` : '放到列表末尾';
      }
    }
    C.validate(raw);
    const imported = C.importPreset(raw, doc.name);
    if (imported.profile !== doc.profile) C.switchProfile(imported, doc.profile);
    imported.id = doc.id; imported.baseline = C.clone(doc.baseline || raw);
    imported.items.forEach(item => {
      const original = doc.items.find(i => i.prompt.identifier === item.prompt.identifier);
      if (original) { item.key = original.key; if (original.type) item.type = original.type; if (original.material) item.material = C.clone(original.material); if (original.stitchId) item.stitchId = original.stitchId; if (original.adaptation) item.adaptation = C.clone(original.adaptation); }
      const note = itemNotes.get(item.prompt.identifier);
      if (note) Object.assign(item, C.clone(note));
      const group = groupNotes.get(item.prompt.identifier);
      if (group) C.attachGroup(imported, item, group);
      if (item.adaptation?.binding) { item.adaptation.binding.docId = imported.id; item.adaptation.binding.readerId = mapped.get(item.adaptation.binding.readerId) || item.adaptation.binding.readerId; C.bindAdaptation(imported, item, true); }
    });
    return { doc: imported, rows, pending: rows.filter(r => r.status === 'pending').length, ready: rows.filter(r => r.status === 'ready').length, skipped: rows.filter(r => r.status === 'skipped').length };
  }
  const api = { create, validate, plan, diff, locate, normalize, summary };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PresetRecipe = api;
})(typeof window !== 'undefined' ? window : globalThis);
