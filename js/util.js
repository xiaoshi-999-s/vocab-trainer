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
  U.plainMeaning = (m) => String(m || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  U.shortMeaning = (m, max) => {
    const lim = max || 26;
    const s = U.plainMeaning(m);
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
  /** 渲染释义 HTML：将高频词义加粗（支持 **...** 标记；无标记时自动加粗第一核心义项） */
  U.richMeaning = (m, maxLen) => {
    let raw = String(m || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    if (maxLen) {
      const parts = raw.split(/[；;]/).map((x) => x.trim()).filter(Boolean);
      let acc = '';
      let accPlainLen = 0;
      for (const p of parts) {
        const pLen = p.replace(/\*\*/g, '').length;
        if (acc && accPlainLen + pLen + 1 > maxLen) break;
        acc = acc ? acc + '；' + p : p;
        accPlainLen += pLen + (acc ? 1 : 0);
      }
      raw = acc || raw;
    }
    if (/\*\*[^*]+\*\*/.test(raw)) {
      return raw
        .split(/(\*\*[^*]+\*\*)/g)
        .map((seg) => {
          if (seg.startsWith('**') && seg.endsWith('**')) {
            return `<strong class="hi-m">${U.esc(seg.slice(2, -2))}</strong>`;
          }
          return seg ? `<span class="sub-m">${U.esc(seg)}</span>` : '';
        })
        .join('');
    }
    // 无显式标记时：自动加粗第一个高频核心义项（跳过前缀括号说明）
    const idx = raw.search(/[；;]/);
    const head = idx >= 0 ? raw.slice(0, idx) : raw;
    const rest = idx >= 0 ? raw.slice(idx) : '';
    const leadParen = head.match(/^([（(][^）)]+[）)]\s*)(.+)$/);
    const headHtml = leadParen
      ? `<span class="sub-m">${U.esc(leadParen[1])}</span><strong class="hi-m">${U.esc(leadParen[2])}</strong>`
      : `<strong class="hi-m">${U.esc(head)}</strong>`;
    return headHtml + (rest ? `<span class="sub-m">${U.esc(rest)}</span>` : '');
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

  /* ---------- 发音（真人词典语音优先 + Web Speech API 离线无缝回退） ---------- */
  U.speechText = (w) =>
    String(w || '')
      .replace(/\bsb\.?(?=[\s/,)]|$)/gi, 'somebody')
      .replace(/\bsth\.?(?=[\s/,)]|$)/gi, 'something')
      .replace(/\boneself\b/gi, 'oneself')
      .replace(/\b([A-Za-z]+)\s*\/\s*[A-Za-z]+\b/g, '$1')
      .replace(/[…]+|\.{2,}/g, ' ')
      .replace(/[()（）\[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const audioCache = new Map();
  let activeAudio = null;

  const TTS = (VT.tts = {
    get ok() {
      return typeof Audio !== 'undefined' || (typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined');
    },
    get synthOk() {
      return typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
    },
    voices() { return this.synthOk ? speechSynthesis.getVoices() : []; },
    pick(accent) {
      const lang = accent === 'uk' ? 'en-GB' : 'en-US';
      const vs = this.voices().filter((v) => v.lang && v.lang.replace('_', '-').toLowerCase().startsWith('en'));
      const same = vs.filter((v) => v.lang.replace('_', '-') === lang);
      const nice = (arr) => arr.find((v) => /natural|neural|online|google/i.test(v.name)) || arr[0];
      return nice(same) || nice(vs) || null;
    },
    stop() {
      if (activeAudio) {
        try { activeAudio.pause(); activeAudio.currentTime = 0; } catch (e) {}
        activeAudio = null;
      }
      if (this.synthOk) {
        try { speechSynthesis.cancel(); } catch (e) {}
      }
    },
    speakSynth(clean, accent, rate, onEnd) {
      if (!this.synthOk || !clean) { if (onEnd) onEnd(); return; }
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(clean);
        const v = this.pick(accent);
        u.lang = accent === 'uk' ? 'en-GB' : 'en-US';
        if (v) u.voice = v;
        u.rate = rate || 0.92;
        u.onend = () => { if (onEnd) onEnd(); };
        u.onerror = () => { if (onEnd) onEnd(); };
        speechSynthesis.speak(u);
      } catch (e) { if (onEnd) onEnd(); }
    },
    speak(text, accent, rate, opts) {
      const clean = U.speechText(text);
      if (!clean) return;
      opts = opts || {};
      this.stop();
      const onStart = opts.onStart;
      const onEnd = opts.onEnd;
      const isUk = accent === 'uk';
      const playbackRate = U.clamp(Number(rate) || 0.95, 0.55, 1.3);

      // 优先使用有道词典真人美/英音音频（支持单词与短语；离线或加载失败自动无缝切到 Web Speech API）
      const canOnline = typeof Audio !== 'undefined' && navigator.onLine !== false && clean.length <= 120;
      if (canOnline) {
        const type = isUk ? 1 : 2;
        const key = type + '|' + clean.toLowerCase();
        const url = 'https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(clean) + '&type=' + type;
        let audio = audioCache.get(key);
        if (!audio) {
          audio = new Audio(url);
          audio.preload = 'auto';
          if (audioCache.size > 80) {
            const firstKey = audioCache.keys().next().value;
            audioCache.delete(firstKey);
          }
          audioCache.set(key, audio);
        }
        let fellBack = false;
        const fallback = () => {
          if (fellBack) return;
          fellBack = true;
          audioCache.delete(key);
          this.speakSynth(clean, accent, playbackRate, onEnd);
        };
        activeAudio = audio;
        audio.currentTime = 0;
        audio.playbackRate = playbackRate;
        audio.onended = () => { if (activeAudio === audio) activeAudio = null; if (onEnd) onEnd(); };
        audio.onerror = () => fallback();
        if (onStart) onStart();
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            // 若浏览器拦截自动播放且用户未交互，静默结束；若资源加载失败则回退系统语音
            if (err && err.name === 'NotAllowedError') {
              if (onEnd) onEnd();
            } else {
              fallback();
            }
          });
        }
        return;
      }
      if (onStart) onStart();
      this.speakSynth(clean, accent, playbackRate, onEnd);
    },
    prefetch(text, accent) {
      const clean = U.speechText(text);
      if (!clean || typeof Audio === 'undefined' || navigator.onLine === false || clean.length > 80) return;
      const type = accent === 'uk' ? 1 : 2;
      const key = type + '|' + clean.toLowerCase();
      if (audioCache.has(key)) return;
      const audio = new Audio('https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(clean) + '&type=' + type);
      audio.preload = 'auto';
      if (audioCache.size > 80) audioCache.delete(audioCache.keys().next().value);
      audioCache.set(key, audio);
    },
  });
  if (TTS.synthOk) { try { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => {}; } catch (e) { /* noop */ } }
})();
