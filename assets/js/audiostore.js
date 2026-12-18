/* ==========================================================================
   LynkLLM CE — 合成语音的本地存储（IndexedDB）
   与生成图片同理：音频体积不小（数秒 WAV 可达数百 KB），localStorage 放不下，
   因此以 dataURL 形式落盘到 IndexedDB，并提供内存缓存让渲染保持同步。
   使用独立数据库，避免与 ImageStore 的版本升级互相冲突。
   ========================================================================== */
(function (global) {
  'use strict';

  var DB_NAME = 'lynkllm-ce-audio';
  var DB_VERSION = 1;
  var STORE = 'audio';
  var dbPromise = null;
  var available = true;

  /** 内存缓存：id -> dataURL（让本次会话内已合成的音频可以同步渲染） */
  var cache = new Map();
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var req;
      try {
        if (!global.indexedDB) throw new Error('IndexedDB unavailable');
        req = global.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        available = false;
        reject(e);
        return;
      }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, {
            keyPath: 'id'
          });
        }
      };
      req.onsuccess = function () {
        return resolve(req.result);
      };
      req.onerror = function () {
        available = false;
        reject(req.error);
      };
      req.onblocked = function () {
        available = false;
        reject(new Error('blocked'));
      };
    }).catch(function (err) {
      console.warn('[audiostore] IndexedDB 不可用，音频将只保留在当前会话内存中：', err && err.message);
      return null;
    });
    return dbPromise;
  }
  function tx(mode, fn) {
    return openDB().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve, reject) {
        var t;
        try {
          t = db.transaction(STORE, mode);
        } catch (e) {
          reject(e);
          return;
        }
        var store = t.objectStore(STORE);
        var result;
        try {
          result = fn(store);
        } catch (e) {
          reject(e);
          return;
        }
        t.oncomplete = function () {
          return resolve(result && result.__req ? result.__req.result : result);
        };
        t.onerror = function () {
          return reject(t.error);
        };
        t.onabort = function () {
          return reject(t.error);
        };
      });
    }).catch(function (err) {
      console.warn('[audiostore] 事务失败：', err && err.message);
      return null;
    });
  }
  function wrap(request) {
    return {
      __req: request
    };
  }

  /**
   * 保存音频
   * @param {string} id
   * @param {string} dataUrl
   * @param {object} [meta] { conversationId, messageId, text, ttsModelId, ttsModelName, voice, format, mime, transcript }
   */
  function save(id, dataUrl, meta) {
    if (!id || !dataUrl) return Promise.resolve(false);
    cache.set(id, dataUrl);
    var record = Object.assign({
      id: id,
      dataUrl: dataUrl,
      bytes: Math.round(dataUrl.length * 0.75),
      createdAt: Date.now()
    }, meta || {});
    return tx('readwrite', function (store) {
      return wrap(store.put(record));
    }).then(function (r) {
      return r !== null;
    });
  }

  /** 读取（先内存缓存，再 IndexedDB） */
  function get(id) {
    if (!id) return Promise.resolve(null);
    if (cache.has(id)) return Promise.resolve(cache.get(id));
    return tx('readonly', function (store) {
      return wrap(store.get(id));
    }).then(function (rec) {
      if (rec && rec.dataUrl) {
        cache.set(id, rec.dataUrl);
        return rec.dataUrl;
      }
      return null;
    });
  }

  /** 同步读取（仅内存缓存，用于首屏渲染） */
  function getCached(id) {
    return cache.get(id) || null;
  }
  function removeMany(ids) {
    var list = (ids || []).filter(Boolean);
    list.forEach(function (id) {
      return cache.delete(id);
    });
    if (!list.length) return Promise.resolve(true);
    return tx('readwrite', function (store) {
      list.forEach(function (id) {
        return store.delete(id);
      });
      return true;
    }).then(function (r) {
      return r !== null;
    });
  }

  /**
   * 关闭当前连接。
   * deleteDatabase 会被「本页自己持有的连接」阻塞：不先关掉，onblocked 会被触发、
   * 删除请求一直挂起 —— 此后写入的数据会在页面关闭时被这个挂起的删除一起抹掉。
   */
  function closeDB() {
    return Promise.resolve(dbPromise).then(function (db) {
      try {
        if (db) db.close();
      } catch (e) {/* noop */}
      dbPromise = null;
    }).catch(function () {
      dbPromise = null;
    });
  }
  function clear() {
    cache.clear();
    if (!global.indexedDB) return Promise.resolve(true);
    return closeDB().then(function () {
      return new Promise(function (resolve) {
        var req;
        try {
          req = global.indexedDB.deleteDatabase(DB_NAME);
        } catch (e) {
          resolve(false);
          return;
        }
        req.onsuccess = function () {
          dbPromise = null;
          resolve(true);
        };
        req.onerror = function () {
          dbPromise = null;
          resolve(false);
        };
        req.onblocked = function () {
          dbPromise = null;
          resolve(false);
        };
      });
    });
  }
  function stats() {
    return tx('readonly', function (store) {
      return wrap(store.getAll());
    }).then(function (list) {
      if (!list) return {
        count: cache.size,
        bytes: 0,
        available: available
      };
      var bytes = 0;
      list.forEach(function (r) {
        bytes += Number(r.bytes) || 0;
      });
      return {
        count: list.length,
        bytes: bytes,
        available: available
      };
    });
  }

  /** 列出全部记录（导出备份用），失败时返回空数组而不是抛错 */
  function list() {
    return tx('readonly', function (store) {
      return wrap(store.getAll());
    }).then(function (recs) {
      return recs || [];
    }).catch(function () {
      return [];
    });
  }

  /**
   * 把渲染结果里还没有 src 的音频补上（页面刷新后从 IndexedDB 重新加载）
   * @param {HTMLElement} root
   */
  function hydrate(root) {
    if (!root) return Promise.resolve();
    var pending = Array.prototype.slice.call(root.querySelectorAll('audio[data-audio-id]')).filter(function (a) {
      return !a.getAttribute('src');
    });
    if (!pending.length) return Promise.resolve();
    return Promise.all(pending.map(function (a) {
      var id = a.getAttribute('data-audio-id');
      return get(id).then(function (src) {
        var holder = a.closest('.msg-audio');
        if (!src) {
          if (holder) holder.classList.add('is-missing');
          return;
        }
        a.setAttribute('src', src);
        if (holder) {
          holder.classList.remove('is-pending');
          holder.classList.add('is-ready');
        }
      });
    }));
  }

  /** 清空内存缓存 */
  function dropCache() {
    cache.clear();
  }

  /** 触发下载 */
  function download(id, name, ext) {
    return get(id).then(function (dataUrl) {
      if (!dataUrl) {
        UI.Toast.error(I18N.t('audioMissing'));
        return false;
      }
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = name || 'lynkllm-audio-' + String(id).slice(-6) + '.' + (ext || 'wav');
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        return a.remove();
      }, 300);
      return true;
    });
  }

  /** dataURL → 扩展名 */
  function extOf(dataUrl, mime) {
    var m = String(mime || (String(dataUrl || '').match(/^data:([^;,]+)/) || [])[1] || 'audio/wav');
    if (/mpeg|mp3/i.test(m)) return 'mp3';
    if (/ogg/i.test(m)) return 'ogg';
    if (/webm/i.test(m)) return 'webm';
    return 'wav';
  }
  global.AudioStore = {
    save: save,
    get: get,
    getCached: getCached,
    removeMany: removeMany,
    clear: clear,
    stats: stats,
    list: list,
    hydrate: hydrate,
    download: download,
    extOf: extOf,
    dropCache: dropCache,
    get available() {
      return available;
    },
    get cacheSize() {
      return cache.size;
    }
  };
})(window);