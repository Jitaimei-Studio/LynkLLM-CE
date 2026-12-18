/* ==========================================================================
   LynkLLM CE — Service Worker（PWA 离线支持）
   策略：
   - 应用外壳（HTML/CSS/JS/图标）：预缓存，安装即可离线打开
   - 导航请求：网络优先，失败时回退到缓存的 index.html
   - 同源静态资源：网络优先 + 缓存兜底（pwa 更新及时、离线可用）
   - 离线资源：第三方库 / 字体 / 品牌图标全部在 assets/vendor/，随外壳一起预缓存
   - 白名单第三方主机（仅剩不蒜子统计脚本）：stale-while-revalidate
   - 其余跨域请求（模型 API、Tavily、Pyodide 等）：直连或走各自专用缓存
   全部使用相对路径，方便部署在任意子目录。
   ========================================================================== */
'use strict';

/**
 * 缓存版本号：**由注册 URL 的 ?v= 传入**（见 app.js 的 serviceWorker.register）。
 * ⚠️ 这里刻意不再写死版本号 —— 全仓唯一来源是 assets/js/version.js。
 * 为什么不用 importScripts 去读它：SW 是独立作用域、拿不到 window；
 * 而 importScripts 会在**每次启动**同步拉一次网络，离线时失败会让整个 SW 无法启动。
 * 走 URL 参数则没有任何额外请求，而且「版本变了 → 注册 URL 变了 → 浏览器自动判定
 * 有新 SW」，顺带把「改了版本却没触发更新」这个坑也堵住了。
 */
var CACHE_VERSION = 'v' + function () {
  try {
    return new URL(self.location.href).searchParams.get('v') || '0.0.0';
  } catch (e) {
    return '0.0.0';
  }
}();
var CACHE = 'lynkllm-ce-' + CACHE_VERSION;

/** 预缓存的应用外壳（相对 Service Worker 所在目录） */
/** 预缓存的应用外壳（相对 Service Worker 所在目录）：页面、自有脚本 / 样式 / 图片 */
var SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/css/styles.css',
  './assets/css/icons.css',
  './assets/css/markdown.css',
  './assets/js/compat.js',
  './assets/js/i18n.js',
  './assets/js/version.js',
  './assets/js/store.js',
  './assets/js/markdown.js',
  './assets/js/api.js',
  './assets/js/ui.js',
  './assets/js/logos.js',
  './assets/js/zip.js',
  './assets/js/personalize.js',
  './assets/js/enhancer.js',
  './assets/js/announce.js',
  './assets/js/imagestore.js',
  './assets/js/audiostore.js',
  './assets/js/conversations.js',
  './assets/js/mcp.js',
  './assets/js/pyodide-runner.js',
  './assets/js/pyodide-worker.js',
  './assets/js/chat.js',
  './assets/js/settings.js',
  './assets/js/app.js',
  './assets/img/favicon.ico',
  './assets/img/favicon-16.png',
  './assets/img/favicon-32.png',
  './assets/img/apple-touch-icon.png',
  './assets/img/logo-64.png',
  './assets/img/logo-128.png',
  './assets/img/logo-192.png',
  './assets/img/logo-256.png',
  './assets/img/logo-512.png',
  './assets/img/logo-maskable-512.png',
  './assets/img/avatar.png'
];

/* --------------------------------------------------------------------------
   第三方离线资源（assets/vendor/，版本 / 许可证见 assets/vendor/NOTICE.md）
   --------------------------------------------------------------------------
   以前 KaTeX / Mermaid / marked / DOMPurify / highlight.js / 模型品牌图标都是
   「用到时才去 CDN 拉」—— CDN 一挂或断网，公式、图表、高亮、图标就全没了。
   现在它们全部随项目分发，并且**和外壳一起预缓存**：安装完即可离线渲染。
   （Pyodide 运行时 ~14MB，仍按需从 CDN 下载，不在此列 —— 见下面的 PYODIDE_CACHE。）
   ⚠️ 新增 / 删除 assets/vendor/ 下的文件时，记得同步这段列表（有脚本可核对）。 */
