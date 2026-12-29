(function () {
'use strict';
function protectStructure(text, prefix = '__ST_KEEP_') {
  const parts = [];
  while (text.includes(prefix)) prefix += '_';
  const keep = value => {
    const token = `${prefix}${parts.length}__`;
    parts.push({ token, value });
    return token;
  };
  function protect(fragment, choices = false) {
    const pattern = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\r\n]+`|\$\{[^}\r\n]+\}|^#{1,6}[ \t]*Phase[ \t]*【[^】\r\n]+】|\{\{|<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|^\s*:::[^\s]*|::|\[\/?[A-Z][A-Z_\s·]*\]/gm;
    let out = '', last = 0, match;
    while ((match = pattern.exec(fragment)) !== null) {
      out += fragment.slice(last, match.index);
      if (match[0] === '{{') {
        let depth = 1, end = pattern.lastIndex;
        while (end < fragment.length && depth) {
          if (fragment.startsWith('{{', end)) { depth++; end += 2; }
          else if (fragment.startsWith('}}', end)) { depth--; end += 2; }
          else end++;
        }
        if (depth) throw new Error('原文存在未闭合的酒馆宏，请先检查该模块');
        const macro = fragment.slice(match.index, end);
        const header = macro.match(/^\{\{(?:random::|setvar::[^:}]+::)/);
        if (header) {
          out += keep(header[0]) + protect(macro.slice(header[0].length, -2), header[0] === '{{random::') + keep('}}');
        } else out += keep(macro);
        pattern.lastIndex = end;
      } else {
        out += match[0] === '::' && !choices ? match[0] : keep(match[0]);
      }
      last = pattern.lastIndex;
    }
    return out + fragment.slice(last);
  }
  return { text: protect(text), parts };
}

function sameLanguage(original, value) {
  const sourceHan = /\p{Script=Han}/u.test(original), sourceLatin = /\p{Script=Latin}/u.test(original);
  if (sourceLatin && !sourceHan) return /\p{Script=Latin}/u.test(value) && !/\p{Script=Han}/u.test(value);
  if (sourceHan && !sourceLatin) return /\p{Script=Han}/u.test(value) && !/\p{Script=Latin}/u.test(value);
  return true;
}

function parseLiteralJson(answer) {
  let source = answer.trim().replace(/^\uFEFF/, '');
  const fence = source.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) source = fence[1];
  try { return { data: JSON.parse(source), repairs: [] }; } catch (originalError) {
    // 实际日志出现字符串后附 .replace("字面量", "字面量")。
    // 仅静态读取 JSON 字符串并做一次字面替换，绝不执行返回的代码。
    function readString(start) {
      if (source[start] !== '"') throw originalError;
      let end = start + 1;
      while (end < source.length) {
        if (source[end] === '\\') { end += 2; continue; }
        if (source[end++] === '"') return { value: JSON.parse(source.slice(start, end)), end };
      }
      throw originalError;
    }
    let position = 0, normalized = '';
    const repairs = [];
    while (position < source.length) {
      if (source[position] !== '"') { normalized += source[position++]; continue; }
      let { value, end } = readString(position);
      position = end;
      while (true) {
        const head = source.slice(position).match(/^\s*\.replace\(\s*/);
        if (!head) break;
        const search = readString(position + head[0].length);
        const comma = source.slice(search.end).match(/^\s*,\s*/);
        if (!comma) throw originalError;
        const replacement = readString(search.end + comma[0].length);
        const close = source.slice(replacement.end).match(/^\s*\)/);
        if (!close) throw originalError;
        const matched = value.includes(search.value);
        value = value.replace(search.value, () => replacement.value);
        repairs.push({ search: search.value, replacement: replacement.value, matched });
        position = replacement.end + close[0].length;
      }
      normalized += JSON.stringify(value);
    }
    if (!repairs.length) throw originalError;
    return { data: JSON.parse(normalized), repairs };
  }
}

function modelText(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter(part => !part?.thought && !/reasoning|thinking/.test(part?.type || ''))
    .map(part => typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : part?.text?.value || '').join('');
}

function modelEnvelope(value) {
  if (!value || typeof value !== 'object') return null;
  const choice = value.choices?.find(choice => choice.index === 0) || value.choices?.[0];
  if (choice) {
    const message = choice.message || choice.delta || {};
    const calls = message.tool_calls;
    const argumentsText = calls?.length === 1 ? calls[0].function?.arguments || '' : calls?.length ? JSON.stringify(calls.map(call => call.function?.arguments || '')) : '';
    const text = modelText(message.content) || argumentsText || choice.text || '';
    return { text, finishReason: choice.finish_reason, usage: value.usage, delta: !!choice.delta };
  }
  if (Array.isArray(value.candidates)) {
    const candidate = value.candidates[0];
    const parts = candidate?.content?.parts || [];
    const argumentsData = parts.filter(part => part.functionCall?.args).map(part => part.functionCall.args);
    return { text: modelText(parts) || (argumentsData.length ? JSON.stringify(argumentsData.length === 1 ? argumentsData[0] : argumentsData) : ''), finishReason: candidate?.finishReason, usage: value.usageMetadata, delta: true };
  }
  if (value.type === 'response.output_text.delta') return { text: value.delta || '', delta: true };
  if (value.type === 'response.completed' && value.response) return modelEnvelope(value.response);
  const finishReason = value.status === 'incomplete' && value.incomplete_details?.reason === 'max_output_tokens' ? 'length' : undefined;
  if (typeof value.output_text === 'string') return { text: value.output_text, usage: value.usage, finishReason };
  if (Array.isArray(value.output) && value.output.some(output => output.type === 'message' || Array.isArray(output.content) && output.content.some(part => ['text', 'output_text'].includes(part.type)))) return { text: value.output.map(output => modelText(output.content)).join(''), usage: value.usage, finishReason };
  if (value.message?.content) return { text: modelText(value.message.content) };
  return null;
}

function joinModelEvents(events) {
  let fragments = '', complete = '', finishReason, usage;
  events.forEach(event => {
    const part = modelEnvelope(event);
    if (!part) return;
    if (part.delta) fragments += part.text; else if (part.text) complete = part.text;
    finishReason = part.finishReason || finishReason;
    usage = part.usage || usage;
  });
  if (!complete && !fragments) throw new Error('未找到可拼接的模型正文，原始响应已保留');
  return { text: complete || fragments, finishReason, usage };
}

function decodeModelResponse(raw) {
  let value = raw;
  if (typeof raw === 'string' && /^\s*(?:event:|data:)/.test(raw)) {
    const events = [];
    raw.split(/\r?\n\r?\n/).forEach(block => {
      const lines = block.split(/\r?\n/).filter(line => /^data:/.test(line)).map(line => line.slice(5).trim());
      if (!lines.length || lines.every(line => !line || line === '[DONE]')) return;
      try { events.push(JSON.parse(lines.join('\n'))); }
      catch {
        lines.filter(line => line && line !== '[DONE]').forEach(line => {
          try { events.push(JSON.parse(line)); } catch { throw new Error('流式片段不完整，无法无损拼接；原文已保存'); }
        });
      }
    });
    return joinModelEvents(events);
  }
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch { try { value = parseModelJson(value).data; } catch { return { text: value }; } }
  }
  if (Array.isArray(value) && value.length && value.every(event => modelEnvelope(event))) return joinModelEvents(value);
  for (let depth = 0; depth < 8; depth++) {
    const envelope = modelEnvelope(value);
    if (envelope) return envelope;
    if (typeof value === 'string') return { text: value };
    if (value && !Array.isArray(value) && !value.items && !value.role_names) {
      const keys = ['data', 'result', 'response', 'payload'].filter(key => value[key] !== undefined);
      if (keys.length === 1) { value = value[keys[0]]; continue; }
    }
    return { text: JSON.stringify(value) };
  }
  throw new Error('响应包裹层数过多，无法确定正文');
}

function extractJsonBlocks(source) {
  const blocks = [];
  let start = -1, depth = 0, quote = '', escape = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (start < 0) { if (character === '{' || character === '[') { start = index; depth = 1; } continue; }
    if (quote) {
      if (escape) escape = false;
      else if (character === '\\') escape = true;
      else if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '{' || character === '[') depth++;
    else if (character === '}' || character === ']') {
      if (--depth === 0) { blocks.push(source.slice(start, index + 1)); start = -1; }
    }
  }
  return blocks;
}

function parseModelJson(answer, depth = 0) {
  if (depth > 8) throw new Error('重复编码或包裹层数过多');
  if (answer && typeof answer === 'object') return { data: answer, repairs: [] };
  if (typeof answer !== 'string') throw new Error('模型正文必须是字符串或结构化对象');
  const source = answer.trim().replace(/^\uFEFF/, '');
  if (/^\s*(?:event:|data:)/.test(source)) {
    const decoded = decodeModelResponse(source);
    if (['MAX_TOKENS', 'length'].includes(decoded.finishReason)) throw new Error('流式输出已被接口标记为截断，未猜测补写');
    const parsed = parseModelJson(decoded.text, depth + 1);
    parsed.repairs.unshift({ kind: 'stream', description: '拼接流式正文' });
    return parsed;
  }
  let parsed;
  try { parsed = parseLiteralJson(source); }
  catch (originalError) {
    const fences = [...source.matchAll(/```(?:jsonc?|json5)?\s*([\s\S]*?)```/gi)].map(match => match[1]);
    const blocks = fences.length ? fences : extractJsonBlocks(source);
    if (blocks.length > 1 || blocks.length === 1 && blocks[0].length < source.length && !source.startsWith('{') && !source.startsWith('[')) {
      const values = blocks.map(block => parseModelJson(block, depth + 1));
      return { data: values.map(value => value.data), repairs: [{ kind: 'blocks', description: `提取 ${values.length} 个 JSON 区块` }, ...values.flatMap(value => value.repairs)] };
    }
    // 引号尚未闭合通常意味着正文被截断，不让修复器凭空补完字符串。
    let quote = '', escaped = false;
    for (let index = 0; index < source.length; index++) {
      const character = source[index];
      if (quote) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === quote) quote = '';
      } else if (source.startsWith('//', index)) {
        const end = source.indexOf('\n', index + 2); index = end < 0 ? source.length : end;
      } else if (source.startsWith('/*', index)) {
        const end = source.indexOf('*/', index + 2); index = end < 0 ? source.length : end + 1;
      } else if (character === '"' || character === "'") quote = character;
    }
    if (quote) throw new Error('JSON 字符串未闭合，疑似正文截断；未猜测补写');
    const repaired = JSONRepair.jsonrepair(source);
    parsed = { data: JSON.parse(repaired), repairs: [{ kind: 'jsonrepair', description: '归一化 JSON 引号、转义、逗号或拼接语法' }] };
  }
  while (typeof parsed.data === 'string') {
    if (parsed.data === source) throw new Error('正文不是可识别的结构化结果');
    const value = parseModelJson(parsed.data, depth + 1);
    if (typeof value.data === 'string' && value.data === parsed.data) throw new Error('正文不是可识别的结构化结果');
    parsed = { data: value.data, repairs: [...parsed.repairs, { kind: 'encoding', description: '解除重复 JSON 编码' }, ...value.repairs] };
  }
  return parsed;
}

function normalizeBatchSchema(data, context, repairs) {
  const items = [], roleNames = [], titles = [];
  const itemIndex = value => {
    const exact = context.queue.filter(item => item.identifier === value);
    if (exact.length === 1) return exact[0].index;
    const numeric = /^\d+$/.test(String(value)) ? Number(value) : NaN;
    if (context.queue.some(item => item.index === numeric)) return numeric;
    const matches = context.queue.filter(item => item.name === value);
    return matches.length === 1 ? matches[0].index : undefined;
  };
  const addItems = value => {
    if (context.phase === 'titles') return;
    if (typeof value === 'string') { const parsed = parseModelJson(value); repairs.push(...parsed.repairs); value = parsed.data; }
    const rows = Array.isArray(value) ? value : Object.entries(value || {}).map(([index, row]) => typeof row === 'string' ? { index, content: row } : { ...row, index: row.index ?? index });
    rows.forEach(row => {
      if (!row || typeof row !== 'object') return;
      const id = row.identifier ?? row.id;
      const index = id == null ? itemIndex(row.index ?? row.name) : context.queue.find(item=>item.identifier===String(id))?.index;
      items.push({ index, content: modelText(row.content ?? row.newContent ?? row.new_content ?? row.text ?? row.parts ?? row.chunks) });
    });
  };
  const addRoles = value => {
    if (context.phase === 'content') return;
    if (typeof value === 'string') { const parsed = parseModelJson(value); repairs.push(...parsed.repairs); value = parsed.data; }
    const rows = Array.isArray(value) ? value : Object.entries(value || {}).map(([index, row]) => typeof row === 'string' ? { index, newName: row } : { ...row, index: row.index ?? index });
    rows.forEach(row => {
      let index = row?.index ?? row?.oldName ?? row?.old_name;
      if (typeof index === 'string' && /^\d+$/.test(index)) index = Number(index);
      else if (typeof index === 'string') index = context.roles.find(role => role.oldNames.includes(index))?.index ?? index;
      roleNames.push({ index, newName: row?.newName ?? row?.new_name, newEpithet: row?.newEpithet ?? row?.new_epithet, newAlt:row?.newAlt });
    });
  };
  const addTitles = value => {
    if (context.phase === 'content') return;
    if (typeof value === 'string') { const parsed = parseModelJson(value); repairs.push(...parsed.repairs); value = parsed.data; }
    if (Array.isArray(value)) value.filter(row => row && typeof row === 'object').forEach(row => titles.push({ id: typeof row.id === 'string' ? row.id : undefined, index: itemIndex(row.index), headingIndex: Number(row.headingIndex), text: modelText(row.text ?? row.title), epithet: modelText(row.epithet) }));
  };
  function collect(value, depth = 0, collection = false) {
    if (depth > 8) throw new Error('结构包裹层数过多');
    if (typeof value === 'string') {
      const parsed = parseModelJson(value); repairs.push(...parsed.repairs); collect(parsed.data, depth + 1); return;
    }
    if (Array.isArray(value)) {
      if (value.length && value.every(row => row && typeof row === 'object' && ('newName' in row || 'new_name' in row))) addRoles(value);
      else if (value.length && value.every(row => row && typeof row === 'object' && ('headingIndex' in row || 'epithet' in row || typeof row.id === 'string' && row.id.startsWith('title_')))) addTitles(value);
      else if (value.every(row => row && typeof row === 'object' && ['content', 'text', 'newContent', 'new_content', 'parts', 'chunks'].some(key => key in row))) addItems(value);
      else value.forEach(row => collect(row, depth + 1, true));
      return;
    }
    if (!value || typeof value !== 'object') throw new Error('未找到结构化改写结果');
    if (typeof value.modelOutput === 'string') { collect(value.editedOutput || value.modelOutput, depth + 1); return; }
    const envelope = modelEnvelope(value);
    if (['MAX_TOKENS', 'length'].includes(envelope?.finishReason)) throw new Error('接口包裹中的正文已被标记为截断，未猜测补写');
    if (envelope?.text) { collect(envelope.text, depth + 1); repairs.push({ kind: 'envelope', description: '提取接口包裹中的正文' }); return; }
    const roleValue = value.role_names ?? value.roleNames;
    const itemValue = value.items ?? value.results ?? value.prompts ?? (Array.isArray(value.output) ? value.output : undefined);
    if (roleValue !== undefined || itemValue !== undefined || value.titles !== undefined) {
      if (roleValue !== undefined) addRoles(roleValue);
      if (itemValue !== undefined) addItems(itemValue);
      if (value.titles !== undefined) addTitles(value.titles);
      return;
    }
    if (['index', 'identifier', 'id'].some(key => key in value) && ['content', 'text', 'newContent', 'new_content', 'parts', 'chunks'].some(key => key in value)) { addItems([value]); return; }
    const wrappers = ['data', 'result', 'response', 'payload', 'output'].filter(key => value[key] !== undefined);
    if (!wrappers.length && collection) { repairs.push({ kind: 'metadata', description: '忽略拼接区块中不含改写条目的说明数据' }); return; }
    if (wrappers.length !== 1) throw new Error('响应包含多个或未知数据区，不能确定采用哪一份');
    collect(value[wrappers[0]], depth + 1);
    repairs.push({ kind: 'wrapper', description: `拆开 ${wrappers[0]} 数据包裹` });
  }
  collect(data);
  if (!roleNames.length && context.roles.every(role => role.newName)) context.roles.forEach(role => roleNames.push({ index: role.index, newName: role.newName }));
  const dedupe = rows => {
    const seen = new Set();
    return rows.filter(row => { const key = JSON.stringify(row); if (seen.has(key)) { repairs.push({ kind: 'duplicate', description: '合并内容相同的重复片段' }); return false; } seen.add(key); return true; });
  };
  const normalized = { role_names: dedupe(roleNames), items: dedupe(items), titles: dedupe(titles) };
  if (JSON.stringify(data) !== JSON.stringify(normalized)) repairs.push({ kind: 'schema', description: '按当前条目身份归一化字段、编号和分段结构' });
  return normalized;
}


window.ReforgeCodec = {protectStructure, sameLanguage, decodeModelResponse, parseModelJson, normalizeBatchSchema};
})();
