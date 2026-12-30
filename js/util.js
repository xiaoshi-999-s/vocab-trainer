/* ============================================================================
   词忆 · 通用工具：日期（按「学习日」切分）、文本、弹窗、提示、发音
   ============================================================================ */
(function () {
  'use strict';
  const VT = (window.VT = window.VT || {});
  const U = (VT.util = {});

  U.$ = (sel, root) => (root || document).querySelector(sel);
  U.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  U.esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  U.uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  U.clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  U.hasCJK = (s) => /[\u3400-\u9fff\uf900-\ufaff]/.test(s || '');

  /* ---------- 学习日：默认凌晨 4 点切日（熬夜学习仍算前一天，睡眠后才进入新一天） ---------- */
  U.dayIndex = (ts, startHour) => {
    const h = startHour == null ? 4 : startHour;
    const d = new Date(ts - h * 3600000);
    return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000);
  };
  U.dayDate = (day) => new Date(day * 86400000); // 读取时使用 getUTC*
  U.dayLabel = (day) => {
    const d = U.dayDate(day);
    return d.getUTCMonth() + 1 + '/' + d.getUTCDate();
  };
  U.weekday = (day) => '日一二三四五六'[U.dayDate(day).getUTCDay()];

  U.fmtIvl = (days) => {
    if (days < 1) return '<1天';
    if (days < 31) return Math.round(days) + '天';
    if (days < 365) return (days / 30).toFixed(days < 60 ? 1 : 0).replace(/\.0$/, '') + '个月';
    return (days / 365).toFixed(1).replace(/\.0$/, '') + '年';
  };
  U.fmtDue = (dueDay, today) => {
    const d = dueDay - today;
    if (d < 0) return '逾期' + -d + '天';
    if (d === 0) return '今天';
    if (d === 1) return '明天';
    return d + '天后';
  };
  U.fmtDuration = (ms) => {
    const m = Math.round(ms / 60000);
    if (m < 1) return Math.max(0, Math.round(ms / 1000)) + '秒';
    if (m < 60) return m + '分钟';
    return Math.floor(m / 60) + '小时' + (m % 60 ? (m % 60) + '分' : '');
  };

  U.shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  };
  U.pick = (arr) => (arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined);

  U.levenshtein = (a, b) => {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  };

  /** 对齐两个字符串，返回目标串每个字符是否被正确拼出（用于拼写纠错高亮） */
  U.diffMarks = (typed, target) => {
    const a = typed, b = target, m = a.length, n = b.length;
    const dp = [];
    for (let i = 0; i <= m; i++) { dp.push(new Array(n + 1).fill(0)); }
    for (let i = m - 1; i >= 0; i--)
      for (let j = n - 1; j >= 0; j--)
        dp[i][j] = a[i].toLowerCase() === b[j].toLowerCase() ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const ok = new Array(n).fill(false);
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (a[i].toLowerCase() === b[j].toLowerCase()) { ok[j] = true; i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    return ok;
  };

  U.normWord = (w) => String(w || '').toLowerCase().replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim();
  U.shortMeaning = (m, max) => {
    const lim = max || 26;
    let s = String(m || '').replace(/\s+/g, ' ').trim();
    const parts = s.split(/[；;]/).map((x) => x.trim()).filter(Boolean);
    let out = '';
    for (const p of parts) {
      const next = out ? out + '；' + p : p;
      if (next.length > lim && out) break;
      out = next;
    }
    if (!out) out = s;
    return out.length > lim + 8 ? out.slice(0, lim + 6) + '…' : out;
  };
  U.debounce = (fn, ms) => {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  };

  U.download = (name, content, mime) => {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  };

  const scriptCache = {};
  U.loadScript = (src) => {
    if (!scriptCache[src]) {
      scriptCache[src] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve();
        s.onerror = () => { delete scriptCache[src]; reject(new Error('无法加载 ' + src)); };
        document.head.appendChild(s);
      });
    }
    return scriptCache[src];
  };

  /* ---------- 提示 & 弹窗 ---------- */
  U.toast = (msg, type, ms) => {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.textContent = msg;
    root.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, ms || 2600);
  };

  U.modal = (opts) =>
    new Promise((resolve) => {
      const root = document.getElementById('modal-root');
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      wrap.innerHTML =
        `<div class="modal ${opts.wide ? 'wide' : ''}" role="dialog" aria-modal="true">` +
        `<div class="modal-head"><h3>${U.esc(opts.title || '')}</h3><button class="icon-btn modal-x" aria-label="关闭">✕</button></div>` +
        `<div class="modal-body">${opts.body || ''}</div>` +
        ((opts.actions || []).length
          ? `<div class="modal-foot">${opts.actions.map((a, i) => `<button class="btn ${a.cls || ''}" data-i="${i}">${U.esc(a.label)}</button>`).join('')}</div>`
          : '') +
        `</div>`;
      root.appendChild(wrap);
      let closed = false;
      const close = (v) => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        wrap.classList.add('closing');
        setTimeout(() => wrap.remove(), 160);
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(undefined); }
      };
      document.addEventListener('keydown', onKey, true);
      wrap.addEventListener('mousedown', (e) => { wrap._downOnBackdrop = e.target === wrap; });
      wrap.addEventListener('click', (e) => {
        if ((e.target === wrap && wrap._downOnBackdrop) || e.target.closest('.modal-x')) return close(undefined);
        const b = e.target.closest('.modal-foot .btn');
        if (b) {
          const a = opts.actions[+b.dataset.i];
          if (a.onClick && a.onClick(wrap.querySelector('.modal')) === false) return;
          close(a.value !== undefined ? a.value : a.label);
        }
      });
      requestAnimationFrame(() => wrap.classList.add('open'));
      if (opts.onOpen) opts.onOpen(wrap.querySelector('.modal'), close);
    });

  U.confirm = (msg, o) => {
    o = o || {};
    return U.modal({
      title: o.title || '请确认',
      body: `<p class="confirm-msg">${o.html ? msg : U.esc(msg)}</p>`,
      actions: [
        { label: o.cancelText || '取消', value: false, cls: 'ghost' },
        { label: o.okText || '确定', value: true, cls: o.danger ? 'danger' : 'primary' },
      ],
    }).then((v) => v === true);
  };

  /* ---------- 发音（Web Speech API，双通道编码：音 + 形 + 义） ---------- */
  U.speechText = (w) =>
    String(w || '')
      .replace(/\bsb\.?(?=[\s/,)]|$)/gi, 'somebody')
      .replace(/\bsth\.?(?=[\s/,)]|$)/gi, 'something')
      .replace(/\boneself\b/gi, 'oneself')
      .replace(/[…]+|\.{3}/g, ' ')
      .replace(/[()（）\[\]]/g, ' ')
      .replace(/\//g, ', ');

  const TTS = (VT.tts = {
    get ok() {
      return typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
    },
    voices() { return this.ok ? speechSynthesis.getVoices() : []; },
    pick(accent) {
      const lang = accent === 'uk' ? 'en-GB' : 'en-US';
      const vs = this.voices().filter((v) => v.lang && v.lang.replace('_', '-').toLowerCase().startsWith('en'));
      const same = vs.filter((v) => v.lang.replace('_', '-') === lang);
      const nice = (arr) => arr.find((v) => /natural|neural|online|google/i.test(v.name)) || arr[0];
      return nice(same) || nice(vs) || null;
    },
    speak(text, accent, rate) {
      if (!this.ok || !text) return;
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(U.speechText(text));
        const v = this.pick(accent);
        u.lang = accent === 'uk' ? 'en-GB' : 'en-US';
        if (v) u.voice = v;
        u.rate = rate || 0.9;
        speechSynthesis.speak(u);
      } catch (e) { /* 忽略发音错误 */ }
    },
  });
  if (TTS.ok) { try { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => {}; } catch (e) { /* noop */ } }
})();