var VENDOR_SHELL = [
  './assets/vendor/marked/marked.min.js',
  './assets/vendor/dompurify/purify.min.js',
  './assets/vendor/highlightjs/highlight.min.js',
  './assets/vendor/katex/katex.min.css',
  './assets/vendor/katex/katex.min.js',
  './assets/vendor/mermaid/mermaid.min.js',
  './assets/vendor/katex/fonts/KaTeX_AMS-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Fraktur-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_Fraktur-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-BoldItalic.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-Italic.woff2',
  './assets/vendor/katex/fonts/KaTeX_Main-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Math-BoldItalic.woff2',
  './assets/vendor/katex/fonts/KaTeX_Math-Italic.woff2',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Bold.woff2',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Italic.woff2',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Script-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size1-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size2-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size3-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Size4-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_Typewriter-Regular.woff2',
  './assets/vendor/katex/fonts/KaTeX_AMS-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Caligraphic-Bold.woff',
  './assets/vendor/katex/fonts/KaTeX_Caligraphic-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Fraktur-Bold.woff',
  './assets/vendor/katex/fonts/KaTeX_Fraktur-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Main-Bold.woff',
  './assets/vendor/katex/fonts/KaTeX_Main-BoldItalic.woff',
  './assets/vendor/katex/fonts/KaTeX_Main-Italic.woff',
  './assets/vendor/katex/fonts/KaTeX_Main-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Math-BoldItalic.woff',
  './assets/vendor/katex/fonts/KaTeX_Math-Italic.woff',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Bold.woff',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Italic.woff',
  './assets/vendor/katex/fonts/KaTeX_SansSerif-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Script-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Size1-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Size2-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Size3-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Size4-Regular.woff',
  './assets/vendor/katex/fonts/KaTeX_Typewriter-Regular.woff',
  './assets/vendor/logos/alibaba-color.svg',
  './assets/vendor/logos/azure-color.svg',
  './assets/vendor/logos/baichuan-color.svg',
  './assets/vendor/logos/baidu-color.svg',
  './assets/vendor/logos/bedrock-color.svg',
  './assets/vendor/logos/bytedance-color.svg',
  './assets/vendor/logos/chatglm-color.svg',
  './assets/vendor/logos/claude-color.svg',
  './assets/vendor/logos/cogview-color.svg',
  './assets/vendor/logos/cohere-color.svg',
  './assets/vendor/logos/comfyui-color.svg',
  './assets/vendor/logos/dalle-color.svg',
  './assets/vendor/logos/deepinfra-color.svg',
  './assets/vendor/logos/deepseek-color.svg',
  './assets/vendor/logos/doubao-color.svg',
  './assets/vendor/logos/fireworks-color.svg',
  './assets/vendor/logos/flux.svg',
  './assets/vendor/logos/gemini-color.svg',
  './assets/vendor/logos/google-color.svg',
  './assets/vendor/logos/grok.svg',
  './assets/vendor/logos/groq.svg',
  './assets/vendor/logos/hailuo-color.svg',
  './assets/vendor/logos/hunyuan-color.svg',
  './assets/vendor/logos/hyperbolic-color.svg',
  './assets/vendor/logos/ideogram.svg',
  './assets/vendor/logos/internlm-color.svg',
  './assets/vendor/logos/jimeng-color.svg',
  './assets/vendor/logos/kimi-color.svg',
  './assets/vendor/logos/kling-color.svg',
  './assets/vendor/logos/longcat-color.svg',
  './assets/vendor/logos/luma-color.svg',
  './assets/vendor/logos/meta-color.svg',
  './assets/vendor/logos/microsoft-color.svg',
  './assets/vendor/logos/midjourney.svg',
  './assets/vendor/logos/minimax-color.svg',
  './assets/vendor/logos/mistral-color.svg',
  './assets/vendor/logos/modelscope-color.svg',
  './assets/vendor/logos/nanobanana-color.svg',
  './assets/vendor/logos/novita-color.svg',
  './assets/vendor/logos/nvidia-color.svg',
  './assets/vendor/logos/ollama.svg',
  './assets/vendor/logos/openai.svg',
  './assets/vendor/logos/openrouter-color.svg',
  './assets/vendor/logos/perplexity-color.svg',
  './assets/vendor/logos/pika.svg',
  './assets/vendor/logos/pixverse-color.svg',
  './assets/vendor/logos/qwen-color.svg',
  './assets/vendor/logos/recraft.svg',
  './assets/vendor/logos/replicate.svg',
  './assets/vendor/logos/runway.svg',
  './assets/vendor/logos/sambanova-color.svg',
  './assets/vendor/logos/sensenova-color.svg',
  './assets/vendor/logos/siliconcloud-color.svg',
  './assets/vendor/logos/skywork-color.svg',
  './assets/vendor/logos/spark-color.svg',
  './assets/vendor/logos/stability-color.svg',
  './assets/vendor/logos/stepfun-color.svg',
  './assets/vendor/logos/tencent-color.svg',
  './assets/vendor/logos/together-color.svg',
  './assets/vendor/logos/vertexai-color.svg',
  './assets/vendor/logos/vidu-color.svg',
  './assets/vendor/logos/volcengine-color.svg',
  './assets/vendor/logos/wenxin-color.svg',
];
SHELL = SHELL.concat(VENDOR_SHELL);

