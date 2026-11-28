/* Small standards-based fallbacks for older Telegram Android WebViews. */
(function () {
  'use strict';
  var scope = typeof globalThis !== 'undefined' ? globalThis : window;
  var Signal = scope.AbortSignal, Controller = scope.AbortController;
  var define = function (target, name, value) { Object.defineProperty(target, name, { value: value, writable: true, configurable: true }); };
  var abortError = function (name) { return new DOMException(name === 'TimeoutError' ? 'The operation timed out.' : 'The operation was aborted.', name); };
  if (Signal && Controller) {
    if (!('reason' in Signal.prototype)) {
      var reasons = new WeakMap(), nativeAbort = Controller.prototype.abort;
      Object.defineProperty(Signal.prototype, 'reason', { configurable: true, get: function () { return reasons.get(this); } });
      define(Controller.prototype, 'abort', function (reason) {
        if (!this.signal.aborted) reasons.set(this.signal, reason === undefined ? abortError('AbortError') : reason);
        nativeAbort.call(this);
      });
    }
    if (!Signal.abort) define(Signal, 'abort', function (reason) { var controller = new Controller(); controller.abort(reason); return controller.signal; });
    if (!Signal.timeout) define(Signal, 'timeout', function (milliseconds) {
      if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) throw new RangeError('Invalid timeout');
      var controller = new Controller(), due = Date.now() + milliseconds;
      var expire = function () {
        var remaining = due - Date.now();
        if (remaining > 0) setTimeout(expire, Math.min(remaining, 2147483647));
        else controller.abort(abortError('TimeoutError'));
      };
      setTimeout(expire, Math.min(milliseconds, 2147483647));
      return controller.signal;
    });
    if (!Signal.any) define(Signal, 'any', function (signals) {
      var list = Array.from(signals), controller = new Controller(), listeners = [];
      list.forEach(function (signal) { if (!signal || typeof signal.addEventListener !== 'function' || typeof signal.aborted !== 'boolean') throw new TypeError('Expected an AbortSignal'); });
      var cleanup = function () { listeners.forEach(function (item) { item[0].removeEventListener('abort', item[1]); }); listeners.length = 0; };
      controller.signal.addEventListener('abort', cleanup, { once: true });
      for (var index = 0; index < list.length; index++) {
        var signal = list[index];
        if (signal.aborted) { controller.abort(signal.reason); break; }
        var onAbort = (function (source) { return function () { controller.abort(source.reason); }; })(signal);
        listeners.push([signal, onAbort]); signal.addEventListener('abort', onAbort, { once: true });
      }
      return controller.signal;
    });
    if (!Signal.prototype.throwIfAborted) define(Signal.prototype, 'throwIfAborted', function () { if (this.aborted) throw this.reason || abortError('AbortError'); });
  }
  if (!Object.hasOwn) define(Object, 'hasOwn', function (object, key) { if (object == null) throw new TypeError('Expected an object'); return Object.prototype.hasOwnProperty.call(object, key); });
  if (!Array.prototype.at) define(Array.prototype, 'at', function (index) { if (this == null) throw new TypeError('Expected an array'); var length = Math.min(Math.max(Math.floor(Number(this.length) || 0), 0), Number.MAX_SAFE_INTEGER), value = Number(index) || 0; value = value < 0 ? Math.ceil(value) : Math.floor(value); value = value < 0 ? length + value : value; return value < 0 || value >= length ? undefined : this[value]; });
  if (!String.prototype.replaceAll) define(String.prototype, 'replaceAll', function (search, replacement) {
    if (this == null) throw new TypeError('Expected a string');
    if (Object.prototype.toString.call(search) === '[object RegExp]') { if (!search.global) throw new TypeError('replaceAll requires a global regexp'); return String(this).replace(search, replacement); }
    return String(this).replace(new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), replacement);
  });
  if (scope.crypto && !scope.crypto.randomUUID && scope.crypto.getRandomValues) define(scope.crypto, 'randomUUID', function () {
    var bytes = scope.crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    var value = Array.from(bytes, function (byte) { return byte.toString(16).padStart(2, '0'); }).join('');
    return value.slice(0,8) + '-' + value.slice(8,12) + '-' + value.slice(12,16) + '-' + value.slice(16,20) + '-' + value.slice(20);
  });
})();

