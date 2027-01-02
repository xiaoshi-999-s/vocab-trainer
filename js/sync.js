/* ============================================================================
   词忆 · LexiMem 跨设备同步引擎
   双通道：
     1. GitHub Private Gist 自动双向云同步（同账号多设备自动合并，零服务器）
     2. 面对面扫码一键同步（① 扫码绑定同一 GitHub 云账号；② 免登录扫码直传学习进度）
   ============================================================================ */
(function () {
  'use strict';
  const VT = (window.VT = window.VT || {});
  const U = VT.util;

  const GIST_FILE = 'leximem-sync.json';
  const GIST_DESC = '词忆 LexiMem 跨设备云同步数据（私密，由网页自动维护）';
  const SYNC_KV_KEY = 'cloud_sync_cfg';

  /* ---------------- Base64URL 编解码（含 UTF-8 安全支持） ---------------- */
  function bytesToB64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64UrlToBytes(str) {
    const pad = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function encodeJsonB64(obj) {
    return bytesToB64Url(new TextEncoder().encode(JSON.stringify(obj)));
  }
  function decodeJsonB64(b64) {
    return JSON.parse(new TextDecoder().decode(b64UrlToBytes(b64)));
  }

  async function compressBytes(bytes) {
    if (typeof CompressionStream === 'undefined') return { c: 0, b: bytes };
    try {
      const cs = new CompressionStream('deflate-raw');
      const w = cs.writable.getWriter();
      w.write(bytes);
      w.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return { c: 1, b: new Uint8Array(buf) };
    } catch (e) {
      return { c: 0, b: bytes };
    }
  }
  async function decompressBytes(bytes, compressed) {
    if (!compressed || typeof DecompressionStream === 'undefined') return bytes;
    const ds = new DecompressionStream('deflate-raw');
    const w = ds.writable.getWriter();
    w.write(bytes);
    w.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }

  /* ---------------- 智能无冲突合并（CRDT 风格，不丢进度、不重复教材词） ---------------- */
  function cardCanonKey(c) {
    return (c.deckId || '') + '|' + U.normWord(c.word) + '|' + String(c.unit || '').trim().toLowerCase();
  }

  function mergeTwoCards(local, remote) {
    const lLearned = local.state && local.state !== 'new';
    const rLearned = remote.state && remote.state !== 'new';
    let win;
    let lose;
    if (lLearned && !rLearned) { win = local; lose = remote; }
    else if (!lLearned && rLearned) { win = remote; lose = local; }
    else if ((remote.reps || 0) !== (local.reps || 0)) {
      win = (remote.reps || 0) > (local.reps || 0) ? remote : local;
      lose = win === remote ? local : remote;
    } else {
      win = (remote.last || 0) > (local.last || 0) ? remote : local;
      lose = win === remote ? local : remote;
    }
    const merged = Object.assign({}, lose, win);
    // 若用户编辑过释义/助记/例句/斩词状态，优先保留较新编辑版本
    if ((remote.updatedAt || 0) > (local.updatedAt || 0)) {
      ['meaning', 'note', 'example', 'exampleCn', 'enDef', 'phonetic', 'pos', 'unit', 'suspended'].forEach((k) => {
        if (remote[k] !== undefined) merged[k] = remote[k];
      });
      merged.updatedAt = remote.updatedAt;
    } else if ((local.updatedAt || 0) > (remote.updatedAt || 0)) {
      ['meaning', 'note', 'example', 'exampleCn', 'enDef', 'phonetic', 'pos', 'unit', 'suspended'].forEach((k) => {
        if (local[k] !== undefined) merged[k] = local[k];
      });
      merged.updatedAt = local.updatedAt;
    }
    // 保留两边补充的非空助记、例句、释义
    if (!merged.note && lose.note) merged.note = lose.note;
    if (!merged.example && lose.example) { merged.example = lose.example; merged.exampleCn = lose.exampleCn || ''; }
    if (!merged.enDef && lose.enDef) merged.enDef = lose.enDef;
    if (!merged.phonetic && lose.phonetic) merged.phonetic = lose.phonetic;
    // 保留本地卡片 ID，避免索引闪烁
    merged.id = local.id;
    return merged;
  }

  async function mergePayloadIntoApp(app, remote) {
    let addedDecks = 0;
    let addedCards = 0;
    let updatedCards = 0;

    // 1. 合并词书
    const deckPut = [];
    (remote.decks || []).forEach((rd) => {
      if (!rd || !rd.id) return;
      if (!app.decks.has(rd.id)) {
        app.decks.set(rd.id, rd);
        deckPut.push(rd);
        addedDecks++;
      }
    });

    // 2. 建立本地卡片索引（优先 id，其次 deckId+normWord+unit，彻底防止内置 358 词重复！）
    const byCanon = new Map();
    for (const c of app.cards.values()) byCanon.set(cardCanonKey(c), c);

    const cardPut = [];
    (remote.cards || []).forEach((rc) => {
      if (!rc || !rc.word) return;
      const local = app.cards.get(rc.id) || byCanon.get(cardCanonKey(rc));
      if (!local) {
        const copy = Object.assign({}, rc);
        if (!copy.id) copy.id = U.uid();
        app.cards.set(copy.id, copy);
        byCanon.set(cardCanonKey(copy), copy);
        cardPut.push(copy);
        addedCards++;
      } else {
        const merged = mergeTwoCards(local, rc);
        if (JSON.stringify(merged) !== JSON.stringify(local)) {
          app.cards.set(local.id, merged);
          cardPut.push(merged);
          updatedCards++;
        }
      }
    });

    // 3. 合并每日学习统计 daylog（单调取大值，保证连续打卡与今日新词计数不回退）
    if (remote.daylog && typeof remote.daylog === 'object') {
      for (const day in remote.daylog) {
        const r = remote.daylog[day];
        if (!r) continue;
        const l = (app.daylog[day] = app.daylog[day] || { answers: 0, ms: 0, correct: 0, newCount: 0, reviews: 0, ok: 0 });
        ['answers', 'ms', 'correct', 'newCount', 'reviews', 'ok'].forEach((k) => {
          l[k] = Math.max(l[k] || 0, r[k] || 0);
        });
      }
    }

    // 4. 合并复习日志（按 cardId+ts+rating 去重，便于跨设备看到同一份「今天学过的单词列表」）
    if (Array.isArray(remote.logs) && remote.logs.length) {
      const seen = new Set(app.logs.map((x) => `${x.cardId}|${x.ts}|${x.rating}`));
      // 把远端 cardId 映射到本地合并后的 cardId（若通过 word key 合并）
      const remoteToLocalId = new Map();
      (remote.cards || []).forEach((rc) => {
        const loc = app.cards.get(rc.id) || byCanon.get(cardCanonKey(rc));
        if (loc && rc.id) remoteToLocalId.set(rc.id, loc.id);
      });
      for (const rl of remote.logs) {
        const mappedId = remoteToLocalId.get(rl.cardId) || rl.cardId;
        if (!app.cards.has(mappedId)) continue;
        const key = `${mappedId}|${rl.ts}|${rl.rating}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const entry = Object.assign({}, rl, { cardId: mappedId });
        delete entry.id;
        await app.addLog(entry);
      }
    }

    // 5. 同步学习参数（保留当前设备黑白主题，同步每日新词/考期/保持率等核心参数）
    if (remote.settings && typeof remote.settings === 'object') {
      const rs = remote.settings;
      if ((rs.updatedAt || 0) > (app.settings.updatedAt || 0)) {
        ['dailyNew', 'dailyReview', 'retention', 'batchSize', 'mixWeakReviews', 'accent', 'examDate', 'examName'].forEach((k) => {
          if (rs[k] !== undefined) app.settings[k] = rs[k];
        });
        app.settings.updatedAt = rs.updatedAt;
      }
    }

    const jobs = [app.saveDaylog(), app.saveSettings(true)];
    if (deckPut.length) jobs.push(VT.db.putMany('decks', deckPut));
    if (cardPut.length) jobs.push(VT.db.putMany('cards', cardPut));
    await Promise.all(jobs);

    return { addedDecks, addedCards, updatedCards };
  }

  /* ---------------- 同步核心对象 VT.sync ---------------- */
  const sync = {
    cfg: { token: '', gistId: '', username: '', avatar: '', lastSyncAt: 0, auto: true },
    state: 'idle', // 'idle' | 'syncing' | 'ok' | 'err'
    lastError: '',
    _app: null,
    _pushTimer: null,
    _busy: false,

    async init(app) {
      this._app = app;
      const saved = await VT.db.getKV(SYNC_KV_KEY);
      if (saved && typeof saved === 'object') Object.assign(this.cfg, saved);
      this.updateIndicator();

      // 监听页面切回前台时自动拉取云端最新进度（手机/电脑无缝接力）
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.isConnected() && this.cfg.auto) {
          if (Date.now() - (this.cfg.lastSyncAt || 0) > 15000) {
            this.syncNow({ silent: true });
          }
        }
      });

      // 支持页面已打开时直接同标签页扫入 #sync_gh= / #sync_snap=
      window.addEventListener('hashchange', () => {
        this.checkIncomingHash();
      });
    },

    isConnected() { return !!(this.cfg.token && this.cfg.token.trim()); },

    async saveCfg() {
      await VT.db.setKV(SYNC_KV_KEY, this.cfg);
      this.updateIndicator();
    },

    setState(st, err) {
      this.state = st;
      this.lastError = err || '';
      this.updateIndicator();
    },

    updateIndicator() {
      const btn = U.$('#btn-sync');
      if (!btn) return;
      const dot = U.$('#sync-dot', btn);
      const lbl = U.$('#sync-label', btn);
      if (this.state === 'syncing') {
        if (lbl) lbl.textContent = '同步中';
        if (dot) dot.className = 'sync-dot syncing';
      } else if (this.state === 'err') {
        if (lbl) lbl.textContent = '同步异常';
        if (dot) dot.className = 'sync-dot err';
      } else if (this.isConnected()) {
        if (lbl) lbl.textContent = '已同步';
        if (dot) dot.className = 'sync-dot on';
      } else {
        if (lbl) lbl.textContent = '同步';
        if (dot) dot.className = 'sync-dot';
      }
    },

    async ghFetch(path, opts) {
      opts = opts || {};
      const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + this.cfg.token.trim(),
      };
      if (opts.body) headers['Content-Type'] = 'application/json';
      const res = await fetch('https://api.github.com' + path, {
        method: opts.method || 'GET',
        cache: 'no-store',
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      if (res.status === 401) throw new Error('GitHub Token 无效或已过期，请重新填写');
      if (res.status === 403) throw new Error('GitHub API 权限不足，请确认勾选了 gist 权限');
      if (!res.ok) throw new Error('GitHub 同步请求失败（HTTP ' + res.status + '）');
      return res.json();
    },

    buildCloudPayload() {
      const app = this._app;
      // 仅同步最近 2500 条日志以保持轻量秒级同步
      const recentLogs = app.logs.slice(-2500).map((l) => ({
        cardId: l.cardId, ts: l.ts, day: l.day, kind: l.kind, qtype: l.qtype, rating: l.rating, ms: l.ms,
      }));
      return {
        app: 'leximem-vocab',
        version: 4,
        updatedAt: Date.now(),
        decks: Array.from(app.decks.values()),
        cards: Array.from(app.cards.values()),
        daylog: app.daylog,
        logs: recentLogs,
        settings: app.settings,
      };
    },

    async connectGitHub(token, presetGistId) {
      token = String(token || '').trim();
      if (!token) throw new Error('请输入 GitHub Token');
      this.cfg.token = token;
      if (presetGistId) this.cfg.gistId = presetGistId;
      this.setState('syncing');
      try {
        const user = await this.ghFetch('/user');
        this.cfg.username = user.login || '';
        this.cfg.avatar = user.avatar_url || '';

        // 自动查找已有的词忆私密 Gist（同一 GitHub 账号在新设备登录自动秒连！）
        if (!this.cfg.gistId) {
          const gists = await this.ghFetch('/gists?per_page=100');
          const found = (gists || []).find((g) => g.files && g.files[GIST_FILE]);
          if (found) this.cfg.gistId = found.id;
        }
        await this.saveCfg();
        const res = await this.syncNow({ silent: false });
        return res;
      } catch (err) {
        this.cfg.token = '';
        this.cfg.username = '';
        await this.saveCfg();
        this.setState('idle', err.message);
        throw err;
      }
    },

    async disconnect() {
      this.cfg = { token: '', gistId: '', username: '', avatar: '', lastSyncAt: 0, auto: true };
      await this.saveCfg();
      this.setState('idle');
    },

    /** 双向云同步：拉取云端 → 智能无冲突合并 → 推送合并结果回云端 */
    async syncNow(opts) {
      opts = opts || {};
      if (!this.isConnected()) return null;
      if (this._busy) return null;
      this._busy = true;
      this.setState('syncing');
      try {
        let mergeRes = { addedDecks: 0, addedCards: 0, updatedCards: 0 };

        // 1. 拉取已有 Gist 并合并
        if (this.cfg.gistId) {
          try {
            const gist = await this.ghFetch('/gists/' + this.cfg.gistId);
            const f = gist.files && gist.files[GIST_FILE];
            if (f) {
              let raw = f.content;
              if (f.truncated && f.raw_url) {
                const rr = await fetch(f.raw_url);
                if (rr.ok) raw = await rr.text();
              }
              if (raw && raw.trim()) {
                const remote = JSON.parse(raw);
                if (remote && Array.isArray(remote.cards)) {
                  mergeRes = await mergePayloadIntoApp(this._app, remote);
                }
              }
            }
          } catch (e) {
            // 若旧 Gist 被删（404），重置 gistId 后重建
            if (String(e.message || '').includes('404')) this.cfg.gistId = '';
            else throw e;
          }
        }

        // 2. 将合并后的完整最新状态写回私有 Gist
        const content = JSON.stringify(this.buildCloudPayload());
        if (this.cfg.gistId) {
          await this.ghFetch('/gists/' + this.cfg.gistId, {
            method: 'PATCH',
            body: { description: GIST_DESC, files: { [GIST_FILE]: { content } } },
          });
        } else {
          const created = await this.ghFetch('/gists', {
            method: 'POST',
            body: { description: GIST_DESC, public: false, files: { [GIST_FILE]: { content } } },
          });
          this.cfg.gistId = created.id;
        }

        this.cfg.lastSyncAt = Date.now();
        await this.saveCfg();
        this.setState('ok');

        const changed = mergeRes.addedDecks + mergeRes.addedCards + mergeRes.updatedCards;
        if (!opts.silent) {
          U.toast(changed > 0 ? `云同步完成 · 合并更新 ${changed} 项` : '云同步完成 · 已是最新', 'ok', 2000);
        }
        if (changed > 0 && this._app && !this._app.session) this._app.render();
        return mergeRes;
      } catch (err) {
        this.setState('err', err && err.message ? err.message : '同步失败');
        if (!opts.silent) U.toast('同步失败：' + this.lastError, 'err', 3500);
        return null;
      } finally {
        this._busy = false;
      }
    },

    scheduleAutoPush(delayMs) {
      if (!this.isConnected() || !this.cfg.auto || this._busy) return;
      clearTimeout(this._pushTimer);
      this._pushTimer = setTimeout(() => {
        this.syncNow({ silent: true });
      }, delayMs != null ? delayMs : 4500);
    },

    formatSyncTime(ts) {
      if (!ts) return '尚未同步';
      const diff = Math.max(0, Date.now() - ts);
      if (diff < 60000) return '刚刚';
      if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
      const d = new Date(ts);
      const pad = (n) => (n < 10 ? '0' + n : '' + n);
      return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    },

    async copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch (e) {}
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch (e) {
        return false;
      }
    },

    /* ---------------- 扫码链接生成（① GitHub 账号配对码；② 免登录进度快照码） ---------------- */
    baseUrl() {
      return location.origin + location.pathname;
    },

    /** 生成 GitHub 账号一键扫码配对链接（另一台设备扫码即绑定同一私有云并合并数据） */
    buildGitHubPairUrl() {
      if (!this.isConnected()) return null;
      const tokenPayload = encodeJsonB64({
        t: this.cfg.token,
        g: this.cfg.gistId || '',
        u: this.cfg.username || '',
      });
      return this.baseUrl() + '#sync_gh=' + tokenPayload;
    },

    /** 生成免登录「教材学习进度」紧凑二维码链接（无需 GitHub，直接离线扫码同步进度） */
    async buildSnapshotUrl() {
      const app = this._app;
      const tbList = window.VT_TEXTBOOK || [];
      const tbIdx = new Map();
      tbList.forEach((e, i) => tbIdx.set(U.normWord(e.word) + '|' + (e.unit || '').toLowerCase(), i));

      const stateCode = { new: 0, learning: 1, review: 2, relearning: 3 };
      const deltas = [];
      for (const c of app.cards.values()) {
        if (c.state === 'new' && !c.suspended && !c.note) continue;
        const idx = tbIdx.get(U.normWord(c.word) + '|' + String(c.unit || '').toLowerCase());
        if (idx == null) continue;
        deltas.push([
          idx,
          stateCode[c.state] || 0,
          Math.round((c.S || 0) * 100),
          Math.round((c.D || 0) * 100),
          c.dueDay || 0,
          c.firstSeenDay || 0,
          c.last ? Math.floor(c.last / 1000) : 0,
          c.reps || 0,
          c.lapses || 0,
          c.suspended ? 1 : 0,
          c.note || '',
        ]);
      }

      // 仅携带近 14 天 daylog
      const today = app.today();
      const recentDays = {};
      for (const d in app.daylog) {
        if (today - Number(d) <= 14) {
          const l = app.daylog[d];
          recentDays[d] = [l.newCount || 0, l.reviews || 0, l.answers || 0, l.correct || 0];
        }
      }

      const snap = { v: 1, d: deltas, l: recentDays };
      const rawBytes = new TextEncoder().encode(JSON.stringify(snap));
      const { c, b } = await compressBytes(rawBytes);
      const code = (c ? 'z' : 'r') + bytesToB64Url(b);
      const url = this.baseUrl() + '#sync_snap=' + code;
      return { url, code: 'LM:' + code, count: deltas.length, fitsQR: url.length <= 980 };
    },

    async applySnapshotCode(rawStr) {
      const app = this._app;
      let code = String(rawStr || '').trim();
      const m = /sync_snap=([A-Za-z0-9\-_]+)/.exec(code);
      if (m) code = m[1];
      else if (code.startsWith('LM:')) code = code.slice(3);

      const compressed = code[0] === 'z';
      if (code[0] !== 'z' && code[0] !== 'r') throw new Error('无效的同步码格式');
      const bytes = await decompressBytes(b64UrlToBytes(code.slice(1)), compressed);
      const snap = JSON.parse(new TextDecoder().decode(bytes));
      if (!snap || !Array.isArray(snap.d)) throw new Error('同步数据损坏');

      const codeState = ['new', 'learning', 'review', 'relearning'];
      const tbList = window.VT_TEXTBOOK || [];
      if (snap.d.length > 0 && !app.decks.has('deck-textbook-u1-u7') && tbList.length) {
        await app.seedTextbookDeck(false);
      }
      const tbCards = [];
      for (const row of snap.d) {
        const entry = tbList[row[0]];
        if (!entry) continue;
        tbCards.push({
          id: 'tb_' + row[0],
          deckId: 'deck-textbook-u1-u7',
          word: entry.word,
          phonetic: entry.phonetic || '',
          pos: entry.pos || '',
          meaning: entry.meaning || '',
          enDef: entry.enDef || '',
          unit: entry.unit || '',
          star: !!entry.star,
          state: codeState[row[1]] || 'new',
          S: (row[2] || 0) / 100,
          D: (row[3] || 0) / 100,
          dueDay: row[4] || null,
          firstSeenDay: row[5] || null,
          last: row[6] ? row[6] * 1000 : null,
          reps: row[7] || 0,
          lapses: row[8] || 0,
          suspended: !!row[9],
          note: row[10] || '',
          leech: (row[8] || 0) >= (app.settings.leechThreshold || 5),
          ivl: row[4] && row[6] ? Math.max(1, row[4] - U.dayIndex(row[6] * 1000, app.settings.dayStart)) : 0,
          createdAt: Date.now() + row[0],
        });
      }

      const daylog = {};
      if (snap.l && typeof snap.l === 'object') {
        for (const d in snap.l) {
          const arr = snap.l[d];
          daylog[d] = { newCount: arr[0] || 0, reviews: arr[1] || 0, answers: arr[2] || 0, correct: arr[3] || 0, ms: 0, ok: arr[3] || 0 };
        }
      }

      const res = await mergePayloadIntoApp(app, { decks: [], cards: tbCards, daylog, logs: [] });
      app.render();
      return { total: tbCards.length, updated: res.updatedCards + res.addedCards };
    },

    async applyPastedInput(rawStr) {
      const text = String(rawStr || '').trim();
      if (!text) throw new Error('请先粘贴同步码或同步链接');
      const ghMatch = /sync_gh=([A-Za-z0-9\-_]+)/.exec(text);
      if (ghMatch) {
        const data = decodeJsonB64(ghMatch[1]);
        if (!data || !data.t) throw new Error('无效的 GitHub 配对链接');
        await this.connectGitHub(data.t, data.g || '');
        return { kind: 'gh', username: this.cfg.username };
      }
      if (/sync_snap=/.test(text) || text.startsWith('LM:') || /^[zr][A-Za-z0-9\-_]{8,}$/.test(text)) {
        const res = await this.applySnapshotCode(text);
        return Object.assign({ kind: 'snap' }, res);
      }
      throw new Error('未识别的同步码格式（支持 LM: 同步码或扫码同步链接）');
    },

    /** 页面打开时检查 URL Hash 中的扫码同步参数（#sync_gh= 或 #sync_snap=） */
    async checkIncomingHash() {
      const hash = location.hash || '';
      if (!hash.includes('sync_gh=') && !hash.includes('sync_snap=')) return;
      // 立刻清除地址栏 hash，避免密钥留在历史记录中
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}

      if (hash.includes('sync_gh=')) {
        const m = /sync_gh=([A-Za-z0-9\-_]+)/.exec(hash);
        if (!m) return;
        try {
          const data = decodeJsonB64(m[1]);
          if (!data || !data.t) return;
          const ok = await U.confirm(
            `检测到来自 GitHub 账号「@${data.u || '云同步'}」的一键配对请求。\n绑定后本设备将自动与同一私有云双向同步词书与背词进度，是否立即绑定？`,
            { title: '扫码绑定 GitHub 云同步', okText: '绑定并同步' }
          );
          if (!ok) return;
          await this.connectGitHub(data.t, data.g || '');
        } catch (err) {
          U.toast('配对失败：' + (err && err.message ? err.message : err), 'err', 4000);
        }
      } else if (hash.includes('sync_snap=')) {
        const m = /sync_snap=([A-Za-z0-9\-_]+)/.exec(hash);
        if (!m) return;
        try {
          const ok = await U.confirm('检测到面对面扫码传来的学习进度，是否立即智能合并到本机？（保留双方最新复习进度，不会覆盖丢失）', {
            title: '扫码同步学习进度',
            okText: '立即合并',
          });
          if (!ok) return;
          const res = await this.applySnapshotCode(m[1]);
          U.toast(`扫码同步成功！共合并 ${res.total} 个已学单词进度`, 'ok', 3000);
        } catch (err) {
          U.toast('扫码进度解析失败：' + (err && err.message ? err.message : err), 'err', 4000);
        }
      }
    },
  };

  VT.sync = sync;
})();