/* --------------------------------------------------------------------------
   Pyodide 运行时缓存
   --------------------------------------------------------------------------
   ⚠️ 这份缓存**刻意不跟着 CACHE_VERSION 走**：运行时是 ~14MB 的静态资源，
   不能因为网页升个小版本就作废、让用户重下。它的生命周期由设置页
   「下载 / 清除运行时」显式控制。
   ⚠️ 写入是**页面侧**完成的（pyodide-runner.js 自己 `cache.put`，
   这样能读 Content-Length 给进度）；这里只负责**读**：
   Worker 里 `importScripts` / `fetch` 打向 CDN 时命中它。
   ⚠️ cacheFirst（不是 stale-while-revalidate）：运行时文件按版本固定不变，
   每次都回源只会白耗流量；升级靠换版本号 + 换缓存名。
   -------------------------------------------------------------------------- */
var PYODIDE_PREFIX = 'https://cdn.jsdelivr.net/pyodide/';
var PYODIDE_CACHE = 'lynkllm-ce-pyodide-v1';
function pyodideFetch(request) {
  return caches.open(PYODIDE_CACHE).then(function (cache) {
    return cache.match(request).then(function (cached) {
      if (cached) return cached;
      // 没缓存过就直连（例如用户还没点「下载」就已经在跑了）
      return fetch(request).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) {
          cache.put(request, res.clone()).catch(function () {});
        }
        return res;
      });
    });
  });
}

/** 允许缓存的第三方主机（其余跨域请求一律直连）。
    现在只剩不蒜子统计脚本：KaTeX / Mermaid / marked / DOMPurify / highlight.js /
    品牌图标都已随项目分发到 assets/vendor/，不再经过任何外部 CDN；
    Pyodide 走独立的 PYODIDE_CACHE（见上面的分支，优先于这里）。 */
var CDN_HOSTS = ['cdn.busuanzi.cc'];
function isCdnHost(host) {
  return CDN_HOSTS.some(function (h) {
    return host === h || host.endsWith('.' + h);
  });
}

/* ---------- 安装：预缓存外壳 ---------- */
self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    // 单个资源失败不应导致整体安装失败
    return Promise.all(SHELL.map(function (url) {
      return cache.add(new Request(url, {
        cache: 'reload'
      })).catch(function () {
        return null;
      });
    }));
  }).then(function () {
    /* ⚠️ 第 21 轮修一个体验/稳定性问题（L10）：原来这里**无条件** skipWaiting()，
       于是「用户正看着一段流式回答时恰好发了个新版本」→ 旧 SW 立刻被终止 →
       **正在进行的流被中断**（用户看到的是回答半途断掉）。
       现在改成：新 SW 先停在「已安装待接管」，由页面在**空闲时**发信号再接管。
       ⚠️⚠️ 但**绝不能把「等信号」放进 event.waitUntil**（第一版就这么写的）：
       安装没结束它就还不是 waiting，页面根本无从发信号 →
       **死锁**（实测 SW 卡在 installing 十几秒不动、页面连 controller 都没有）。
       所以这里只负责把外壳预缓存完，然后另起一个**不阻塞安装**的兜底计时器。 */
    startActivationFallback();
  }));
});

/* ---------- 激活：清理旧版本缓存 ---------- */
/**
 * ⚠️⚠️ 这些缓存**不能**被版本清理删掉。
 *
 * 这里修的是一个真实且很严重的 bug：清理规则原来是「名字以 `lynkllm-ce-` 开头
 * 且不等于当前 CACHE 就删」。而 Pyodide 运行时缓存叫 `lynkllm-ce-pyodide-v1` ——
 * **正好也以 `lynkllm-ce-` 开头**，于是每次 Service Worker 激活（装新版本、
 * 或首次安装后接管页面）都会把 14MB 的运行时缓存**删掉**。
 *
 * 后果：用户下载完运行时，页面上看着是好的；等 SW 一接管 / 一升级，
 * 运行时就不见了 —— 表现为「明明下载过，刷新后又要重新下载」，
 * 而且完全静默（没有任何报错）。
 *
 * 现在显式豁免。以后再往 `lynkllm-ce-` 前缀下加**不该随版本消失**的缓存，
 * 记得一并加进这个列表。
 */
var KEEP_CACHES = [PYODIDE_CACHE // 运行时：生命周期由设置页的「下载/清除」按钮控制
];
self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) {
      return k.indexOf('lynkllm-ce-') === 0 && k !== CACHE && KEEP_CACHES.indexOf(k) < 0;
    }).map(function (k) {
      return caches.delete(k);
    }));
  }).then(function () {
    return self.clients.claim();
  }));
});