const hosts = ['https://cf-stenka.furry.by', 'https://dns.furry.by'];
const website = location.origin === 'https://stenka.furry.by';
const httpWebsite = location.origin === 'http://stenka.furry.by';
// The apex public page embeds this trusted launcher, so the existing runtime
// session stays on its own origin. Only public navigation is reported upward.
function notifyPublicEntry(type, details = {}) {
  if (website && window.parent && window.parent !== window)
    window.parent.postMessage({ channel: 'stenka-public-entry-v1', type, ...details }, 'https://furry.by');
}
const status = document.getElementById('status');
const loading = document.getElementById('loading');
loading.hidden = true;
let tg = window.Telegram?.WebApp;
const launchParams = new URLSearchParams(location.hash.slice(1));
// Proofs and session tokens stay in memory, never URLs or browser storage.
let initData = launchParams.get('tgWebAppData') || tg?.initData || '';
const pendingNative = new Set();
let writeAccessRequested = false;
function nativeCall(method) {
  // Never enlarge a desktop window, including when a late SDK reports unknown.
  if (method === 'expand' && !['android', 'android_x', 'ios'].includes(snapshot().platform)) return;
  if (method === 'requestWriteAccess') {
    const [major, minor] = snapshot().version.split('.').map(Number);
    if (writeAccessRequested || !initData || !(major > 6 || (major === 6 && minor >= 9))) return;
    const user = JSON.parse(new URLSearchParams(initData).get('user') || 'null');
    if (!user || user.allows_write_to_pm) return;
    if (tg?.isVersionAtLeast?.('6.9') && tg.requestWriteAccess) tg.requestWriteAccess();
    else if (window.Telegram?.WebView?.postEvent)
      window.Telegram.WebView.postEvent('web_app_request_write_access', false);
    else return;
    writeAccessRequested = true;
    return;
  }
  tg?.[method]?.();
}
let loginNonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
  b.toString(16).padStart(2, '0'),
).join('');
const requested = website
  ? location.pathname + location.search + location.hash
  : new URLSearchParams(location.search).get('return') || '/app';
