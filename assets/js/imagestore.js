/* ==========================================================================
   LynkLLM CE — 生成图片的本地存储（IndexedDB）
   为什么不用 localStorage：生成的图片体积较大，localStorage 配额只有几 MB，
   而服务商返回的图片链接往往只有几小时到一天的有效期。
   因此这里把图片以 dataURL 形式落盘到 IndexedDB，并提供内存缓存让渲染保持同步。
   ========================================================================== */
(function (global) {
  'use strict';

  var DB_NAME = 'lynkllm-ce';
  var DB_VERSION = 1;
  var STORE = 'images';
  var dbPromise = null;
  var available = true;

  /** 内存缓存：id -> dataURL（让已加载过的图片可以同步渲染） */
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
      console.warn('[imagestore] IndexedDB 不可用，图片将只保留在当前会话内存中：', err && err.message);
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
      console.warn('[imagestore] 事务失败：', err && err.message);
      return null;
    });
  }
  function wrap(request) {
    return {
      __req: request
    };
  }

  /* ---------------------------------------------------------------------- */

  /**
   * 保存图片
   * @param {string} id 图片 id
   * @param {string} dataUrl dataURL 字符串
   * @param {object} [meta] { conversationId, messageId, name, mime, width, height, prompt }
   * @returns {Promise<boolean>}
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

  /** 批量删除 */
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

  /** 清空全部图片 */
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

  /** 统计：{ count, bytes } */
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
   * 把渲染结果里还没有 src 的图片补上（页面刷新后从 IndexedDB 重新加载）
   * @param {HTMLElement} root
   */
  function hydrate(root) {
    if (!root) return Promise.resolve();
    var pending = Array.prototype.slice.call(root.querySelectorAll('img[data-image-id]')).filter(function (img) {
      return !img.getAttribute('src');
    });
    if (!pending.length) return Promise.resolve();
    return Promise.all(pending.map(function (img) {
      var id = img.getAttribute('data-image-id');
      return get(id).then(function (src) {
        if (!src) {
          img.closest('.gen-image') && img.closest('.gen-image').classList.add('is-missing');
          return;
        }
        img.setAttribute('src', src);
        var holder = img.closest('.gen-image');
        if (holder) holder.classList.add('is-ready');
      });
    }));
  }

  /** 导出为可下载的文件名 */
  function fileName(id, ext) {
    var d = new Date();
    var p = function p(n) {
      return String(n).padStart(2, '0');
    };
    return 'lynkllm-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '-' + String(id).slice(-6) + '.' + (ext || 'png');
  }

  /** dataURL → 扩展名 */
  function extOf(dataUrl, mime) {
    var m = String(mime || (String(dataUrl || '').match(/^data:([^;,]+)/) || [])[1] || 'image/png');
    if (/jpeg|jpg/i.test(m)) return 'jpg';
    if (/webp/i.test(m)) return 'webp';
    if (/gif/i.test(m)) return 'gif';
    return 'png';
  }

  /** 补全文件扩展名（用户给的名字可能不带后缀） */
  function withExt(name, ext) {
    var n = String(name || '').trim();
    var safe = n.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    if (!safe) return '';
    return /\.(png|jpe?g|webp|gif|bmp)$/i.test(safe) ? safe : safe + '.' + ext;
  }

  /** 清空内存缓存（用于释放内存或模拟冷启动） */
  function dropCache() {
    cache.clear();
  }

  /**
   * 触发下载
   * @param {string} id 图片 id
   * @param {string} [name] 自定义文件名（可不带扩展名）
   * @param {string} [mime]
   */
  function download(id, name, mime) {
    return get(id).then(function (dataUrl) {
      if (!dataUrl) {
        UI.Toast.error(I18N.t('imageMissing'));
        return false;
      }
      var ext = extOf(dataUrl, mime);
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = withExt(name, ext) || fileName(id, ext);
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        return a.remove();
      }, 300);
      return true;
    });
  }

  /** 兜底：把图片放到新标签页（部分浏览器对 dataURL 下载有限制时） */
  function openInTab(id) {
    return get(id).then(function (dataUrl) {
      if (!dataUrl) {
        UI.Toast.error(I18N.t('imageMissing'));
        return false;
      }
      var w = global.open();
      if (w) {
        w.document.write('<title>image</title><img src="' + dataUrl + '" style="max-width:100%">');
        w.document.close();
      }
      return true;
    });
  }
  global.ImageStore = {
    save: save,
    get: get,
    getCached: getCached,
    removeMany: removeMany,
    clear: clear,
    stats: stats,
    list: list,
    hydrate: hydrate,
    download: download,
    openInTab: openInTab,
    extOf: extOf,
    withExt: withExt,
    fileName: fileName,
    dropCache: dropCache,
    get available() {
      return available;
    },
    get cacheSize() {
      return cache.size;
    }
  };
})(window);