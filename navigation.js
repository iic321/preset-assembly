(function (root) {
  'use strict';
  const C = typeof module !== 'undefined' && module.exports ? require('./core.js') : root.PresetCore;
  function catalog(doc) {
    if (!doc) return { groups: [], categories: [], descriptions: new Map() };
    const regions = C.regions(doc);
    const native = regions.filter(group => group.schema.type !== 'section');
    const groups = (native.some(g => !g.id.startsWith('members:assembly-')) ? native : regions).map(group => ({
      id: group.id, label: group.label, source: group.schema.type === 'section' ? '标签区域' : '预设分组',
      beforeKey: !group.indices.length ? doc.items[group.index]?.key : undefined,
      keys: group.indices.map(index => doc.items[index].key)
    }));
    const assigned = new Set(groups.flatMap(group => group.keys));
    const ungrouped = doc.items.filter(item => !assigned.has(item.key));
    if (ungrouped.length) groups.push({ id: 'ungrouped', label: '未分组', source: '未分组', keys: ungrouped.map(item => item.key) });
    const counts = new Map();
    const descriptions = new Map();
    for (const item of doc.items) {
      const info = C.describe(item); descriptions.set(item.key, info);
      counts.set(info.category, (counts.get(info.category) || 0) + 1);
    }
    return { groups, descriptions, categories: [...counts].map(([label, count]) => ({ label, count })) };
  }
  function filter(doc, catalog, { query = '', group = '', category = '', status = '' } = {}) {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length && !group && !category && !status) return doc?.items || [];
    const groupKeys = group ? new Set(catalog.groups.find(candidate => candidate.id === group)?.keys || []) : null;
    return (doc?.items || []).filter(item => {
      if (groupKeys && !groupKeys.has(item.key)) return false;
      const type = category || words.length ? (catalog.descriptions.get(item.key) || C.describe(item)).category : '';
      if (category && type !== category) return false;
      if (status === 'enabled' && (!item.listed || item.meta.enabled === false || item.missing)) return false;
      if (status === 'disabled' && (!item.listed || item.meta.enabled !== false)) return false;
      if (status === 'unlisted' && item.listed) return false;
      if (!words.length) return true;
      const text = `${item.prompt.name || ''}\n${item.prompt.content || ''}\n${type}\n${(item.context || []).map(group => group.label).join('\n')}\n${JSON.stringify(item.prompt.tags || [])}`.toLocaleLowerCase();
      return words.every(word => text.includes(word));
    });
  }
  function sections(items, catalog) {
    const membership = new Map();
    for (const group of catalog.groups) for (const key of group.keys) {
      const old = membership.get(key);
      if (!old || group.keys.length < old.keys.length) membership.set(key, group);
    }
    const result = [], runs = new Map();
    for (const item of items) {
      const group = membership.get(item.key) || { id: 'ungrouped', label: '未分组' };
      let section = result.at(-1);
      if (!section || section.groupId !== group.id) {
        const run = runs.get(group.id) || 0; runs.set(group.id, run + 1);
        section = { id: `${group.id}:${run}`, groupId: group.id, label: group.label, continuation: run > 0, items: [] };
        result.push(section);
      }
      section.items.push(item);
    }
    return result;
  }
  function dropIndex(items, key, nextKey, sameList) {
    const next = nextKey ? items.findIndex(item => item.key === nextKey) : items.length;
    if (next < 0) throw Error('拖入位置已变化，请重新拖动。');
    const old = sameList ? items.findIndex(item => item.key === key) : -1;
    return next - (old >= 0 && old < next ? 1 : 0);
  }
  const api = { catalog, filter, sections, dropIndex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PresetNavigation = api;
})(typeof window !== 'undefined' ? window : globalThis);
