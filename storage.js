(() => {
  'use strict';
  const database = new Promise((resolve, reject) => {
    const request = indexedDB.open('preset-assembly', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspace');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(Error('草稿打开失败，请在浏览器设置中允许保存文件。'));
  });
  async function readRecord(name) {
    const db = await database;
    return new Promise((resolve, reject) => {
      const request = db.transaction('workspace').objectStore('workspace').get(name);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }
  async function writeRecord(name, value) {
    const db = await database;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('workspace', 'readwrite');
      transaction.objectStore('workspace').put(value, name);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || Error('草稿写入中断'));
    });
  }
  window.PresetDraft = { readRecord, writeRecord, read: () => readRecord('draft'), write: value => writeRecord('draft', value), readConnections: () => readRecord('ai-connections'), writeConnections: value => writeRecord('ai-connections', value), readPreferences: () => readRecord('ui-preferences'), writePreferences: value => writeRecord('ui-preferences', value) };
})();