const destination = website
  ? requested
  : /^\/app(?:\/|[?#]|$)/.test(requested) && !requested.includes('\\')
    ? requested
    : '/app';
const frames = new Map();
const sessions = new Map();
let selected = null;
let connected = false;
let connectionFailed = false;
let run = 0;
let backupTimer, failureTimer, clientTimer, retryTimer, sdkTimer, routeTimer;
let pendingShare = null;
let bindingReady,
  bindingResolve,
  bindingFinished = false,
  bindingRequested = false;
let bindingTimer, bindingCleanup;
function finishBinding() {
  bindingFinished = true;
  clearTimeout(bindingTimer);
  bindingCleanup?.();
  bindingResolve?.();
}
function restoreBinding() {
  if (!bindingReady || bindingFinished || bindingRequested) return;
  const view = window.Telegram?.WebView;
  if (!view?.postEvent || !view?.onEvent || !view?.offEvent) {
    if (tg) finishBinding();
    return;
  }
  bindingRequested = true;
  const requestId = crypto.randomUUID();
  const key = 'stenka_login_binding_v1';
  const cleanup = () => {
    view.offEvent('device_storage_key_received', received);
    view.offEvent('device_storage_failed', failed);
  };
  bindingCleanup = cleanup;
  const received = (_type, data) => {
    if (data?.req_id !== requestId || bindingFinished) return;
    cleanup();
    // Persist only a random device binding in Telegram's per-bot storage.
    // It cannot authorize a request without a fresh, server-verified proof.
    if (typeof data.value === 'string' && /^[a-f0-9]{64}$/.test(data.value))
      loginNonce = data.value;
    else if (data.value === null) {
      try {
        view.postEvent('web_app_device_storage_save_key', false, {
          req_id: crypto.randomUUID(),
          key,
          value: loginNonce,
        });
      } catch {}
    }
    finishBinding();
  };
  const failed = (_type, data) => {
    if (data?.req_id !== requestId) return;
    cleanup();
    finishBinding();
  };
  view.onEvent('device_storage_key_received', received);
  view.onEvent('device_storage_failed', failed);
  // Unsupported/unresponsive clients must still finish a normal fresh login.
  try {
    view.postEvent('web_app_device_storage_get_key', false, { req_id: requestId, key });
  } catch {
    cleanup();
    finishBinding();
  }
}
function prepareBinding() {
  if (!initData || Number(snapshot().version.split('.')[0]) < 9) return;
  if (!bindingReady) {
    bindingReady = new Promise((resolve) => {
      bindingResolve = resolve;
    });
    // Loading the SDK stays parallel to connecting to the primary and VDS.
    bindingTimer = setTimeout(finishBinding, 700);
    restoreBinding();
  }
  return bindingFinished ? undefined : bindingReady;
}
if (location.hash && !website) history.replaceState(null, '', location.pathname + location.search);

function snapshot() {
  const insets = {};
  for (const side of ['top', 'right', 'bottom', 'left']) {
    insets['safe-' + side] = Math.min(200, Math.max(0, Number(tg?.safeAreaInset?.[side]) || 0));
    insets['content-' + side] = Math.min(
      200,
      Math.max(0, Number(tg?.contentSafeAreaInset?.[side]) || 0),
    );
  }
  return {
    initData,
    loginNonce,
    sessionToken: sessions.get(selected?.host) || '',
    // The async SDK may initialize after the sensitive hash has been removed.
    // Its default unknown/6.0 values must not replace the native launch values.
    platform: launchParams.get('tgWebAppPlatform') || tg?.platform || 'unknown',
    version: launchParams.get('tgWebAppVersion') || tg?.version || '0',
    colorScheme: tg?.colorScheme === 'light' ? 'light' : 'dark',
    isFullscreen: !!tg?.isFullscreen,
    insets,
  };
}
function clearTimers() {
  clearTimeout(backupTimer);
  clearTimeout(failureTimer);
  clearTimeout(clientTimer);
  clearTimeout(retryTimer);
  clearTimeout(routeTimer);
}
function restoreWebsiteRoute() {
  const frame = selected;
  if (!connected || !frame?.path) {
    start();
    return;
  }
  const expected = location.pathname + location.search + location.hash;
  clearTimeout(routeTimer);
  // Browser history can restore the iframe and its parent together. Let the
  // iframe report the restored route before replacing the running app.
  routeTimer = setTimeout(() => {
    if (selected === frame && (!connected || frame?.path !== expected) &&
      location.pathname + location.search + location.hash === expected) start();
  }, 650);
}
function discard(record) {
  frames.delete(record.frame.contentWindow);
  record.frame.remove();
}
function showConnectionAttempt() {
  loading.hidden = website || !connectionFailed;
  status.textContent = !website && connectionFailed ? 'Подключаемся снова…' : '';
  if (website) document.documentElement?.setAttribute('data-entry', 'loading');
}
function fail(reconnect = start) {
  ++run;
  clearTimers();
  for (const record of frames.values()) discard(record);
  selected = null;
  connected = false;
  connectionFailed = true;
  loading.hidden = website;
  let seconds = 3;
  const tick = () => {
    if (!website) status.textContent = `Пытаюсь подключиться… Повтор через ${seconds} с`;
    retryTimer = setTimeout(() => {
      if (--seconds) tick();
      else reconnect();
    }, 1000);
  };
  tick();
}
function choose(record) {
  if (selected && selected !== record) return false;
  if (!selected) {
    selected = record;
    clearTimers();
    for (const other of frames.values()) if (other !== record) discard(other);
    showConnectionAttempt();
    clientTimer = setTimeout(() => {
      if (!connected) fail();
    }, 15000);
  }
  return true;
}
function showFrame(record) {
  record.frame.hidden = false;
  connectionFailed = false;
  if (website) document.documentElement?.setAttribute('data-entry', 'app');
  loading.hidden = true;
  document.getElementById('public-content')?.setAttribute('hidden', '');
  notifyPublicEntry('ready');
}
function openFrame(host) {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.title = 'Фурри Стенка';
  frame.referrerPolicy = 'no-referrer';
  frame.allow = 'clipboard-write; web-share; geolocation';
  frame.sandbox =
    'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox';
  const target = new URL(
    website ? location.pathname + location.search + location.hash : destination,
    host,
  );
  target.searchParams.set('launcher', website ? 'website' : 'github');
  try{
    const preference=localStorage.getItem('stenka:language:v1');
    if(preference==='ru'||preference==='en')target.searchParams.set('lang',preference);
    else{const user=JSON.parse(new URLSearchParams(initData).get('user')||'null');if(user?.language_code)target.searchParams.set('langHint',user.language_code);}
  }catch{}
  frame.src = target.href;
  document.body.append(frame);
  frames.set(frame.contentWindow, { frame, host });
}
async function browserStart(attempt) {
  // Ordinary browser visits need no Telegram proof or iframe session.
  for (const host of hosts) {
    try {
      const response = await fetch(host + '/connection-check', {
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(1000),
      });
      const data = await response.json();
      if (attempt !== run) return;
      if (response.ok && data.ok && data.service === 'stenka') {
        const publicDestination = destination.replace(/^\/app(?=\/|[?#]|$)/, '') || '/';
        location.replace(
          host + (publicDestination.startsWith('/') ? publicDestination : '/' + publicDestination),
        );
        return;
      }
    } catch {}
  }
  if (attempt === run) fail();
}
function start() {
  const attempt = ++run;
  clearTimers();
  for (const record of frames.values()) discard(record);
  selected = null;
  connected = false;
  showConnectionAttempt();
  if (!initData && !website) {
    void browserStart(attempt);
    return;
  }
  // Start VDS after 1 second without discarding a still-useful primary request.
  // Only the winning document ever receives Telegram proof and credentials.
  openFrame(hosts[0]);
  backupTimer = setTimeout(() => {
    if (attempt !== run || selected) return;
    openFrame(hosts[1]);
  }, 1000);
  failureTimer = setTimeout(() => {
    if (attempt === run && !selected) fail();
  }, 30000);
}
window.addEventListener('message', async (event) => {
  const record = frames.get(event.source);
  if (
    !record ||
    event.origin !== record.host ||
    !event.data ||
    event.data.channel !== 'stenka-launcher-v1'
  )
    return;
  const data = event.data;
  if(data.type==='language'&&selected===record&&['auto','ru','en'].includes(data.choice)){
    try{if(data.choice==='auto')localStorage.removeItem('stenka:language:v1');else localStorage.setItem('stenka:language:v1',data.choice);}catch{}
    const url=new URL(location.href);if(data.choice==='auto')url.searchParams.delete('lang');else url.searchParams.set('lang',data.choice);history.replaceState(null,'',url.pathname+url.search+url.hash);
    return;
  }
  if (data.type === 'document-ready') {
    choose(record);
  } else if (data.type === 'content-ready' && website && !initData && choose(record)) {
    // The server-rendered page and its styles are ready to read. Downloading
    // the rest of the client must not keep the whole website hidden.
    // Authentication still waits for the client's separate ready handshake.
    showFrame(record);
  } else if (data.type === 'ready' && !record.initializing && choose(record)) {
    connected = true;
    clearTimers();
    const attempt = run;
    record.initializing = true;
    const binding = prepareBinding();
    if (binding) await binding;
    record.initializing = false;
    if (attempt !== run || selected !== record || !connected) return;
    record.frame.contentWindow.postMessage(
      { channel: 'stenka-launcher-v1', type: 'init', ...snapshot() },
      record.host,
    );
    showFrame(record);
  } else if (
    selected === record && connected && initData && data.type === 'open-premium-bot' &&
    typeof data.url === 'string' && /^https:\/\/t\.me\/FurryWallbot\?start=premium_(month|quarter|year)$/.test(data.url)
  ) {
    try {
      if (typeof tg?.openTelegramLink === 'function') tg.openTelegramLink(data.url);
      else location.assign(data.url);
    } catch { location.assign(data.url); }
  } else if (
    website &&
    selected === record &&
    connected &&
    data.type === 'navigation' &&
    typeof data.path === 'string' &&
    data.path.length <= 4000 &&
    /^\/(?!\/)/.test(data.path) &&
    !/[\\\u0000-\u001f]/.test(data.path)
  ) {
    const path = new URL(data.path, location.origin);
    if (path.origin !== location.origin || /^\/auth(?:\/|$)/.test(path.pathname)) return;
    record.path = path.pathname + path.search + path.hash;
    notifyPublicEntry('navigation', {
      path: path.pathname + path.search + path.hash,
      character: data.character,
    });
    if (record.path !== location.pathname + location.search + location.hash)
      // The iframe already added the navigation to the joint browser history.
      // Adding it again here makes its Back/close stop on a duplicate entry.
      history.replaceState(history.state, '', record.path);
    if (typeof data.title === 'string' && data.title.length < 300) document.title = data.title;
    if (['dfl', 'cat', 'fox', 'pxl'].includes(data.character)) {
      const filename =
        data.character === 'dfl' || data.character === 'pxl'
          ? 'favicon-pxl.svg'
          : data.character === 'fox'
            ? 'favicon-fox.svg'
            : 'favicon.svg';
      const icon = document.querySelector('link[rel="icon"]');
      const href = 'https://stenkasdasdasdasda.github.io/stenka-assets/' + filename + '?v=pxl-2';
      if (icon && icon.getAttribute('href') !== href) icon.setAttribute('href', href);
    }
  } else if (
    selected === record &&
    connected &&
    data.type === 'session' &&
    typeof data.sessionToken === 'string'
  ) {
    if (/^[a-f0-9]{64}$/.test(data.sessionToken)) sessions.set(record.host, data.sessionToken);
    else if (data.sessionToken === '') sessions.delete(record.host);
  } else if (
    selected === record &&
    connected &&
    initData &&
    data.type === 'share-message' &&
    typeof data.requestId === 'string' &&
    /^[a-f0-9-]{36}$/.test(data.requestId) &&
    typeof data.id === 'string' &&
    data.id.length > 0 &&
    data.id.length <= 512 &&
    !/[\u0000-\u0020]/.test(data.id)
  ) {
    const reply = (sent, error = '') => {
      if (selected === record && connected)
        record.frame.contentWindow.postMessage(
          {
            channel: 'stenka-launcher-v1',
            type: 'share-result',
            requestId: data.requestId,
            sent,
            error,
          },
          record.host,
        );
    };
    if (pendingShare) {
      reply(false, 'BUSY');
      return;
    }
    const version = Number(snapshot().version.split('.')[0]);
    if (version < 8) {
      reply(false, 'UNSUPPORTED');
      return;
    }
    let cleanup = () => {};
    let shareTimer;
    pendingShare = cleanup;
    const finish = (sent, error = '') => {
      if (pendingShare !== cleanup) return;
      clearTimeout(shareTimer);
      cleanup();
      pendingShare = null;
      reply(sent, error);
    };
    shareTimer = setTimeout(() => finish(false, 'TIMEOUT'), 120000);
    try {
      const view = window.Telegram?.WebView;
      if (view?.postEvent && view?.onEvent && view?.offEvent) {
        // A delayed SDK may have default version 6.0 after hash sanitization.
        // Use its native transport with the preserved, verified launch version.
        const sent = () => finish(true);
        const failed = (_type, details) =>
          finish(false, typeof details?.error === 'string' ? details.error : 'FAILED');
        view.onEvent('prepared_message_sent', sent);
        view.onEvent('prepared_message_failed', failed);
        cleanup = () => {
          view.offEvent('prepared_message_sent', sent);
          view.offEvent('prepared_message_failed', failed);
        };
        pendingShare = cleanup;
        view.postEvent('web_app_send_prepared_message', false, { id: data.id });
      } else if (tg?.isVersionAtLeast?.('8.0') && tg?.shareMessage)
        tg.shareMessage(data.id, (sent) => finish(sent));
      else throw Error('UNAVAILABLE');
    } catch {
      finish(false, 'UNAVAILABLE');
    }
  } else if (
    selected === record &&
    connected &&
    data.type === 'native' &&
    ['ready', 'expand', 'exitFullscreen', 'requestWriteAccess'].includes(data.method)
  ) {
    try {
      if (tg?.[data.method]) nativeCall(data.method);
      else pendingNative.add(data.method);
    } catch {}
  }
});
const themeChanged = () => {
  if (connected && selected)
    selected.frame.contentWindow.postMessage(
      {
        channel: 'stenka-launcher-v1',
        type: 'theme',
        colorScheme: tg.colorScheme === 'light' ? 'light' : 'dark',
      },
      selected.host,
    );
};
let nativeBound = false;
let launched = false;
function begin() {
  tg = window.Telegram?.WebApp || tg;
  if (!initData) initData = tg?.initData || '';
  restoreBinding();
  if (tg && !nativeBound) {
    nativeBound = true;
    try {
      tg.ready?.();
      nativeCall('expand');
      tg.onEvent?.('themeChanged', themeChanged);
      for (const method of pendingNative) nativeCall(method);
      pendingNative.clear();
    } catch {}
  }
  if (!launched) {
    launched = true;
    clearTimeout(sdkTimer);
    start();
  }
}
const sdkScript = document.querySelector(
  'script[src="https://telegram.org/js/telegram-web-app.js"]',
);
let currentSDK = sdkScript;
function bindSDK(script) {
  script.addEventListener(
    'load',
    () => {
      if (currentSDK === script) begin();
    },
    { once: true },
  );
  const unavailable = () => {
    if (!launched && currentSDK === script) {
      clearTimeout(sdkTimer);
      fail(reloadSDK);
    }
  };
  script.addEventListener('error', unavailable, { once: true });
  sdkTimer = setTimeout(unavailable, 10000);
}
function reloadSDK() {
  clearTimers();
  clearTimeout(sdkTimer);
  showConnectionAttempt();
  currentSDK?.remove();
  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  currentSDK = script;
  bindSDK(script);
  document.head.append(script);
}
// The public copy has the same approved text and links as the application.
// Search renderers keep reading it after running JS instead of switching to
// a cross-origin frame. This changes presentation, never authorization.
// Anyone can also read this copy with ?view=public or without JavaScript.
const publicReader =
  (website || httpWebsite) &&
  !initData &&
  document.getElementById('public-content') &&
  (new URLSearchParams(location.search).get('view') === 'public' ||
    /\b(?:Googlebot(?:-[a-z]+)?|Google-InspectionTool|Yandex(?:Bot|MobileBot|RenderResourcesBot))\b/i.test(
      typeof navigator === 'undefined' ? '' : navigator.userAgent,
    ));
if (httpWebsite && !publicReader) {
  // The interactive session bridge accepts only the encrypted public origin.
  location.replace('https://stenka.furry.by' + location.pathname + location.search + location.hash);
} else if (publicReader) {
  document.documentElement?.setAttribute('data-entry', 'public');
  loading.hidden = true;
} else {
  if (sdkScript) bindSDK(sdkScript);
  // Native proof is sufficient to connect while the SDK loads in parallel.
  if (initData || tg || !sdkScript || website || !launchParams.has('tgWebAppPlatform')) begin();
  if (website) window.addEventListener('popstate', restoreWebsiteRoute);
}
