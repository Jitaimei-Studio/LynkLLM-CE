/* ==========================================================================
   LynkLLM CE — 对话列表（侧边栏）
   ========================================================================== */
(function (global) {
  'use strict';

  var _UI = UI,
    $ = _UI.$,
    $$ = _UI.$$,
    el = _UI.el,
    clear = _UI.clear,
    Toast = _UI.Toast,
    Popover = _UI.Popover,
    Confirm = _UI.Confirm;
  var List = {
    query: ''
  };
  function T(k) {
    var _global$I18N;
    for (var _len = arguments.length, a = new Array(_len > 1 ? _len - 1 : 0), _key = 1; _key < _len; _key++) {
      a[_key - 1] = arguments[_key];
    }
    return (_global$I18N = global.I18N).t.apply(_global$I18N, [k].concat(a));
  }

  /* ---------- 渲染 ---------- */
  function render() {
    var box = $('#convList');
    if (!box) return;
    clear(box);
    var all = Store.getConversations().sort(compareConversations);
    var q = List.query.trim().toLowerCase();
    var list = all;
    if (q) {
      list = all.filter(function (c) {
        var title = (c.title || '').toLowerCase();
        if (title.indexOf(q) >= 0) return true;
        // 附带搜索首条消息，提升命中率
        var first = c.messages.find(function (m) {
          return m.role === 'user';
        });
        return first && String(first.content || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    if (!list.length) {
      box.appendChild(el('div', {
        class: 'empty-inline',
        style: {
          margin: '14px 6px',
          border: 'none'
        }
      }, [el('i', {
        class: 'bi ' + (q ? 'bi-search' : 'bi-chat-square-text')
      }), el('div', {
        text: q ? T('searchNoResult') : T('listEmpty')
      })]));
      return;
    }

    // 分组：置顶区永远在最上面（不参与日期分桶）
    var pinned = list.filter(function (c) {
      return c.pinned;
    });
    var rest = list.filter(function (c) {
      return !c.pinned;
    });
    if (pinned.length) {
      box.appendChild(el('div', {
        class: 'conv-group-label is-pinned',
        text: T('pinnedSection')
      }));
      pinned.forEach(function (c) {
        return box.appendChild(buildItem(c));
      });
    }
    var groups = groupByDate(rest);
    groups.forEach(function (g) {
      if (g.items.length > 1 || groups.length > 1 || pinned.length) {
        box.appendChild(el('div', {
          class: 'conv-group-label',
          text: g.label
        }));
      }
      g.items.forEach(function (c) {
        return box.appendChild(buildItem(c));
      });
    });
  }

  /**
   * 会话排序：置顶的排在最前，置顶区内部按「最近置顶」倒序，其余按更新时间倒序。
   */
  function compareConversations(a, b) {
    var pa = a.pinned ? 1 : 0,
      pb = b.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;
    if (pa === 1) return (b.pinnedAt || 0) - (a.pinnedAt || 0);
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  }
  function groupByDate(list) {
    var now = new Date();
    var startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = 864e5;
    var buckets = [{
      key: 'today',
      label: T('today'),
      items: []
    }, {
      key: 'yesterday',
      label: T('yesterday'),
      items: []
    }, {
      key: 'week',
      label: T('last7Days'),
      items: []
    }, {
      key: 'month',
      label: T('last30Days'),
      items: []
    }, {
      key: 'older',
      label: T('earlier'),
      items: []
    }];
    list.forEach(function (c) {
      var t = c.updatedAt || c.createdAt || 0;
      var idx;
      if (t >= startOfToday) idx = 0;else if (t >= startOfToday - day) idx = 1;else if (t >= startOfToday - 7 * day) idx = 2;else if (t >= startOfToday - 30 * day) idx = 3;else idx = 4;
      buckets[idx].items.push(c);
    });
    return buckets.filter(function (b) {
      return b.items.length;
    });
  }
  function buildItem(conv) {
    var isActive = conv.id === Chat.convId;
    var item = el('div', {
      class: 'conv-item' + (isActive ? ' active' : ''),
      dataset: {
        id: conv.id
      },
      role: 'button',
      tabindex: '0'
    });
    item.appendChild(el('i', {
      class: 'conv-item-icon bi ' + (conv.pinned ? 'bi-pin-angle-fill' : 'bi-chat-square-text')
    }));
    if (conv.pinned) item.classList.add('pinned');
    var title = conv.title || T('untitled');
    var metaBits = [I18N.formatTime(conv.updatedAt || conv.createdAt)];
    if (conv.messages.length) metaBits.push(T('msgCount', conv.messages.length));
    var body = el('div', {
      class: 'conv-item-body'
    }, [el('div', {
      class: 'conv-item-title',
      text: title,
      title: title
    }), el('div', {
      class: 'conv-item-meta',
      text: metaBits.join(' · ')
    })]);
    item.appendChild(body);
    var actions = el('div', {
      class: 'conv-item-actions'
    });
    var btnMore = el('button', {
      class: 'icon-btn tiny',
      type: 'button',
      title: T('more'),
      'aria-label': T('more')
    }, [el('i', {
      class: 'bi bi-three-dots-vertical'
    })]);
    btnMore.addEventListener('click', function (e) {
      e.stopPropagation();
      openMorePopover(btnMore, conv);
    });
    actions.appendChild(btnMore);
    item.appendChild(actions);
    item.addEventListener('click', function () {
      return Chat.setConversation(conv.id);
    });
    item.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        Chat.setConversation(conv.id);
      }
    });
    return item;
  }

  /* ---------- 重命名（内联输入） ---------- */
  function openRenamePopover(anchor, conv) {
    var box = el('div');
    box.appendChild(el('div', {
      class: 'popover-label',
      text: T('rename')
    }));
    var input = el('input', {
      class: 'input',
      type: 'text',
      value: conv.title || '',
      style: {
        margin: '4px 4px 8px',
        width: 'calc(100% - 8px)'
      },
      placeholder: T('untitled')
    });
    box.appendChild(input);
    var row = el('div', {
      style: {
        display: 'flex',
        gap: '6px',
        padding: '0 4px 4px'
      }
    });
    var btnOk = el('button', {
      class: 'btn primary sm',
      type: 'button',
      text: T('save'),
      style: {
        flex: '1'
      }
    });
    var btnCancel = el('button', {
      class: 'btn sm',
      type: 'button',
      text: T('cancel'),
      style: {
        flex: '1'
      }
    });
    row.appendChild(btnOk);
    row.appendChild(btnCancel);
    box.appendChild(row);
    function commit() {
      var v = input.value.trim();
      if (!v) return;
      var fresh = Store.getConversation(conv.id);
      if (!fresh) return;
      fresh.title = v;
      fresh.titleAuto = false;
      Store.upsertConversation(fresh);
      Popover.close();
      render();
      if (global.App) App.onConversationChanged();
      Toast.success(T('renamed'));
    }
    btnOk.addEventListener('click', commit);
    btnCancel.addEventListener('click', function () {
      return Popover.close();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        Popover.close();
      }
      e.stopPropagation();
    });
    Popover.open(anchor, box, {
      align: 'end',
      width: 240
    });
    setTimeout(function () {
      input.focus();
      input.select();
    }, 40);
  }

  /* ---------- 更多操作 ---------- */
  /** 置顶 / 取消置顶（写回 store 后重排列表） */
  function togglePin(conv) {
    var fresh = Store.getConversation(conv.id);
    if (!fresh) return;
    fresh.pinned = !fresh.pinned;
    // 置顶时间只在「本次置顶」时刷新；取消置顶清零，避免残留旧值影响重新置顶的顺序
    fresh.pinnedAt = fresh.pinned ? Date.now() : 0;
    Store.upsertConversation(fresh);
    render();
    if (global.App) App.onConversationChanged();
    Toast.success(fresh.pinned ? T('pinned') : T('unpinned'));
  }
  function openMorePopover(anchor, conv) {
    var box = el('div');
    var mk = function mk(icon, label, cls, fn) {
      var b = el('button', {
        class: 'menu-item ' + (cls || ''),
        type: 'button'
      }, [el('i', {
        class: 'bi ' + icon
      }), document.createTextNode(label)]);
      b.addEventListener('click', function () {
        Popover.close();
        fn();
      });
      return b;
    };
    box.appendChild(mk(conv.pinned ? 'bi-pin-angle-fill' : 'bi-pin-angle', conv.pinned ? T('unpin') : T('pin'), '', function () {
      return togglePin(conv);
    }));
    box.appendChild(mk('bi-pencil', T('rename'), '', function () {
      // 菜单关闭后，以对话项本身作为锚点弹出重命名输入
      var node = $('.conv-item[data-id="' + conv.id + '"] .conv-item-actions .icon-btn') || $('.conv-item[data-id="' + conv.id + '"]');
      if (node) setTimeout(function () {
        return openRenamePopover(node, conv);
      }, 0);
    }));
    var copyLabel = global.I18N.lang === 'en' ? 'Copy title' : '复制标题';
    box.appendChild(mk('bi-clipboard', copyLabel, '', function () {
      UI.copyText(conv.title || T('untitled'));
    }));
    var exportLabel = global.I18N.lang === 'en' ? 'Export chat' : '导出该对话';
    box.appendChild(mk('bi-box-arrow-up', exportLabel, '', function () {
      exportConversation(conv);
    }));
    box.appendChild(el('div', {
      class: 'popover-sep'
    }));
    box.appendChild(mk('bi-trash3', T('delete'), 'danger', function () {
      return deleteConversation(conv);
    }));
    Popover.open(anchor, box, {
      align: 'end'
    });
  }

  /**
   * 侧栏菜单里的「导出对话」。
   *
   * ⚠️⚠️ 第 22 轮修 bug④：这里原来**自己拼一个 JSON 文件**下载 ——
   * 和设置页的 Markdown 导出是**两套实现**，所以用户从侧栏导出拿到的永远是 .json
   * （上一轮只改了 Settings.exportConversation，漏了这一处）。
   * 现在统一走 `Settings.exportConversation(id)`：Markdown + 强制确认 + 图片上传，
   * 只有一套逻辑，不会再出现「改了一处、另一处还是旧的」。
   */
  function exportConversation(conv) {
    if (!conv) return;
    if (global.Settings && Settings.exportConversation) {
      Settings.exportConversation(conv.id);
      return;
    }
    Toast.error(T('exported')); // 理论上到不了这里（Settings 一定已加载）
  }
  function deleteConversation(conv) {
    var prefs = Store.getConfirmPrefs();
    var doDelete = function doDelete() {
      // 一并清理该对话生成的图片 / 音频（存在 IndexedDB 中，不清理会一直占用空间）
      var imgIds = [];
      var audioIds = [];
      (conv.messages || []).forEach(function (m) {
        if (Array.isArray(m.images)) m.images.forEach(function (i) {
          if (i && i.id) imgIds.push(i.id);
        });
        if (Array.isArray(m.audios)) m.audios.forEach(function (a) {
          if (a && a.id) audioIds.push(a.id);
        });
      });
      if (global.ImageStore && imgIds.length) ImageStore.removeMany(imgIds);
      if (global.AudioStore && audioIds.length) AudioStore.removeMany(audioIds);
      Store.deleteConversation(conv.id);
      var remaining = Store.getConversations().sort(function (a, b) {
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      if (Chat.convId === conv.id) {
        if (remaining.length) Chat.setConversation(remaining[0].id);else {
          Chat.convId = '';
          Store.setActiveId('');
          Chat.renderMessages();
          if (global.App) App.onConversationChanged();
        }
      }
      render();
      Toast.success(T('convDeleted'));
    };
    if (prefs.deleteConversation) {
      doDelete();
      return;
    }
    Confirm.ask({
      title: T('deleteConvTitle'),
      text: T('deleteConvText', conv.title || T('untitled')),
      okText: T('delete'),
      noAskKey: 'deleteConversation'
    }).then(function (r) {
      if (!r.confirmed) return;
      if (r.noAsk && r.noAsk.value) Store.setConfirmPref(r.noAsk.key, true);
      doDelete();
    });
  }

  /* ---------- 事件 ---------- */
  function bind() {
    var input = $('#searchInput');
    var clearBtn = $('#btnClearSearch');
    if (input) {
      var onInput = UI.debounce(function () {
        List.query = input.value;
        if (clearBtn) clearBtn.hidden = !input.value;
        render();
      }, 150);
      input.addEventListener('input', onInput);
      input.addEventListener('search', onInput);
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          input.value = '';
          List.query = '';
          render();
          if (clearBtn) clearBtn.hidden = true;
        }
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (input) input.value = '';
        List.query = '';
        clearBtn.hidden = true;
        render();
        if (input) input.focus();
      });
    }
    var btnNew = $('#btnNewChat');
    if (btnNew) btnNew.addEventListener('click', function () {
      // 新对话先不写入列表，等用户发出第一条消息后再出现
      Chat.startNewChat();
      var ta = $('#input');
      if (ta) ta.focus();
      App.closeSidebarOnMobile();
    });
  }
  List.render = render;
  List.bind = bind;
  List.deleteConversation = deleteConversation;
  List.compareConversations = compareConversations;
  List.togglePin = togglePin;
  global.ConvList = List;
})(window);