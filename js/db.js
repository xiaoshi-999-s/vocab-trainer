/* ============================================================================
   本地存储：IndexedDB（全部数据只保存在本机浏览器中）
   stores: decks / cards / logs / kv
   ============================================================================ */
(function () {
  'use strict';
  const VT = (window.VT = window.VT || {});
  const DB_NAME = 'vocab-trainer';
  const VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('当前浏览器不支持 IndexedDB'));
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('decks')) db.createObjectStore('decks', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('cards')) {
          const s = db.createObjectStore('cards', { keyPath: 'id' });
          s.createIndex('deckId', 'deckId');
        }
        if (!db.objectStoreNames.contains('logs')) {
          const s = db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
          s.createIndex('cardId', 'cardId');
        }
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('数据库被其他标签页占用，请关闭其他标签页后重试'));
    });
    return dbp;
  }

  function write(store, fn) {
    return open().then(
      (db) =>
        new Promise((resolve, reject) => {
          const t = db.transaction(store, 'readwrite');
          let out;
          t.oncomplete = () => resolve(out);
          t.onerror = () => reject(t.error);
          t.onabort = () => reject(t.error || new Error('事务中止'));
          out = fn(t.objectStore(store));
          if (out && typeof out === 'object' && 'onsuccess' in out) {
            const req = out;
            req.onsuccess = () => { out = req.result; };
          }
        })
    );
  }

  VT.db = {
    open,
    getAll(store) {
      return open().then(
        (db) =>
          new Promise((resolve, reject) => {
            const r = db.transaction(store).objectStore(store).getAll();
            r.onsuccess = () => resolve(r.result || []);
            r.onerror = () => reject(r.error);
          })
      );
    },
    put(store, obj) { return write(store, (s) => { s.put(obj); }); },
    putMany(store, arr) { return write(store, (s) => { arr.forEach((o) => s.put(o)); }); },
    add(store, obj) { return write(store, (s) => s.add(obj)); },
    del(store, key) { return write(store, (s) => { s.delete(key); }); },
    delMany(store, keys) { return write(store, (s) => { keys.forEach((k) => s.delete(k)); }); },
    clear(store) { return write(store, (s) => { s.clear(); }); },
    delLogsForCards(idSet) {
      return write('logs', (s) => {
        const cur = s.openCursor();
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return;
          if (idSet.has(c.value.cardId)) c.delete();
          c.continue();
        };
      });
    },
    getKV(key) {
      return open().then(
        (db) =>
          new Promise((resolve, reject) => {
            const r = db.transaction('kv').objectStore('kv').get(key);
            r.onsuccess = () => resolve(r.result ? r.result.value : undefined);
            r.onerror = () => reject(r.error);
          })
      );
    },
    setKV(key, value) { return write('kv', (s) => { s.put({ key, value }); }); },
  };
})();