/** stale-while-revalidate：先给缓存，后台顺带更新（用于第三方 CDN，省流量） */
function staleWhileRevalidate(request) {
  return caches.open(CACHE).then(function (cache) {
    return cache.match(request).then(function (cached) {
      var network = fetch(request).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) {
          cache.put(request, res.clone()).catch(function () {});
        }
        return res;
      }).catch(function () {
        return null;
      });
      return cached || network.then(function (res) {
        return res || caches.match(request).then(function (r) {
          return r || Response.error();
        });
      });
    });
  });
}

/**
 * 网络优先：在线时始终拿最新代码（应用更新后不会出现新旧混用），
 * 离线时回退到缓存。
 */
function networkFirst(request) {
  return fetch(request).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) {
        return c.put(request, copy);
      }).catch(function () {});
    }
    return res;
  }).catch(function () {
    return caches.match(request).then(function (r) {
      return r || Response.error();
    });
  });
}

/** 导航请求：网络优先，离线时回退到缓存首页 */
function handleNavigation(request) {
  return fetch(request).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      /* ⚠️ 第 21 轮修：原来**无论请求的是哪个 URL** 都写进 './index.html'，
         于是访问任何带查询参数的地址都会把离线首页缓存改写掉
         （`caches.match(request)` 先按导航 URL 查、查不到才落到 './index.html'，
         两边键对不上，等于靠兜底撑着，而且兜底那份还可能被反复改写）。
         现在：按**请求 URL** 存一份（精确命中），再额外维护 './index.html'
         作为离线兜底首页。 */
      caches.open(CACHE).then(function (c) {
        return Promise.all([c.put(request, copy.clone()), c.put('./index.html', copy)]).catch(function () {});
      });
    }
    return res;
  }).catch(function () {
    return caches.match(request).then(function (r) {
      return r || caches.match('./index.html');
    }).then(function (r) {
      return r || new Response('<!doctype html><meta charset="utf-8"><title>离线</title>' + '<body style="font-family:system-ui;padding:40px;text-align:center">' + '<h1>离线</h1><p>暂无网络，且本地还没有缓存到页面。请联网后重试。</p>', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8'
        }
      });
    });
  });
}
self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return; // 模型 / 搜索接口均为 POST，直连

  var url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // 页面导航
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (url.origin === self.location.origin) {
    // 自己的资源：优先走网络，保证拿到最新代码；离线时用缓存
    event.respondWith(networkFirst(request));
    return;
  }

  /* ⚠️ Pyodide 要进**独立且持久**的那份缓存（PYODIDE_CACHE，不随版本清理），
     所以必须放在通用 CDN 分支之前处理。 */
  if (request.url.indexOf(PYODIDE_PREFIX) === 0) {
    event.respondWith(pyodideFetch(request));
    return;
  }
  if (isCdnHost(url.hostname)) {
    event.respondWith(staleWhileRevalidate(request));
  }
  // 其他跨域资源（模型 API、Tavily、图片直链等）不拦截
});

/* ---------- 新 SW 的接管时机（L10） ---------- */

/** 页面一直没发信号时的兜底：到点无条件接管，保证更新不会「永远不生效」 */
var DEFER_MAX_MS = 90000;
var activationTimer = null;

/** 兜底计时器：**不参与** event.waitUntil（否则会卡住安装，见 install 里的说明） */
function startActivationFallback() {
  if (activationTimer) clearTimeout(activationTimer);
  activationTimer = setTimeout(function () {
    activationTimer = null;
    self.skipWaiting().catch(function () {
      return null;
    });
  }, DEFER_MAX_MS);
}

/** 页面说「现在可以接管了」→ 立刻接管 */
function activateNow() {
  if (activationTimer) {
    clearTimeout(activationTimer);
    activationTimer = null;
  }
  return self.skipWaiting().catch(function () {
    return null;
  });
}

/* ---------- 供页面主动触发更新 ---------- */
self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data.type === 'SKIP_WAITING') activateNow();
  /* 页面的「我现在空闲」信号（见 app.js 的 App.swIdle）：只在**确实有更新在等**时才接管 */
  if (data.type === 'RESUME_ACTIVATION') {
    /* ⚠️ 这里**不能**加 `self.registration.waiting === self` 的守卫：
       那是**客户端视角**的属性 —— 在「等待中的那个 SW 自己」里它并不指向自己，
       于是守卫恒为假、信号永远被忽略（实测：页面发了、SW 也收到了，就是不接管）。
       无脑调用即可：已经是 active 的 SW 调 skipWaiting 会抛 InvalidStateError，
       我们 catch 掉，没有任何副作用。 */
    activateNow();
  }
  if (data.type === 'VERSION' && event.source) {
    event.source.postMessage({
      type: 'VERSION',
      version: CACHE_VERSION
    });
  }
});