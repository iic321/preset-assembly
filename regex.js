(function (root) {
  'use strict';
  const C = typeof module !== 'undefined' && module.exports ? require('./core.js') : root.PresetCore;
  function validate(script) {
    if (!script || typeof script !== 'object' || Array.isArray(script) || typeof script.findRegex !== 'string' || script.replaceString != null && typeof script.replaceString !== 'string') throw Error('正则需要包含文本格式的 findRegex 和 replaceString。');
  }
  function scripts(doc, create = false) {
    const value = doc?.raw.extensions?.regex_scripts;
    if (value !== undefined && !Array.isArray(value)) throw Error('预设中的 regex_scripts 需要是列表。');
    if (value) return value;
    if (!create) return [];
    doc.raw.extensions ||= {};
    return doc.raw.extensions.regex_scripts = [];
  }
  function ensure(doc) {
    const list = scripts(doc); list.forEach(validate);
    if (!doc.regexKeys) doc.regexKeys = list.map(() => C.uid());
    if (doc.regexKeys.length !== list.length || new Set(doc.regexKeys).size !== list.length) throw Error('正则列表与条目编号不一致。');
    return list;
  }
  function items(doc) { return doc ? ensure(doc).map((script, index) => ({ key: doc.regexKeys[index], script })) : []; }
  function check(state, keys = new Set()) {
    state.regexTray ||= []; state.regexChecked ||= [];
    for (const side of ['left', 'right']) if (state[side]) {
      ensure(state[side]);
      for (const key of state[side].regexKeys) { if (!key || keys.has(key)) throw Error('工程中有重复的正则编号。'); keys.add(key); }
    }
    for (const item of state.regexTray) { validate(item.script); if (!item.key || keys.has(item.key)) throw Error('临时箱中有重复的正则编号。'); keys.add(item.key); }
    state.regexChecked = state.regexChecked.filter(key => state.regexTray.some(item => item.key === key));
    if (!state.regexTray.some(item => item.key === state.regexSelected)) state.regexSelected = null;
  }
  function locate(doc, key) {
    ensure(doc); const index = doc.regexKeys.indexOf(key);
    if (index < 0) throw Error('找不到这条正则。');
    return index;
  }
  function stage(state, side, key) {
    const doc = state[side], index = locate(doc, key), list = scripts(doc);
    const origin = { side, docId: doc.id, name: doc.name, index, before: doc.regexKeys.slice(0, index).reverse(), after: doc.regexKeys.slice(index + 1) };
    const [script] = list.splice(index, 1); doc.regexKeys.splice(index, 1);
    const item = { key, script: C.clone(script), origin };
    (state.regexTray ||= []).push(item); return item;
  }
  function ruleSignature(script) {
    const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
    return JSON.stringify(ordered(Object.fromEntries(Object.entries(script).filter(([key]) => !['id', 'scriptName'].includes(key)))));
  }
  function add(doc, script, index = scripts(doc).length, key = C.uid(), merge = true) {
    ensure(doc); validate(script);
    const value = C.clone(script), list = scripts(doc, true);
    if (merge) {
      const signature = ruleSignature(value), same = list.findIndex(other => ruleSignature(other) === signature);
      if (same >= 0) return { key: doc.regexKeys[same], script: list[same], changedId: false, merged: true };
    }
    const changedId = Boolean(value.id && list.some(item => item.id === value.id));
    if (changedId) value.id = C.uid();
    index = Math.max(0, Math.min(index, list.length));
    list.splice(index, 0, value); doc.regexKeys.splice(index, 0, key);
    return { key, script: value, changedId, merged: false };
  }
  function insertion(doc, item) {
    ensure(doc);
    const next = item.origin.after.find(key => doc.regexKeys.includes(key));
    const before = item.origin.before.find(key => doc.regexKeys.includes(key));
    return next ? doc.regexKeys.indexOf(next) : before ? doc.regexKeys.indexOf(before) + 1 : Math.min(item.origin.index, scripts(doc).length);
  }
  function insert(state, key, side, index = null, restore = false) {
    const doc = state[side], at = state.regexTray.findIndex(item => item.key === key);
    if (!doc || at < 0) throw Error('请选择临时正则并导入目标预设。');
    const item = state.regexTray[at];
    if (restore && item.origin?.docId !== doc.id) throw Error('原预设已经更换，请选择新的放入位置。');
    const result = add(doc, item.script, restore ? insertion(doc, item) : index ?? scripts(doc).length, key, !restore);
    state.regexTray.splice(at, 1); return result;
  }
  function move(doc, key, to) {
    const from = locate(doc, key), list = scripts(doc);
    const [script] = list.splice(from, 1); doc.regexKeys.splice(from, 1);
    to = Math.max(0, Math.min(to, list.length)); list.splice(to, 0, script); doc.regexKeys.splice(to, 0, key);
  }
  function transferGroup(state, from, to, keys, index) {
    const source = from === 'tray' ? state.regexTray : items(state[from]);
    const wanted = new Set(keys), batch = source.filter(item => wanted.has(item.key));
    if (!keys.length || batch.length !== wanted.size || wanted.size !== keys.length) throw Error('这组正则已变化，请重新拖动。');
    if (to !== 'tray' && !state[to]) throw Error('请先导入目标预设。');
    let changedIds = 0, merged = 0;
    if (from === to) {
      const remaining = source.filter(item => !wanted.has(item.key));
      remaining.splice(index, 0, ...batch);
      if (to === 'tray') state.regexTray = remaining;
      else { state[to].raw.extensions.regex_scripts = remaining.map(item => item.script); state[to].regexKeys = remaining.map(item => item.key); }
    } else {
      if (from !== 'tray') for (const item of batch) stage(state, from, item.key);
      if (to === 'tray') {
        const staged = state.regexTray.filter(item => wanted.has(item.key));
        state.regexTray = state.regexTray.filter(item => !wanted.has(item.key));
        state.regexTray.splice(index, 0, ...staged);
        state.regexSelected = batch[0].key; state.regexChecked.push(...keys.filter(key => !state.regexChecked.includes(key)));
      } else for (const item of batch) {
        const result = insert(state, item.key, to, index);
        if (result.merged) merged++; else index++;
        if (result.changedId) changedIds++;
      }
    }
    return { count: batch.length, changedIds, merged };
  }
  function update(doc, key, script) {
    const index = locate(doc, key); validate(script);
    if (script.id && scripts(doc).some((other, at) => at !== index && other.id === script.id)) throw Error('这个正则编号已存在，请修改编号。');
    scripts(doc)[index] = C.clone(script);
  }
  function parse(value) {
    let list;
    if (Array.isArray(value)) list = value;
    else if (Array.isArray(value?.extensions?.regex_scripts)) list = value.extensions.regex_scripts;
    else if (Array.isArray(value?.regex_scripts)) list = value.regex_scripts;
    else list = [value];
    if (!list.length) throw Error('文件中没有正则。');
    list.forEach(validate); return C.clone(list);
  }
  function groups(rows) {
    const clean = name => String(name || '').normalize('NFKC').replace(/^[\s≡✦✧✨★☆]+/u, '').trim();
    const names = rows.map(item => clean(item.script.scriptName));
    const choice = names.map(name => name.match(/^[（(]\s*([A-Za-z])\s*(?:组选一|选一|组)\s*[）)]\s*(.*)$/));
    const labels = names.map((name, index) => {
      const tag = name.match(/^[【\[]([^\]】]+)[】\]]/);
      if (tag && !/^\d+$/.test(tag[1])) return tag[1].trim();
      if (name.includes('状态栏')) return '状态栏';
      if (choice[index]) {
        const letter = choice[index][1].toUpperCase();
        const peers = choice.filter(value => value?.[1].toUpperCase() === letter).map(value => value[2].replace(/[\s\d]+$/g, ''));
        const own = choice[index][2].replace(/[\s\d]+$/g, '');
        let suffix = '', support = 1;
        for (let length = 2; length <= own.length; length++) {
          const candidate = own.slice(-length), count = peers.filter(peer => peer.endsWith(candidate)).length;
          if (count >= 2 && (count > support || count === support && candidate.length > suffix.length)) { suffix = candidate; support = count; }
        }
        return `${letter}组${suffix.length >= 2 ? ` · ${suffix}` : ''}`;
      }
      return null;
    });
    const prefix = (a, b) => { let at = 0; while (at < Math.min(a.length, b.length) && a[at] === b[at]) at++; return a.slice(0, at).replace(/[\s\d\-_:：|｜(（[【]+$/g, '').trim(); };
    for (let index = 0; index < rows.length; index++) {
      if (labels[index]) continue;
      const base = names[index].replace(/\s*[（(](?:选|必|默认|推荐)[^）)]*[）)].*$/, '').trim();
      let best = '';
      for (let other = 0; other < rows.length; other++) {
        if (other === index || labels[other] && (choice[other] || /^[【\[]/.test(names[other]))) continue;
        const peer = names[other].replace(/\s*[（(](?:选|必|默认|推荐)[^）)]*[）)].*$/, '').trim();
        if (names[index] === names[other]) continue;
        const shared = prefix(base, peer);
        if (shared.length >= 2 && /[\p{L}]/u.test(shared) && shared.length > best.length) best = shared;
      }
      labels[index] = best || (names.filter(name => name === names[index]).length > 1 ? base : '未分组');
    }
    const counts = new Map(); labels.forEach(label => counts.set(label, (counts.get(label) || 0) + 1));
    const result = [], byGroup = new Map();
    rows.forEach((item, index) => {
      const label = counts.get(labels[index]) >= 2 ? labels[index] : '未分组', groupId = `regex:${label}`;
      let section = byGroup.get(groupId);
      if (!section) {
        section = { id: groupId, groupId, label, continuation: false, items: [] }; result.push(section); byGroup.set(groupId, section);
      }
      section.items.push(item);
    });
    return result;
  }
  const api = { validate, scripts, ensure, items, check, stage, add, insert, insertion, move, transferGroup, update, parse, groups };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PresetRegex = api;
})(typeof window !== 'undefined' ? window : globalThis);
