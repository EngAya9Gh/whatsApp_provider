/*!
 * Wakeel website chat widget.
 * <script src="https://provider.wakeel.cc/api/v1/webchat/widget.js" data-id="WIDGET_ID" async></script>
 * Self-contained: no libraries, its own styles inside a shadow root, so it never clashes with the site.
 *
 * Signed-in users (a customer portal, an ERP): before the script, the page says who the user is, with a hash
 * its server makes (HMAC-SHA256 of the id with the widget's identity secret):
 *   window.WakeelChatUser = { id: '123', hash: '…', name: '…', email: '…', phone: '…', attributes: { … } };
 * Later (a single-page app): WakeelChat.identify({ … }) after a login, WakeelChat.logout() after a logout.
 * Also WakeelChat.open() / WakeelChat.close().
 */
(function () {
  'use strict';
  var script = document.currentScript || (function () {
    var all = document.querySelectorAll('script[data-id][src*="webchat/widget.js"]');
    return all[all.length - 1];
  })();
  if (!script || window.__wakeelChat) return;
  window.__wakeelChat = true;

  var WIDGET_ID = script.getAttribute('data-id');
  var BASE = new URL(script.src, location.href).origin + '/api/v1/webchat/public/' + encodeURIComponent(WIDGET_ID);
  var STORE_KEY = 'wakeel_chat_' + WIDGET_ID;
  var CONFIG_KEY = 'wakeel_chat_cfg_' + WIDGET_ID; // last settings: the button shows at once on the next page
  var POLL_OPEN_MS = 3000; // after an error, or when the server cannot wait for the next message
  var POLL_CLOSED_MS = 15000; // chat closed: only the unread badge
  var PHONE = '(max-width: 600px)';

  var T = {
    ar: {
      open: 'افتح المحادثة', close: 'إغلاق', online: 'متصلون الآن', offline: 'خارج الدوام، نرد عليك بأقرب وقت',
      placeholder: 'اكتب رسالتك…', send: 'إرسال', name: 'الاسم', phone: 'رقم الجوال', phoneOptional: 'رقم الجوال (اختياري)',
      start: 'ابدأ المحادثة', whatsapp: 'تابع على واتساب', error: 'تعذّر الإرسال، حاول مرة أخرى',
      needName: 'اكتب اسمك', needPhone: 'اكتب رقم جوالك مع رمز الدولة', needText: 'اكتب رسالتك', powered: 'مدعوم من وكيل',
      intro: 'عرّفنا بنفسك واكتب سؤالك، وسنرد عليك هنا', firstMessage: 'كيف نقدر نساعدك؟',
      hello: 'أهلاً', sent: '✓ وصلت رسالتك، فريقنا يرد عليك هنا', sentOffline: '✓ وصلت رسالتك. نحن خارج الدوام الآن وسنرد عليك فور عودتنا',
      newReply: 'رد جديد', sending: 'جارٍ الإرسال…', locale: 'ar-u-nu-latn'
    },
    en: {
      open: 'Open chat', close: 'Close', online: 'We are online', offline: 'We are away, we will reply soon',
      placeholder: 'Write a message…', send: 'Send', name: 'Name', phone: 'Mobile number', phoneOptional: 'Mobile number (optional)',
      start: 'Start chat', whatsapp: 'Continue on WhatsApp', error: 'Could not send, try again',
      needName: 'Write your name', needPhone: 'Write your number with the country code', needText: 'Write your message', powered: 'Powered by Wakeel',
      intro: 'Tell us who you are and write your question; we reply right here', firstMessage: 'How can we help?',
      hello: 'Hi', sent: '✓ Message received, our team replies here', sentOffline: '✓ Message received. We are away now and will reply as soon as we are back',
      newReply: 'New reply', sending: 'Sending…', locale: 'en'
    }
  };

  /** The signed-in user the page passed, or null (an anonymous visitor) */
  function pageUser() {
    var u = window.WakeelChatUser;
    return u && typeof u === 'object' && u.id != null && String(u.id) !== '' && typeof u.hash === 'string' ? u : null;
  }

  var state = { config: null, me: read(STORE_KEY) || {}, user: pageUser(), messages: {}, pending: [], open: false, lastAt: null, timer: null, req: null, fails: 0, unread: 0, dead: false };
  // A user's conversation is never shown to someone else or after a logout; a user who just signed in gets theirs
  if (String(state.me.userId || '') !== String(state.user ? state.user.id : '')) { state.me = {}; write(STORE_KEY, null); }
  var t = T.ar;
  var ui = {};

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
  }
  function write(key, value) {
    try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ }
  }
  function save() { write(STORE_KEY, state.me); }
  function phone() { return !!(window.matchMedia && window.matchMedia(PHONE).matches); }

  function api(method, path, body, signal) {
    var headers = { 'Content-Type': 'application/json' };
    if (state.me.visitorId) { headers['X-Visitor-Id'] = state.me.visitorId; headers['X-Visitor-Token'] = state.me.token; }
    return fetch(BASE + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, signal: signal })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (json) {
          if (!res.ok) { var err = new Error((json.error && json.error.message) || 'Request failed'); err.status = res.status; err.code = json.error && json.error.code; throw err; }
          return json.data;
        });
      });
  }

  function session() {
    var body = { visitorId: state.me.visitorId, token: state.me.token };
    if (state.user) body.user = state.user;
    return api('POST', '/session', body).then(function (s) {
      if (s.visitorId !== state.me.visitorId) { state.messages = {}; state.lastAt = null; }
      state.me.visitorId = s.visitorId; state.me.token = s.token; state.me.ref = s.ref;
      if (s.user) state.me.userId = String(s.user.id); else delete state.me.userId;
      save();
    }, function (err) {
      // The server refused the page's user (wrong hash, signed-in users off): tell the developer, and go on as
      // an anonymous visitor unless the widget is for signed-in users only
      if (state.user && (err.code === 'BAD_USER_HASH' || err.code === 'BAD_USER' || err.code === 'IDENTITY_OFF')) {
        if (window.console) console.warn('[Wakeel chat] ' + err.message);
        state.user = null;
        if (state.config && state.config.identityRequired) { state.waitingForUser = true; remove(); throw err; }
        return session();
      }
      if (err.code === 'IDENTITY_REQUIRED') { state.waitingForUser = true; remove(); }
      throw err;
    });
  }

  // ─── Building the widget ───
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'on') Object.keys(attrs.on).forEach(function (ev) { node.addEventListener(ev, attrs.on[ev]); });
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }
  /** Our own fixed icons only (never text from the server) */
  function icon(svg) {
    var span = el('span', { class: 'ic', 'aria-hidden': 'true' });
    span.innerHTML = svg;
    return span;
  }

  /** Text with clickable web links, without ever parsing HTML */
  function richText(text) {
    var frag = document.createDocumentFragment();
    String(text || '').split(/(https?:\/\/[^\s<]+)/g).forEach(function (part, i) {
      if (i % 2 === 1) frag.appendChild(el('a', { href: part, target: '_blank', rel: 'noopener noreferrer', text: part }));
      else if (part) frag.appendChild(document.createTextNode(part));
    });
    return frag;
  }

  function styles(c) {
    return ':host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;-webkit-tap-highlight-color:transparent}' +
      '.ic{display:flex;align-items:center;justify-content:center}.ic svg{width:100%;height:100%}' +
      '.wrap{position:fixed;bottom:20px;z-index:2147483000;display:flex;flex-direction:column;gap:14px}' +
      '.wrap.right{right:20px;align-items:flex-end}.wrap.left{left:20px;align-items:flex-start}' +
      // Launcher: the chat icon, a close icon while open
      '.launcher{width:60px;height:60px;border-radius:50%;border:0;cursor:pointer;background:' + c + ';color:#fff;box-shadow:0 8px 24px rgba(15,23,42,.25);display:flex;align-items:center;justify-content:center;position:relative;transition:transform .15s ease}' +
      '.launcher:hover{transform:scale(1.06)}.launcher .ic{width:28px;height:28px}.launcher .i-x{display:none;width:24px;height:24px}' +
      '.wrap.is-open .launcher .i-chat{display:none}.wrap.is-open .launcher .i-x{display:flex}' +
      '.badge{position:absolute;top:-4px;right:-4px;background:#e11d48;color:#fff;border-radius:10px;font-size:11px;padding:2px 6px;font-weight:700;border:2px solid #fff}' +
      // Panel
      '.panel{width:380px;max-width:calc(100vw - 32px);height:600px;max-height:calc(100vh - 120px);max-height:calc(100dvh - 120px);background:#fff;border-radius:18px;box-shadow:0 16px 48px rgba(15,23,42,.22);display:none;flex-direction:column;overflow:hidden;color:#1f2937}' +
      '.panel.open{display:flex;animation:pop .2s ease-out}@keyframes pop{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}' +
      '.head{background:' + c + ';color:#fff;padding:12px 12px 12px 14px;display:flex;align-items:center;gap:11px;flex-shrink:0}' +
      '.avatar{width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:17px;flex-shrink:0}' +
      '.head .t{flex:1;min-width:0}.head b{display:block;font-size:16px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.head small{font-size:12.5px;opacity:.92;display:flex;align-items:center;gap:6px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.dot{width:8px;height:8px;border-radius:50%;background:#86efac;display:inline-block;flex-shrink:0}.dot.off{background:#fde68a}' +
      '.x{width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.16);border:0;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;padding:0}' +
      '.x:hover{background:rgba(255,255,255,.26)}.x .ic{width:20px;height:20px}' +
      // Messages
      '.body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:16px 14px 10px;background:#f4f5f7;display:flex;flex-direction:column}' +
      '.row{display:flex;flex-direction:column;max-width:84%;margin-top:3px}.row.gap{margin-top:12px}.row:first-child{margin-top:0}' +
      '.row.me{align-self:flex-end;align-items:flex-end}.row.them{align-self:flex-start;align-items:flex-start}' +
      '.msg{padding:9px 13px;border-radius:16px;font-size:14.5px;line-height:1.55;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:anywhere;max-width:100%}' +
      '.them .msg{background:#fff;color:#1f2937;box-shadow:0 1px 2px rgba(15,23,42,.07);border-end-start-radius:6px}' +
      '.me .msg{background:' + c + ';color:#fff;border-end-end-radius:6px}.pending .msg{opacity:.8}' +
      '.msg a{color:inherit;text-decoration:underline}.time{font-size:11px;color:#9ca3af;margin:3px 6px 0}' +
      '.opts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.opt{border:1px solid ' + c + ';color:' + c + ';background:#fff;border-radius:999px;padding:7px 13px;font-size:13.5px;cursor:pointer}' +
      '.opt:disabled{opacity:.5;cursor:default}.linkbtn{display:block;text-align:center;margin-top:8px;background:' + c + ';color:#fff !important;text-decoration:none !important;border-radius:10px;padding:9px}' +
      '.note{align-self:center;font-size:12px;color:#6b7280;background:#e9ecf1;border-radius:999px;padding:5px 12px;text-align:center;max-width:92%;margin-top:12px;line-height:1.5}' +
      // Writing
      '.foot{border-top:1px solid #eceef2;padding:10px 12px;display:flex;gap:8px;align-items:flex-end;background:#fff;flex-shrink:0}' +
      'textarea,input{width:100%;border:1px solid #d9dde3;border-radius:12px;padding:10px 12px;font-size:14.5px;line-height:1.4;outline:none;resize:none;color:#111827;background:#fff;-webkit-appearance:none;appearance:none;margin:0}' +
      'textarea:focus,input:focus{border-color:' + c + '}' +
      '.foot textarea{min-height:44px;max-height:120px;border-radius:22px;padding:11px 16px;background:#f4f5f7;border-color:transparent;display:block}' +
      '.foot textarea:focus{background:#fff;border-color:' + c + '}' +
      '.send{width:44px;height:44px;border-radius:50%;border:0;background:' + c + ';color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;padding:0}' +
      '.send .ic{width:20px;height:20px}.panel[dir=rtl] .send .ic{transform:scaleX(-1)}' +
      '.form{padding:16px;display:flex;flex-direction:column;gap:10px;background:#fff;border-top:1px solid #eceef2;flex-shrink:0}' +
      '.start{background:' + c + ';color:#fff;border:0;border-radius:12px;height:46px;font-size:15px;font-weight:600;cursor:pointer;width:100%}' +
      '.intro{font-size:13px;color:#4b5563;line-height:1.6}' +
      '.err{color:#e11d48;font-size:12.5px;padding:6px 14px;background:#fff1f2;flex-shrink:0}' +
      '.wa{display:flex;align-items:center;justify-content:center;gap:6px;font-size:13px;color:#15803d;background:#f0fdf4;border:0;border-top:1px solid #dcfce7;padding:10px;cursor:pointer;width:100%;flex-shrink:0}' +
      '.pw{font-size:10.5px;color:#9ca3af;text-align:center;padding:5px 5px 6px;background:#fff;flex-shrink:0}' +
      // Phones: the chat takes the whole screen and follows the keyboard (its height comes from fit())
      '@media ' + PHONE + '{.wrap{bottom:16px}.wrap.right{right:16px}.wrap.left{left:16px}.wrap.is-open .launcher{display:none}' +
      '.panel{position:fixed;top:0;left:0;right:0;width:100%;max-width:none;height:100%;max-height:none;border-radius:0;box-shadow:none}' +
      '.panel.open{animation:up .22s ease-out}@keyframes up{from{opacity:.4;transform:translateY(24px)}to{opacity:1;transform:none}}' +
      '.head{padding-top:calc(10px + env(safe-area-inset-top));padding-bottom:10px}.pw{padding-bottom:calc(6px + env(safe-area-inset-bottom))}' +
      'textarea,input{font-size:16px}.row{max-width:86%}}' +
      '@media (prefers-reduced-motion:reduce){.panel.open{animation:none}.launcher{transition:none}}';
  }

  var ICON_CHAT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  var ICON_SEND = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.4 20.4 21.85 12.5a.55.55 0 0 0 0-1L3.4 3.6a.55.55 0 0 0-.76.62L4.6 11l8.4 1-8.4 1-1.96 6.78a.55.55 0 0 0 .76.62z"/></svg>';

  function build(config) {
    t = T[config.language] || T.ar;
    var host = el('div', { id: 'wakeel-chat' });
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    root.appendChild(el('style', { text: styles(config.color) }));
    ui.host = host;

    // The corner is physical (right / left) whatever the language: only the panel's contents follow it
    ui.wrap = el('div', { class: 'wrap ' + (config.position === 'left' ? 'left' : 'right'), dir: 'ltr' });
    ui.status = el('small');
    ui.body = el('div', { class: 'body', 'aria-live': 'polite' });
    ui.err = el('div', { class: 'err', role: 'alert' });
    ui.err.style.display = 'none';
    ui.text = el('textarea', { rows: '1', placeholder: t.placeholder, 'aria-label': t.placeholder, enterkeyhint: 'send', maxlength: '2000' });
    ui.text.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendText(); } });
    ui.text.addEventListener('input', grow);
    ui.sendBtn = el('button', { class: 'send', type: 'button', 'aria-label': t.send, title: t.send, on: { click: sendText } }, [icon(ICON_SEND)]);
    ui.foot = el('div', { class: 'foot' }, [ui.text, ui.sendBtn]);
    ui.form = buildForm(config);

    var waBtn = config.whatsapp ? el('button', { class: 'wa', type: 'button', text: '🟢 ' + t.whatsapp, on: { click: openWhatsApp } }) : null;
    var title = String(config.title || '');
    ui.panel = el('div', { class: 'panel', role: 'dialog', 'aria-label': title, dir: config.language === 'en' ? 'ltr' : 'rtl' }, [
      el('div', { class: 'head' }, [
        el('div', { class: 'avatar', 'aria-hidden': 'true', text: title.trim().charAt(0).toUpperCase() || '•' }),
        el('div', { class: 't' }, [el('b', { text: title }), ui.status]),
        el('button', { class: 'x', type: 'button', 'aria-label': t.close, title: t.close, on: { click: toggle } }, [icon(ICON_X)])
      ]),
      ui.body, ui.err, ui.form, ui.foot, waBtn, el('div', { class: 'pw', text: t.powered })
    ]);
    ui.badge = el('span', { class: 'badge' });
    ui.badge.style.display = 'none';
    var chatIcon = icon(ICON_CHAT); chatIcon.className += ' i-chat';
    var closeIcon = icon(ICON_X); closeIcon.className += ' i-x';
    ui.launcher = el('button', { class: 'launcher', type: 'button', 'aria-label': t.open, 'aria-expanded': 'false', on: { click: toggle } }, [chatIcon, closeIcon, ui.badge]);

    ui.wrap.appendChild(ui.panel);
    ui.wrap.appendChild(ui.launcher);
    root.appendChild(ui.wrap);
    document.body.appendChild(host);
    setStatus(config.online);
    showFormIfNeeded();
  }

  /** Settings changed since the copy kept in the browser: draw it again, keeping the conversation */
  function rebuild() {
    var wasOpen = state.open;
    if (wasOpen) toggle();
    ui.host.remove();
    ui = {};
    build(state.config);
    if (wasOpen) toggle();
    updateBadge();
  }

  /** The widget is off, or not allowed on this site: nothing stays on the page */
  function remove() {
    state.dead = true;
    clearTimeout(state.timer);
    if (state.req) { state.req.abort(); state.req = null; }
    if (state.open) toggle();
    if (ui.host) ui.host.remove();
    ui = {};
  }

  /** Name, number and the first message in one step: "Start chat" sends it, nothing waits for a second step */
  function buildForm(config) {
    var fields = [el('div', { class: 'intro', text: t.intro })];
    ui.name = config.askName ? el('input', { type: 'text', placeholder: t.name, 'aria-label': t.name, autocomplete: 'name', maxlength: '80' }) : null;
    ui.phone = config.askPhone !== 'OFF' ? el('input', { type: 'tel', inputmode: 'tel', placeholder: config.askPhone === 'REQUIRED' ? t.phone : t.phoneOptional, 'aria-label': t.phone, autocomplete: 'tel', dir: 'ltr', maxlength: '20' }) : null;
    ui.first = el('textarea', { rows: '2', placeholder: t.firstMessage, 'aria-label': t.firstMessage, maxlength: '2000', enterkeyhint: 'send' });
    ui.first.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitForm(); } });
    if (ui.name) fields.push(ui.name);
    if (ui.phone) fields.push(ui.phone);
    fields.push(ui.first);
    fields.push(el('button', { class: 'start', type: 'button', text: t.start, on: { click: submitForm } }));
    return el('div', { class: 'form' }, fields);
  }

  function needsForm() {
    var c = state.config;
    if (state.user) return false; // the site already told us who they are
    if (state.me.started || Object.keys(state.messages).length) return false;
    return !!(c.askName || c.askPhone !== 'OFF');
  }
  function showFormIfNeeded() {
    var form = needsForm();
    ui.form.style.display = form ? 'flex' : 'none';
    ui.foot.style.display = form ? 'none' : 'flex';
  }
  function submitForm() {
    var name = ui.name ? ui.name.value.trim() : '';
    var phoneNo = ui.phone ? ui.phone.value.trim() : '';
    var text = ui.first.value.trim();
    if (ui.name && !name) return showError(t.needName);
    if (state.config.askPhone === 'REQUIRED' && phoneNo.replace(/\D/g, '').length < 8) return showError(t.needPhone);
    if (!text) return showError(t.needText);
    state.me.name = name || undefined;
    state.me.phone = phoneNo || undefined;
    state.me.started = true;
    save();
    showError('');
    ui.first.value = '';
    setStatus(state.config.online);
    showFormIfNeeded();
    send(text, null);
    if (!phone()) ui.text.focus();
  }

  function setStatus(online) {
    ui.status.textContent = '';
    ui.status.appendChild(el('span', { class: 'dot' + (online ? '' : ' off') }));
    var first = String((state.user && state.user.name) || state.me.name || '').split(' ')[0];
    ui.status.appendChild(document.createTextNode((first ? t.hello + ' ' + first + ' · ' : '') + (online ? t.online : t.offline)));
  }
  function showError(text) {
    ui.err.textContent = text || '';
    ui.err.style.display = text ? 'block' : 'none';
  }
  /** The box grows with the text, up to a few lines */
  function grow() {
    ui.text.style.height = 'auto';
    ui.text.style.height = Math.min(ui.text.scrollHeight + 2, 120) + 'px';
  }

  // ─── Messages ───
  function clock(at) {
    var d = new Date(at);
    if (isNaN(d.getTime())) return '';
    var opts = { hour: 'numeric', minute: '2-digit' };
    if (d.toDateString() !== new Date().toDateString()) { opts.day = 'numeric'; opts.month = 'short'; }
    try { return d.toLocaleString(t.locale, opts); } catch (e) { return d.toLocaleTimeString(); }
  }

  function render() {
    var list = Object.keys(state.messages).map(function (id) { return state.messages[id]; })
      .sort(function (a, b) { return new Date(a.at) - new Date(b.at); });
    var lastOptionsId = null;
    list.forEach(function (m) { if (m.from !== 'visitor') lastOptionsId = m.options && m.options.length ? m.id : lastOptionsId; if (m.from === 'visitor') lastOptionsId = null; });

    var rows = [];
    if (state.config.welcome) rows.push({ side: 'them', text: state.config.welcome });
    list.forEach(function (m) { rows.push({ side: m.from === 'visitor' ? 'me' : 'them', text: m.text, at: m.at, m: m }); });
    state.pending.forEach(function (p) { rows.push({ side: 'me', text: p.text, pending: true }); });

    ui.body.textContent = '';
    rows.forEach(function (r, i) {
      var prev = rows[i - 1];
      var next = rows[i + 1];
      // Messages in a row from the same side sit close together; the time shows under the last of them
      var sameAsNext = next && next.side === r.side && !next.pending && r.at && next.at && (new Date(next.at) - new Date(r.at)) < 120000;
      var row = el('div', { class: 'row ' + r.side + (prev && prev.side !== r.side ? ' gap' : '') + (r.pending ? ' pending' : '') });
      var bubble = el('div', { class: 'msg' }, [richText(r.text)]);
      var m = r.m;
      if (m && m.options && m.options.length) {
        var answered = m.id !== lastOptionsId;
        bubble.appendChild(el('div', { class: 'opts' }, m.options.map(function (o) {
          var b = el('button', { class: 'opt', type: 'button', text: o.title, on: { click: function () { send(o.title, o.id); } } });
          if (answered) b.disabled = true;
          return b;
        })));
      }
      if (m && m.link && /^https?:\/\//.test(m.link.url)) {
        bubble.appendChild(el('a', { class: 'linkbtn', href: m.link.url, target: '_blank', rel: 'noopener noreferrer', text: m.link.text }));
      }
      row.appendChild(bubble);
      if (r.pending) row.appendChild(el('div', { class: 'time', text: t.sending }));
      else if (r.at && !sameAsNext) row.appendChild(el('div', { class: 'time', text: clock(r.at) }));
      ui.body.appendChild(row);
    });
    var last = list[list.length - 1];
    if (!state.pending.length && last && last.from === 'visitor') {
      ui.body.appendChild(el('div', { class: 'note', text: state.config.online ? t.sent : t.sentOffline }));
    }
    ui.body.scrollTop = ui.body.scrollHeight;
  }

  function merge(messages) {
    var fresh = 0;
    var watching = state.open && document.visibilityState !== 'hidden';
    messages.forEach(function (m) {
      if (!state.messages[m.id]) {
        fresh++;
        if (m.from === 'visitor') {
          var i = state.pending.findIndex(function (p) { return p.text === m.text; });
          if (i >= 0) state.pending.splice(i, 1);
        } else if (!watching && state.lastAt) {
          state.unread++;
        }
      }
      state.messages[m.id] = m;
      if (!state.lastAt || new Date(m.at) > new Date(state.lastAt)) state.lastAt = m.at;
    });
    return fresh;
  }

  /**
   * New messages. While the chat is open the server holds the request until the next message arrives
   * (wait=1), so a reply shows the moment the team sends it; one request at a time.
   */
  function poll() {
    clearTimeout(state.timer);
    if (state.req) { state.req.abort(); state.req = null; }
    if (state.dead || !state.me.visitorId) return schedule();
    var live = state.open && !!state.lastAt;
    var seen = state.open && document.visibilityState !== 'hidden';
    var ctrl = typeof AbortController === 'function' ? new AbortController() : { signal: undefined, abort: function () {} };
    var started = Date.now();
    state.req = ctrl;
    var q = '/messages?seen=' + (seen ? '1' : '0') + (state.lastAt ? '&after=' + encodeURIComponent(state.lastAt) : '') + (live ? '&wait=1' : '');
    api('GET', q, null, ctrl.signal).then(function (data) {
      if (state.req !== ctrl) return;
      state.req = null;
      state.fails = 0;
      var fresh = merge(data.messages || []);
      if (fresh && ui.body) render();
      updateBadge();
      // Open chat: news, or an answer that waited → wait for the next one at once. An instant empty answer
      // to a waiting request → pause, so a server that cannot wait is never asked in a tight loop.
      var waited = Date.now() - started > 1000;
      schedule(state.open && state.lastAt && (fresh || (live && waited)) ? 100 : null);
    }, function (err) {
      if (state.req !== ctrl) return; // replaced, or stopped on purpose
      state.req = null;
      state.fails++;
      if (err.status === 401) return session().then(function () { schedule(); }, function () { schedule(); });
      if (err.status === 404 || err.status === 403) return remove();
      schedule();
    });
  }
  function schedule(delay) {
    clearTimeout(state.timer);
    if (state.dead || state.req) return;
    var hasChat = Object.keys(state.messages).length || state.pending.length;
    if (!state.open && !hasChat) return; // nothing to watch until the visitor writes
    if (delay == null) delay = state.open ? POLL_OPEN_MS * Math.min(state.fails + 1, 5) : POLL_CLOSED_MS;
    state.timer = setTimeout(poll, delay);
  }
  var baseTitle = document.title;
  function updateBadge() {
    if (!ui.badge) return;
    ui.badge.textContent = String(state.unread);
    ui.badge.style.display = state.unread && !state.open ? 'block' : 'none';
    var waiting = state.unread && (!state.open || document.visibilityState === 'hidden');
    if (waiting && document.title.indexOf('(' + state.unread + ')') !== 0) {
      if (!/^\(\d+\) /.test(document.title)) baseTitle = document.title;
      document.title = '(' + state.unread + ') ' + t.newReply + ' · ' + baseTitle;
    } else if (!waiting && /^\(\d+\) /.test(document.title)) {
      document.title = baseTitle;
    }
  }

  function sendText() {
    var text = ui.text.value.trim();
    if (!text) return;
    ui.text.value = '';
    grow();
    send(text, null);
  }
  function send(text, interactiveId, retried) {
    if (state.dead || !ui.body) return;
    if (!retried) state.pending.push({ text: text });
    render();
    showError('');
    var ready = state.me.visitorId ? Promise.resolve() : session();
    ready.then(function () {
      var body = {
        text: text, interactiveId: interactiveId || undefined,
        pageUrl: location.href, pageTitle: /^\(\d+\) /.test(document.title) ? baseTitle : document.title
      };
      // A signed-in user's details come from the site each time; an anonymous visitor's from the form
      if (state.user) body.user = state.user; else { body.name = state.me.name; body.phone = state.me.phone; }
      return api('POST', '/messages', body);
    }).then(function () {
      state.me.started = true;
      save();
      poll();
    }).catch(function (err) {
      // The session no longer fits (the user signed in or changed): a new one, and the message once more
      if (err.status === 401 && !retried) {
        state.me.visitorId = null;
        return session().then(function () { send(text, interactiveId, true); }, function () { send(text, interactiveId, true); });
      }
      state.pending = state.pending.filter(function (p) { return p.text !== text; });
      render();
      if (err.code === 'PHONE_REQUIRED' || err.code === 'BAD_PHONE') { state.me.started = false; save(); showFormIfNeeded(); return showError(t.needPhone); }
      showError(err.status === 429 ? err.message : t.error);
      ui.text.value = ui.text.value || text;
      grow();
    });
  }

  function openWhatsApp() {
    var win = window.open('', '_blank');
    var ready = state.me.visitorId ? Promise.resolve() : session();
    ready.then(function () { return api('GET', '/whatsapp'); })
      .then(function (data) { if (win) win.location.href = data.url; else location.href = data.url; })
      .catch(function () { if (win) win.close(); showError(t.error); });
  }

  // ─── Phones: the page behind stays still, and the chat fits above the keyboard ───
  var savedOverflow = null;
  function lockPage(on) {
    var html = document.documentElement;
    if (on && savedOverflow === null) { savedOverflow = html.style.overflow; html.style.overflow = 'hidden'; }
    else if (!on && savedOverflow !== null) { html.style.overflow = savedOverflow; savedOverflow = null; }
  }
  function fit() {
    if (!ui.panel) return;
    var vv = window.visualViewport;
    var full = state.open && phone();
    lockPage(full);
    if (full && vv) {
      var atBottom = ui.body.scrollHeight - ui.body.scrollTop - ui.body.clientHeight < 40;
      ui.panel.style.height = vv.height + 'px';
      ui.panel.style.top = vv.offsetTop + 'px';
      if (atBottom) ui.body.scrollTop = ui.body.scrollHeight;
    } else {
      ui.panel.style.height = '';
      ui.panel.style.top = '';
    }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fit);
    window.visualViewport.addEventListener('scroll', fit);
  }
  window.addEventListener('resize', fit);

  function toggle() {
    state.open = !state.open;
    ui.panel.classList.toggle('open', state.open);
    ui.wrap.classList.toggle('is-open', state.open);
    ui.launcher.setAttribute('aria-expanded', String(state.open));
    ui.launcher.setAttribute('aria-label', state.open ? t.close : t.open);
    fit();
    if (state.open) {
      state.unread = 0;
      updateBadge();
      render();
      showFormIfNeeded();
      // On phones the keyboard would cover half the chat: it opens when the visitor taps the box
      if (!phone()) (needsForm() ? (ui.name || ui.phone || ui.first) : ui.text).focus();
      if (state.me.visitorId) poll(); else schedule();
    } else {
      if (state.req) { state.req.abort(); state.req = null; }
      schedule();
    }
  }

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.open && ui.panel) toggle(); });
  document.addEventListener('visibilitychange', function () {
    if (!ui.host || document.visibilityState !== 'visible') return;
    if (state.open) { state.unread = 0; updateBadge(); }
    poll();
  });

  /** A widget for signed-in users only shows nothing to anyone else */
  function hiddenFor(config) { return !!(config && config.identityRequired && !state.user); }

  /**
   * The page's signed-in user changed (WakeelChat.identify / logout): the conversation on screen is the old
   * user's, so it goes, and the new user's (or a new anonymous one) takes its place.
   */
  function applyUser(next) {
    window.WakeelChatUser = next || null;
    var user = pageUser();
    if (user && state.user && String(user.id) === String(state.user.id)) {
      state.user = user; // same person, maybe a new name or details
      if (ui.status) setStatus(state.config.online);
      return;
    }
    clearTimeout(state.timer);
    if (state.req) { state.req.abort(); state.req = null; }
    if (state.open) toggle();
    state.user = user;
    state.me = {}; state.messages = {}; state.pending = []; state.lastAt = null; state.unread = 0;
    write(STORE_KEY, null);
    if (!state.config) return; // still loading: it starts with this user
    if (hiddenFor(state.config)) { state.waitingForUser = true; remove(); return; }
    if (!ui.host) {
      if (!state.waitingForUser) return; // switched off or not allowed here: a login does not change that
      state.dead = false; state.waitingForUser = false;
      build(state.config);
    } else { render(); setStatus(state.config.online); showFormIfNeeded(); updateBadge(); }
    if (user) session().then(function () { poll(); }, function () {});
  }

  window.WakeelChat = {
    identify: function (user) { applyUser(user); },
    logout: function () { applyUser(null); },
    open: function () { if (ui.panel && !state.open) toggle(); },
    close: function () { if (ui.panel && state.open) toggle(); }
  };

  /** The button shows at once from the settings kept in the browser; the fresh ones follow */
  function start() {
    var kept = read(CONFIG_KEY);
    if (kept && kept.id === WIDGET_ID && !hiddenFor(kept)) {
      state.config = kept;
      build(kept);
      if (state.me.visitorId) poll();
    }
    api('GET', '/config').then(function (config) {
      write(CONFIG_KEY, config);
      if (hiddenFor(config)) { state.config = config; state.waitingForUser = true; remove(); return; }
      if (state.dead) return;
      if (!ui.host) {
        state.config = config;
        build(config);
        if (state.me.visitorId) poll();
        return;
      }
      var look = ['title', 'welcome', 'color', 'position', 'language', 'askName', 'askPhone', 'whatsapp'];
      var changed = look.some(function (k) { return state.config[k] !== config[k]; });
      state.config = config;
      if (changed) rebuild(); else setStatus(config.online);
    }).catch(function (err) {
      // Switched off or not allowed on this site: nothing shows, now or next time. A network error keeps the kept copy.
      if (err.status === 404 || err.status === 403) { write(CONFIG_KEY, null); remove(); }
    });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
