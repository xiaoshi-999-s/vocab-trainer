/* ============================================================================
   词忆 · LexiMem v3.0
   极简黑白 · 真人读音 · 纯手动下一个 · 一步式科学回忆 · 每日40新词 · 科学二次学习 · 今日背后回忆列表
   ============================================================================ */
(function () {
  'use strict';

  const VT = (window.VT = window.VT || {});
  const U = VT.util;
  const Q = VT.quiz;

  const TEXTBOOK_SEED_KEY = 'textbook_seeded_2026_12_31';
  const V3_PREFS_KEY = 'v3_prefs_migrated';
  const V35_PREFS_KEY = 'v35_prefs_migrated';

  const DEFAULT_SETTINGS = {
    dailyNew: 40,       // 每日新词目标 40 个（不含复习）
    dailyReview: 300,   // 二次复习独立配额
    retention: 0.9,
    maxInterval: 365,
    batchSize: 16,      // 并发词数 16，配合 8/14/22/32 五维拉远再现距离
    mixWeakReviews: true, // 新词学习时自动混入薄弱已学词一起复习
    dayStart: 4,
    leechThreshold: 5,
    accent: 'us',
    speechRate: 0.95,
    autoSpeak: true,
    soundEffects: true,
    examDate: '',
    examName: '',
    theme: 'light',
    activeDeckId: 'all',
    activeUnit: '',
    types: { flip: true, ec: true, ce: true, listen: true, spell: true, dictation: true, cloze: true },
  };

  const FALLBACK_DISTRACTORS = [
    { id: '_fb1', word: 'abundant', pos: 'adj.', meaning: '**丰富的**；充裕的' },
    { id: '_fb2', word: 'accurate', pos: 'adj.', meaning: '**准确的**；精确的' },
    { id: '_fb3', word: 'achieve', pos: 'v.', meaning: '**实现**；达到；取得' },
    { id: '_fb4', word: 'adapt', pos: 'v.', meaning: '**适应**；改编' },
    { id: '_fb5', word: 'adequate', pos: 'adj.', meaning: '**足够的**；适当的' },
    { id: '_fb6', word: 'advocate', pos: 'v.', meaning: '**提倡**；拥护' },
    { id: '_fb7', word: 'allocate', pos: 'v.', meaning: '**分配**；拨出' },
    { id: '_fb8', word: 'anticipate', pos: 'v.', meaning: '**预期**；预料' },
  ];

  const sfx = {
    ctx: null,
    play(kind) {
      if (!app.settings.soundEffects) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!this.ctx) this.ctx = new AC();
        if (this.ctx.state === 'suspended') this.ctx.resume();
        const now = this.ctx.currentTime;
        const tone = (freq, start, dur, vol, type) => {
          const osc = this.ctx.createOscillator();
          const gain = this.ctx.createGain();
          osc.type = type || 'sine';
          osc.frequency.setValueAtTime(freq, now + start);
          gain.gain.setValueAtTime(0.0001, now + start);
          gain.gain.exponentialRampToValueAtTime(vol, now + start + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
          osc.connect(gain);
          gain.connect(this.ctx.destination);
          osc.start(now + start);
          osc.stop(now + start + dur + 0.02);
        };
        if (kind === 'ok') {
          tone(523.25, 0, 0.09, 0.045);
          tone(659.25, 0.06, 0.12, 0.045);
        } else if (kind === 'wrong') {
          tone(210, 0, 0.1, 0.04, 'triangle');
          tone(180, 0.07, 0.13, 0.035, 'triangle');
        } else if (kind === 'done') {
          tone(523.25, 0, 0.11, 0.05);
          tone(659.25, 0.08, 0.11, 0.05);
          tone(783.99, 0.16, 0.2, 0.055);
        }
      } catch (e) {}
    },
  };

  const app = {
    decks: new Map(),
    cards: new Map(),
    logs: [],
    daylog: {},
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    fsrs: new VT.FSRS(),

    tab: 'today',
    session: null,
    sessionTitle: '',
    studyUI: null,
    _transitioning: false,

    // 「已学 & 今日背后回忆列表」状态
    recall: {
      dayKey: 'today', // 'today' | 'all' | number(dayIndex)
      filter: 'all',   // 'all' | 'new' | 'review' | 'wrong'
      blind: true,     // 默认遮住释义，方便背后回忆
      peeked: new Set(),
    },

    browse: {
      deckId: 'all',
      unit: '',
      status: 'all',
      query: '',
      limit: 60,
    },

    imp: {
      mode: 'file',
      pasteText: '',
      entries: [],
      skipped: [],
      dup: 0,
      autofilled: 0,
      deckMode: 'new',
      deckName: '',
      targetDeckId: '',
      detectUnits: true,
      autoFill: true,
      skipExisting: true,
      filter: 'all',
      busy: false,
      busyText: '',
      previewLimit: 80,
    },

    /* ---------------- 初始化 ---------------- */
    async init() {
      try {
        const [decks, cards, logs, savedSettings, savedDaylog, seeded, v3Migrated, v35Migrated] = await Promise.all([
          VT.db.getAll('decks'),
          VT.db.getAll('cards'),
          VT.db.getAll('logs'),
          VT.db.getKV('settings'),
          VT.db.getKV('daylog'),
          VT.db.getKV(TEXTBOOK_SEED_KEY),
          VT.db.getKV(V3_PREFS_KEY),
          VT.db.getKV(V35_PREFS_KEY),
        ]);
        decks.forEach((d) => this.decks.set(d.id, d));
        cards.forEach((c) => this.cards.set(c.id, c));
        this.logs = logs || [];
        this.daylog = savedDaylog && typeof savedDaylog === 'object' ? savedDaylog : {};
        if (savedSettings && typeof savedSettings === 'object') {
          this.settings = Object.assign({}, DEFAULT_SETTINGS, savedSettings, {
            types: Object.assign({}, DEFAULT_SETTINGS.types, savedSettings.types || {}),
          });
        }
        const t = this.settings.theme;
        this.settings.theme = t === 'dark' || t === 'ink' ? 'dark' : 'light';

        // 一次性迁移 v3 / v3.5 学习参数：每日新词 40（不含复习）、并发 16、复习词自动混入
        if (!v3Migrated || !v35Migrated) {
          if (!savedSettings || (savedSettings.dailyNew || 20) <= 20) this.settings.dailyNew = 40;
          if (!savedSettings || (savedSettings.batchSize || 5) < 16) this.settings.batchSize = 16;
          if (this.settings.mixWeakReviews === undefined) this.settings.mixWeakReviews = true;
          delete this.settings.autoAdvance;
          await Promise.all([VT.db.setKV(V3_PREFS_KEY, true), VT.db.setKV(V35_PREFS_KEY, true), this.saveSettings()]);
        }

        if (!seeded && Array.isArray(window.VT_TEXTBOOK) && window.VT_TEXTBOOK.length) {
          await this.seedTextbookDeck(false);
        }

        if (this.settings.activeDeckId !== 'all' && !this.decks.has(this.settings.activeDeckId)) {
          this.settings.activeDeckId = 'all';
          this.settings.activeUnit = '';
        }
        this.browse.deckId = this.settings.activeDeckId;
        this.applyTheme(this.settings.theme, false);
        this.syncFSRS();
        this.bindGlobalEvents();
        this.updateBadges();
        if (VT.sync) await VT.sync.init(this);
        this.render();
        this.registerSW();
        if (VT.sync) {
          await VT.sync.checkIncomingHash();
          if (VT.sync.isConnected() && VT.sync.cfg.auto) {
            VT.sync.syncNow({ silent: true });
          }
        }
      } catch (err) {
        console.error(err);
        U.toast('初始化失败：' + (err && err.message ? err.message : err), 'err', 5000);
      }
    },

    async seedTextbookDeck(showToast) {
      const list = window.VT_TEXTBOOK || [];
      if (!list.length) return;
      const title = window.VT_TEXTBOOK_TITLE || '大学英语教材词表 (Unit 1–7)';
      const deck = { id: 'deck-textbook-u1-u7', name: title, createdAt: Date.now() };
      const cards = list.map((e, i) =>
        this.createCardObj(
          deck.id,
          {
            word: e.word,
            phonetic: e.phonetic || '',
            pos: e.pos || '',
            meaning: e.meaning || '',
            enDef: e.enDef || '',
            unit: e.unit || '',
            star: !!e.star,
          },
          i
        )
      );
      const oldIds = [];
      for (const c of this.cards.values()) if (c.deckId === deck.id) oldIds.push(c.id);
      if (oldIds.length) {
        oldIds.forEach((id) => this.cards.delete(id));
        await VT.db.delMany('cards', oldIds);
      }
      this.decks.set(deck.id, deck);
      cards.forEach((c) => this.cards.set(c.id, c));
      this.settings.activeDeckId = deck.id;
      this.settings.activeUnit = '';
      this.browse.deckId = deck.id;
      await Promise.all([
        VT.db.put('decks', deck),
        VT.db.putMany('cards', cards),
        VT.db.setKV(TEXTBOOK_SEED_KEY, true),
        this.saveSettings(),
      ]);
      if (showToast) U.toast(`已载入教材词表（共 ${cards.length} 词）`, 'ok');
    },

    registerSW() {
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      }
    },

    syncFSRS() { this.fsrs.setOptions({ retention: this.settings.retention, maxInterval: this.settings.maxInterval }); },
    today() { return U.dayIndex(Date.now(), this.settings.dayStart); },
    saveSettings(skipTouch) {
      this.syncFSRS();
      if (!skipTouch) this.settings.updatedAt = Date.now();
      const p = VT.db.setKV('settings', this.settings);
      if (!skipTouch && VT.sync) VT.sync.scheduleAutoPush();
      return p;
    },
    saveCard(card) {
      const p = VT.db.put('cards', card);
      if (VT.sync) VT.sync.scheduleAutoPush();
      return p;
    },
    saveDaylog() { return VT.db.setKV('daylog', this.daylog); },

    bumpDay(delta) {
      const d = this.today();
      const cur = (this.daylog[d] = this.daylog[d] || { answers: 0, ms: 0, correct: 0, newCount: 0, reviews: 0, ok: 0 });
      for (const k in delta) cur[k] = (cur[k] || 0) + (delta[k] || 0);
      this.saveDaylog();
    },

    addLog(obj) {
      return VT.db.add('logs', obj).then((id) => {
        this.logs.push(Object.assign({ id }, obj));
        return id;
      });
    },

    deleteLog(id) {
      this.logs = this.logs.filter((l) => l.id !== id);
      return VT.db.del('logs', id);
    },

    optionPoolSize() {
      let n = 0;
      for (const c of this.cards.values()) if (c.meaning) n++;
      return Math.max(n, FALLBACK_DISTRACTORS.length);
    },

    getOptionPool(card) {
      const same = [];
      const other = [];
      for (const c of this.cards.values()) {
        if (!c.meaning) continue;
        if (c.deckId === card.deckId) same.push(c);
        else other.push(c);
      }
      const pool = same.length >= 12 ? same : same.concat(other);
      return pool.length >= 6 ? pool : pool.concat(FALLBACK_DISTRACTORS);
    },

    /* ---------------- 主题与导航 ---------------- */
    applyTheme(theme, save) {
      const t = theme === 'dark' ? 'dark' : 'light';
      this.settings.theme = t;
      document.documentElement.setAttribute('data-theme', t);
      const lbl = U.$('#theme-label');
      if (lbl) lbl.textContent = t === 'dark' ? '白' : '黑';
      const meta = U.$('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', t === 'dark' ? '#0A0A0A' : '#FFFFFF');
      if (save !== false) this.saveSettings();
    },

    toggleTheme() { this.applyTheme(this.settings.theme === 'dark' ? 'light' : 'dark', true); },

    setTab(tab) {
      if (this.session) this.exitStudy();
      this.tab = tab;
      document.body.classList.remove('in-study');
      U.$$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + tab));
      U.$$('.nav-pill, .tab-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      this.render();
      window.scrollTo({ top: 0, behavior: 'instant' });
    },

    updateBadges() {
      const wc = U.$('#nav-word-count');
      if (wc) wc.textContent = String(this.cards.size);
      const lc = U.$('#nav-learned-count');
      if (lc) {
        let learned = 0;
        for (const c of this.cards.values()) if (c.state !== 'new') learned++;
        lc.textContent = String(learned);
      }
    },

    bindGlobalEvents() {
      U.$('#brand-home').addEventListener('click', () => this.setTab('today'));
      const syncBtn = U.$('#btn-sync');
      if (syncBtn) syncBtn.addEventListener('click', () => this.openSyncModal());
      U.$('#btn-theme').addEventListener('click', () => this.toggleTheme());
      U.$('#btn-settings').addEventListener('click', () => this.openSettings());
      U.$$('.nav-pill, .tab-item').forEach((b) => b.addEventListener('click', () => this.setTab(b.dataset.tab)));
      document.addEventListener('keydown', (e) => this.onKeyDown(e));
      document.addEventListener('paste', (e) => this.onGlobalPaste(e));
    },

    onGlobalPaste(e) {
      if (this.session || this.tab !== 'import') return;
      if (U.$('#modal-root .modal-wrap')) return;
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      const text = e.clipboardData && e.clipboardData.getData('text/plain');
      if (text && text.trim()) {
        e.preventDefault();
        this.imp.mode = 'paste';
        this.imp.pasteText = text;
        this.handleImportPaste();
      }
    },

    render() {
      this.updateBadges();
      if (this.session) return this.renderStudy();
      if (this.tab === 'today') this.renderToday();
      else if (this.tab === 'stats') this.renderStats();
      else if (this.tab === 'decks') this.renderDecks();
      else if (this.tab === 'import') this.renderImport();
    },

    /* ---------------- 数据与范围辅助 ---------------- */
    cardsInScope(deckId, unitFilter) {
      const id = deckId != null ? deckId : this.settings.activeDeckId;
      const u = unitFilter !== undefined ? unitFilter : '';
      const arr = [];
      for (const c of this.cards.values()) {
        if (id !== 'all' && c.deckId !== id) continue;
        if (u && c.unit !== u) continue;
        arr.push(c);
      }
      arr.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      return arr;
    },

    sortUnits(units) {
      return units.slice().sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
    },

    cardRetrievability(card, today) {
      if (!card.S || card.state === 'new') return null;
      const t = Math.max(0, (today != null ? today : this.today()) - U.dayIndex(card.last || Date.now(), this.settings.dayStart));
      return this.fsrs.retrievability(t, card.S);
    },

    getStreak() {
      const today = this.today();
      let s = 0;
      let d = today;
      const hasWork = (day) => {
        const l = this.daylog[day];
        return l && (l.answers > 0 || l.newCount > 0 || l.reviews > 0);
      };
      if (!hasWork(d)) d--;
      while (hasWork(d)) { s++; d--; }
      return s;
    },

    /** 获取指定学习日（或全部已学）学过的单词列表（用于「已学 & 今日背后回忆」） */
    getDayWordEntries(dayKey) {
      const today = this.today();
      if (dayKey === 'all') {
        const out = [];
        for (const c of this.cards.values()) {
          if (c.state === 'new') continue;
          out.push({
            card: c,
            isNew: c.firstSeenDay === today,
            isReview: (c.reps || 0) > 1,
            wrongCount: c.lapses || 0,
            lastTs: c.last || c.createdAt || 0,
          });
        }
        out.sort((a, b) => b.lastTs - a.lastTs);
        return out;
      }

      const day = dayKey === 'today' ? today : Number(dayKey);
      const map = new Map();
      const ensure = (c) => {
        let e = map.get(c.id);
        if (!e) {
          e = { card: c, isNew: false, isReview: false, wrongCount: 0, lastTs: 0 };
          map.set(c.id, e);
        }
        return e;
      };

      for (const l of this.logs) {
        if (l.day !== day) continue;
        const c = this.cards.get(l.cardId);
        if (!c) continue;
        const e = ensure(c);
        if (l.kind === 'intro') e.isNew = true;
        else if (l.kind === 'review' || l.kind === 'secondary') e.isReview = true;
        if (l.rating === 1) e.wrongCount++;
        if ((l.ts || 0) > e.lastTs) e.lastTs = l.ts || 0;
      }

      for (const c of this.cards.values()) {
        if (c.firstSeenDay === day) {
          const e = ensure(c);
          e.isNew = true;
          if ((c.last || 0) > e.lastTs) e.lastTs = c.last || 0;
        } else if (c.last && U.dayIndex(c.last, this.settings.dayStart) === day && c.state !== 'new') {
          const e = ensure(c);
          e.isReview = true;
          if (c.last > e.lastTs) e.lastTs = c.last;
        }
      }

      const list = Array.from(map.values());
      list.sort((a, b) => b.lastTs - a.lastTs);
      return list;
    },

    getStudiedDays() {
      const today = this.today();
      const set = new Set([today]);
      for (const l of this.logs) if (l.day != null) set.add(l.day);
      for (const c of this.cards.values()) {
        if (c.firstSeenDay != null) set.add(c.firstSeenDay);
        if (c.last && c.state !== 'new') set.add(U.dayIndex(c.last, this.settings.dayStart));
      }
      return Array.from(set).sort((a, b) => b - a).slice(0, 10);
    },

    /** 计算科学二次学习的薄弱度排序（最接近遗忘边缘、错误多、稳定度低的已学词优先） */
    getWeakLearnedCards(deckId, unitFilter) {
      const today = this.today();
      const learned = this.cardsInScope(deckId, unitFilter).filter((c) => !c.suspended && c.state !== 'new');
      return learned.sort((a, b) => {
        const aDue = a.state === 'review' && a.dueDay != null && a.dueDay <= today ? 0 : 1;
        const bDue = b.state === 'review' && b.dueDay != null && b.dueDay <= today ? 0 : 1;
        if (aDue !== bDue) return aDue - bDue;
        const ra = this.cardRetrievability(a, today);
        const rb = this.cardRetrievability(b, today);
        const sa = (ra != null ? ra : 0.85) - Math.min(0.35, (a.lapses || 0) * 0.08) + Math.min(0.25, (a.S || 0) / 80);
        const sb = (rb != null ? rb : 0.85) - Math.min(0.35, (b.lapses || 0) * 0.08) + Math.min(0.25, (b.S || 0) / 80);
        return sa - sb;
      });
    },

    computeTodayPlan(deckId, unitFilter) {
      const today = this.today();
      const useUnit = unitFilter !== undefined ? unitFilter : (deckId == null ? this.settings.activeUnit : '');
      const scope = this.cardsInScope(deckId, useUnit).filter((c) => !c.suspended);
      const learning = [];
      const reviews = [];
      const news = [];
      let tomorrowDue = 0;
      let learnedCount = 0;
      for (const c of scope) {
        if (c.state !== 'new') learnedCount++;
        if (c.state === 'learning' || c.state === 'relearning') {
          if (c.dueDay == null || c.dueDay <= today) learning.push(c);
        } else if (c.state === 'review') {
          if (c.dueDay != null && c.dueDay <= today) reviews.push(c);
          else if (c.dueDay === today + 1) tomorrowDue++;
        } else {
          news.push(c);
        }
      }
      // 到期复习词按可提取率 R 从低到高（最快要忘的优先复习！）
      reviews.sort((a, b) => (this.cardRetrievability(a, today) || 0) - (this.cardRetrievability(b, today) || 0));
      news.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

      const tlog = this.daylog[today] || { newCount: 0, reviews: 0, answers: 0, correct: 0, ms: 0 };
      const dailyNewTarget = this.settings.dailyNew || 40;
      // 每日新词目标严格独立于复习词数！
      const remNewQuota = Math.max(0, dailyNewTarget - (tlog.newCount || 0));
      const plannedNew = news.slice(0, remNewQuota);
      const plannedReviews = reviews.slice(0, Math.max(20, this.settings.dailyReview || 300));

      // 若开启「复习与新词混合」且今日正式到期复习不足 12 词，自动补充前日薄弱已学词一起复习
      let autoSecondary = [];
      if (this.settings.mixWeakReviews !== false && plannedReviews.length < 12) {
        const need = 12 - plannedReviews.length;
        const dueIdSet = new Set(plannedReviews.map((c) => c.id));
        const earlierWeak = scope
          .filter(
            (c) =>
              c.state === 'review' &&
              !dueIdSet.has(c.id) &&
              c.firstSeenDay != null &&
              c.firstSeenDay < today &&
              (!c.last || U.dayIndex(c.last, this.settings.dayStart) < today) &&
              (c.S || 0) < 21
          )
          .sort((a, b) => (this.cardRetrievability(a, today) || 0) - (this.cardRetrievability(b, today) || 0));
        autoSecondary = earlierWeak.slice(0, need);
      }

      const totalMixReviews = plannedReviews.length + autoSecondary.length;
      const estSec = totalMixReviews * 12 + learning.length * 18 + plannedNew.length * 32;
      const estMin = estSec > 0 ? Math.max(1, Math.round(estSec / 60)) : 0;

      return {
        totalScope: scope.length,
        learnedCount,
        learning,
        reviews: plannedReviews,
        autoSecondary,
        totalMixReviews,
        allDueReviews: reviews.length,
        newQueue: plannedNew,
        dailyNewTarget,
        allNewCount: news.length,
        tomorrowDue,
        estMin,
        todayLog: tlog,
      };
    },

    examStatus(unlearnedCount) {
      if (!this.settings.examDate) return null;
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(this.settings.examDate);
      if (!m) return null;
      const targetTs = Date.UTC(+m[1], +m[2] - 1, +m[3]);
      const daysLeft = Math.floor(targetTs / 86400000) - this.today();
      if (daysLeft < 0) return null;
      const learnDays = Math.max(1, daysLeft - 2);
      const recDaily = unlearnedCount > 0 ? Math.min(200, Math.ceil(unlearnedCount / learnDays)) : 0;
      return { daysLeft, recDaily, name: this.settings.examName || '目标考试' };
    },

    createCardObj(deckId, e, orderOffset) {
      return {
        id: U.uid(),
        deckId,
        word: String(e.word || '').trim(),
        phonetic: String(e.phonetic || '').trim(),
        pos: String(e.pos || '').trim(),
        meaning: String(e.meaning || '').trim(),
        enDef: String(e.enDef || '').trim(),
        example: String(e.example || '').trim(),
        exampleCn: String(e.exampleCn || '').trim(),
        unit: String(e.unit || '').trim(),
        note: String(e.note || '').trim(),
        star: !!e.star,
        state: 'new',
        S: 0,
        D: 0,
        ivl: 0,
        dueDay: null,
        last: null,
        firstSeenDay: null,
        reps: 0,
        lapses: 0,
        leech: false,
        suspended: false,
        pendingSteps: null,
        cramCount: 0,
        createdAt: Date.now() + (orderOffset || 0),
      };
    },

    /* ========================================================================
       视图 1：极简今日学习（每日 40 新词独立于二次复习）
       ======================================================================== */
    renderToday() {
      const root = U.$('#view-today');
      if (!this.cards.size) {
        root.innerHTML = `
          <div class="card empty-state">
            <div class="empty-icon">Aa</div>
            <h2 class="empty-title">词忆</h2>
            <p class="empty-desc">极简黑白 · 真人读音 · 每日 40 新词 · FSRS-5 科学二次学习。</p>
            <div class="empty-actions">
              <button type="button" class="btn primary lg" id="load-tb-btn">载入大学英语教材词表</button>
              <button type="button" class="btn lg" id="go-import-btn">上传其他词表</button>
            </div>
          </div>`;
        U.$('#load-tb-btn', root).addEventListener('click', () => this.seedTextbookDeck(true).then(() => this.render()));
        U.$('#go-import-btn', root).addEventListener('click', () => this.setTab('import'));
        return;
      }

      const decks = Array.from(this.decks.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const activeDeck = this.settings.activeDeckId === 'all' ? null : this.decks.get(this.settings.activeDeckId);
      const deckCardsAll = this.cardsInScope(this.settings.activeDeckId, '').filter((c) => !c.suspended);
      const deckUnits = this.sortUnits(Array.from(new Set(deckCardsAll.map((c) => c.unit).filter(Boolean))));
      if (this.settings.activeUnit && !deckUnits.includes(this.settings.activeUnit)) {
        this.settings.activeUnit = '';
      }

      const plan = this.computeTodayPlan();
      const streak = this.getStreak();
      const today = this.today();
      const todayEntries = this.getDayWordEntries('today');
      const totalTodayTask = plan.learning.length + plan.totalMixReviews + plan.newQueue.length;
      const newDone = plan.todayLog.newCount || 0;
      const revDone = plan.todayLog.reviews || 0;
      const doneTotal = newDone + revDone;
      const goalTotal = Math.max(1, doneTotal + totalTodayTask);
      const pct = Math.min(100, Math.round((doneTotal / goalTotal) * 100));
      const exam = this.examStatus(plan.allNewCount);

      const r = 24;
      const circ = 2 * Math.PI * r;
      const offset = circ * (1 - pct / 100);

      const deckChipsHtml =
        decks.length > 1
          ? `<div class="chip-scroll" style="margin-bottom:8px" id="today-deck-chips">` +
            `<button type="button" class="chip ${this.settings.activeDeckId === 'all' ? 'active' : ''}" data-deck="all">全部 <span class="chip-dot">${this.cards.size}</span></button>` +
            decks
              .map((d) => {
                const p = this.computeTodayPlan(d.id, '');
                const due = p.learning.length + p.reviews.length;
                return `<button type="button" class="chip ${this.settings.activeDeckId === d.id ? 'active' : ''}" data-deck="${U.esc(d.id)}">${U.esc(d.name)} <span class="chip-dot">${due > 0 ? due + '待复' : p.totalScope}</span></button>`;
              })
              .join('') +
            `</div>`
          : '';

      const unitChipsHtml =
        deckUnits.length > 0
          ? `<div class="chip-scroll" style="margin-bottom:12px" id="today-unit-chips">
               <button type="button" class="chip ${!this.settings.activeUnit ? 'active' : ''}" data-unit="">全部单元 <span class="chip-dot">${deckCardsAll.length}</span></button>
               ${deckUnits
                 .map((u) => {
                   const cnt = deckCardsAll.filter((c) => c.unit === u).length;
                   return `<button type="button" class="chip ${this.settings.activeUnit === u ? 'active' : ''}" data-unit="${U.esc(u)}">${U.esc(u)} <span class="chip-dot">${cnt}</span></button>`;
                 })
                 .join('')}
             </div>`
          : '';

      const examBarHtml = exam
        ? `<div class="exam-bar">
             <span>距 <strong>${U.esc(exam.name)}</strong> 还有 <strong>${exam.daysLeft}</strong> 天 · 未学 ${plan.allNewCount} 词${exam.recDaily ? `，建议 <strong>${exam.recDaily}</strong> 词/天` : ''}</span>
             <div style="display:flex;gap:6px">
               ${exam.recDaily && exam.recDaily !== this.settings.dailyNew ? `<button type="button" class="btn primary sm" style="min-height:26px" id="btn-apply-rec">采纳</button>` : ''}
               <button type="button" class="btn ghost sm" style="min-height:26px;padding:0 6px" id="btn-edit-exam">调整</button>
             </div>
           </div>`
        : '';

      const startLabel =
        plan.totalMixReviews > 0 && plan.newQueue.length > 0
          ? `开始混合学习（新词 ${plan.newQueue.length} + 复习 ${plan.totalMixReviews} 一起学）`
          : plan.totalMixReviews > 0
          ? `开始复习巩固（${totalTodayTask} 词）`
          : `开始学习（${totalTodayTask} 词 · 五维巩固）`;

      root.innerHTML = `
        ${deckChipsHtml}
        ${unitChipsHtml}
        ${examBarHtml}

        <div class="card hero-card">
          <div class="hero-main-row">
            <div style="min-width:0;flex:1">
              <h2 class="hero-greeting">${activeDeck ? U.esc(activeDeck.name) : '全部词书'}${this.settings.activeUnit ? ' · ' + U.esc(this.settings.activeUnit) : ''}</h2>
              <div class="hero-meta">
                已学 ${plan.learnedCount}/${plan.totalScope} · 连续 ${streak} 天${plan.estMin ? ' · 约 ' + plan.estMin + ' 分钟' : ''}${plan.tomorrowDue ? ' · 明日待复 ' + plan.tomorrowDue : ''}
                ${!exam ? ` · <button type="button" id="btn-set-exam" style="border:none;background:none;padding:0;color:var(--ink-1);font-weight:600;text-decoration:underline;cursor:pointer">考期</button>` : ''}
              </div>
            </div>
            <div class="hero-ring" title="今日完成度 ${pct}%">
              <svg viewBox="0 0 58 58">
                <circle cx="29" cy="29" r="${r}" fill="none" stroke="var(--bg-subtle)" stroke-width="4.5" />
                <circle cx="29" cy="29" r="${r}" fill="none" stroke="var(--ink-1)" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" />
              </svg>
              <div class="hero-ring-txt">${pct}%</div>
            </div>
          </div>

          <div class="today-nums">
            <div class="today-num-box">
              <div class="today-num-val">${plan.newQueue.length}</div>
              <div class="today-num-lbl">待学新词 (${newDone}/${plan.dailyNewTarget})</div>
            </div>
            <div class="today-num-box">
              <div class="today-num-val">${plan.totalMixReviews}</div>
              <div class="today-num-lbl">混合复习词</div>
            </div>
            <div class="today-num-box">
              <div class="today-num-val">${plan.learning.length}</div>
              <div class="today-num-lbl">巩固中</div>
            </div>
          </div>

          ${
            totalTodayTask > 0
              ? `<button type="button" class="btn primary lg block" id="btn-start-study">${startLabel}</button>`
              : `<div style="display:flex;flex-direction:column;gap:8px">
                  <div class="feedback-banner good"><span>今日 ${plan.dailyNewTarget} 新词与到期复习已全部完成</span></div>
                  <div class="dock-row">
                    ${plan.allNewCount > 0 ? `<button type="button" class="btn primary" id="btn-extra-new">加学 10 新词</button>` : ''}
                    <button type="button" class="btn" id="btn-sec-done">科学二次学习</button>
                  </div>
                </div>`
          }

          <div class="today-progress-wrap">
            <div class="today-progress-head">
              <span>今日新词 ${newDone}/${plan.dailyNewTarget}（不含复习） · 今日复习 ${revDone}</span>
              <span>剩余未学 ${plan.allNewCount}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>
        </div>

        <div class="minimal-actions">
          <button type="button" class="minimal-act-btn" id="q-secondary">
            <strong>二次学习</strong>
            <span>${plan.reviews.length ? plan.reviews.length + ' 词到期复习' : plan.learnedCount ? '已学词科学强化' : '学后自动开启'}</span>
          </button>
          <button type="button" class="minimal-act-btn" id="q-today-list">
            <strong>今日已学 (${todayEntries.length})</strong>
            <span>遮义背后回忆</span>
          </button>
          <button type="button" class="minimal-act-btn" id="q-cram">
            <strong>单元突击</strong>
            <span>拼写 / 听写自测</span>
          </button>
        </div>
      `;

      U.$$('#today-deck-chips .chip', root).forEach((ch) => {
        ch.addEventListener('click', () => {
          this.settings.activeDeckId = ch.dataset.deck;
          this.settings.activeUnit = '';
          this.browse.deckId = ch.dataset.deck;
          this.saveSettings();
          this.renderToday();
        });
      });
      U.$$('#today-unit-chips .chip', root).forEach((ch) => {
        ch.addEventListener('click', () => {
          this.settings.activeUnit = ch.dataset.unit;
          this.saveSettings();
          this.renderToday();
        });
      });
      const applyRec = U.$('#btn-apply-rec', root);
      if (applyRec && exam) {
        applyRec.addEventListener('click', () => {
          this.settings.dailyNew = exam.recDaily;
          this.saveSettings().then(() => { U.toast('已设为每日 ' + exam.recDaily + ' 新词', 'ok'); this.renderToday(); });
        });
      }
      const setExam = U.$('#btn-set-exam', root) || U.$('#btn-edit-exam', root);
      if (setExam) setExam.addEventListener('click', () => this.openExamModal());

      const startBtn = U.$('#btn-start-study', root);
      if (startBtn) startBtn.addEventListener('click', () => this.startStudy(0));
      const extraBtn = U.$('#btn-extra-new', root);
      if (extraBtn) extraBtn.addEventListener('click', () => this.startStudy(10));
      const secDone = U.$('#btn-sec-done', root);
      if (secDone) secDone.addEventListener('click', () => this.openSecondaryModal());

      U.$('#q-secondary', root).addEventListener('click', () => this.openSecondaryModal());
      U.$('#q-today-list', root).addEventListener('click', () => {
        this.recall.dayKey = 'today';
        this.recall.filter = 'all';
        this.setTab('stats');
      });
      U.$('#q-cram', root).addEventListener('click', () => this.openCramModal());
    },

    /* ---------------- 科学二次学习弹窗 ---------------- */
    openSecondaryModal() {
      const plan = this.computeTodayPlan();
      const todayEntries = this.getDayWordEntries('today');
      const weakAll = this.getWeakLearnedCards(this.settings.activeDeckId, this.settings.activeUnit);
      if (!weakAll.length && !todayEntries.length) {
        return U.toast('还没有已学过的单词，先背完第一批新词吧', 'info');
      }

      U.modal({
        title: '科学二次学习（已学词巩固）',
        body: `
          <p class="card-sub" style="margin-bottom:12px">针对已学过的单词按 FSRS 记忆保持率从低到高排序，采用主动回忆、形近词辨析与拼写进行二次强化，答错立即加入间隔重学。</p>
          <div class="field">
            <label>选择二次学习队列</label>
            <select class="select sm" id="sec-mode">
              ${plan.reviews.length ? `<option value="due">FSRS 到期复习词（${plan.reviews.length} 词，最接近遗忘边缘）</option>` : ''}
              ${todayEntries.length ? `<option value="today">今天学过的词（${todayEntries.length} 词，适合睡前二次巩固）</option>` : ''}
              <option value="weak">全部已学最易忘词（按遗忘风险排序，共 ${weakAll.length} 词）</option>
            </select>
          </div>
          <div class="field">
            <label>本轮词数</label>
            <select class="select sm" id="sec-limit">
              <option value="20">20 词</option>
              <option value="40" selected>40 词</option>
              <option value="80">80 词</option>
              <option value="9999">全部</option>
            </select>
          </div>
        `,
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '开始二次学习',
            cls: 'primary',
            onClick: (m) => {
              const mode = U.$('#sec-mode', m).value;
              const limit = parseInt(U.$('#sec-limit', m).value, 10) || 40;
              if (mode === 'due') {
                this.startSecondary(plan.reviews.slice(0, limit).map((c) => c.id), [], 'FSRS 二次复习');
              } else if (mode === 'today') {
                // 今日学过的词：答错过的优先，再按稳定度从低到高
                const sorted = todayEntries
                  .slice()
                  .sort((a, b) => (b.wrongCount - a.wrongCount) || ((a.card.S || 0) - (b.card.S || 0)))
                  .slice(0, limit)
                  .map((e) => e.card.id);
                this.startSecondary([], sorted, '今日所学二次巩固');
              } else {
                const today = this.today();
                const picked = weakAll.slice(0, limit);
                const dueIds = picked.filter((c) => c.state === 'review' && c.dueDay != null && c.dueDay <= today).map((c) => c.id);
                const secIds = picked.filter((c) => !dueIds.includes(c.id)).map((c) => c.id);
                this.startSecondary(dueIds, secIds, '已学薄弱词二次学习');
              }
              return true;
            },
          },
        ],
      });
    },

    openExamModal() {
      const s = this.settings;
      U.modal({
        title: '设置备考目标',
        body: `
          <div class="field"><label>考试名称</label><input type="text" class="input sm" id="ex-name" value="${U.esc(s.examName)}" placeholder="如：大学英语期末考" /></div>
          <div class="field"><label>考试日期</label><input type="date" class="input sm" id="ex-date" value="${U.esc(s.examDate)}" /></div>
        `,
        actions: [
          ...(s.examDate
            ? [{ label: '清除', cls: 'ghost', onClick: () => { s.examDate = ''; s.examName = ''; this.saveSettings().then(() => this.renderToday()); return true; } }]
            : [{ label: '取消', cls: 'ghost' }]),
          {
            label: '保存',
            cls: 'primary',
            onClick: (m) => {
              s.examName = U.$('#ex-name', m).value.trim() || '目标考试';
              s.examDate = U.$('#ex-date', m).value.trim();
              this.saveSettings().then(() => this.renderToday());
              return true;
            },
          },
        ],
      });
    },

    openCramModal(defaultType) {
      const scope = this.cardsInScope(this.settings.activeDeckId, '').filter((c) => !c.suspended);
      if (!scope.length) return U.toast('当前词书没有可用单词', 'warn');
      const units = this.sortUnits(Array.from(new Set(scope.map((c) => c.unit).filter(Boolean))));
      const defRange = this.settings.activeUnit ? 'unit:' + this.settings.activeUnit : 'all';
      U.modal({
        title: '单元突击 / 专项测验',
        body: `
          <div class="field">
            <label>范围</label>
            <select class="select sm" id="cram-range">
              <option value="all" ${defRange === 'all' ? 'selected' : ''}>全部单词（${scope.length}）</option>
              <option value="learned">已学单词（${scope.filter((c) => c.state !== 'new').length}）</option>
              <option value="new">未学新词（${scope.filter((c) => c.state === 'new').length}）</option>
              <option value="hard">易错高难（${scope.filter((c) => c.leech || c.lapses > 0 || (c.D || 0) >= 6.5).length}）</option>
              ${units.map((u) => `<option value="unit:${U.esc(u)}" ${defRange === 'unit:' + u ? 'selected' : ''}>${U.esc(u)}（${scope.filter((c) => c.unit === u).length}）</option>`).join('')}
            </select>
          </div>
          <div class="field-row">
            <div class="field">
              <label>题型</label>
              <select class="select sm" id="cram-type">
                <option value="mix" ${!defaultType || defaultType === 'mix' ? 'selected' : ''}>混合题型</option>
                <option value="ec" ${defaultType === 'ec' ? 'selected' : ''}>英 → 中</option>
                <option value="ce" ${defaultType === 'ce' ? 'selected' : ''}>中 → 英</option>
                <option value="listen" ${defaultType === 'listen' ? 'selected' : ''}>听音辨义</option>
                <option value="spell" ${defaultType === 'spell' ? 'selected' : ''}>看义拼写</option>
                <option value="dictation" ${defaultType === 'dictation' ? 'selected' : ''}>纯听写</option>
                <option value="flip" ${defaultType === 'flip' ? 'selected' : ''}>极速翻卡</option>
              </select>
            </div>
            <div class="field">
              <label>题量</label>
              <select class="select sm" id="cram-count">
                <option value="20">20 词</option>
                <option value="40" selected>40 词</option>
                <option value="60">60 词</option>
                <option value="9999">全部</option>
              </select>
            </div>
          </div>
        `,
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '开始',
            cls: 'primary',
            onClick: (m) => {
              const range = U.$('#cram-range', m).value;
              const type = U.$('#cram-type', m).value;
              const limit = parseInt(U.$('#cram-count', m).value, 10) || 40;
              let list = scope;
              if (range === 'learned') list = scope.filter((c) => c.state !== 'new');
              else if (range === 'new') list = scope.filter((c) => c.state === 'new');
              else if (range === 'hard') list = scope.filter((c) => c.leech || c.lapses > 0 || (c.D || 0) >= 6.5);
              else if (range.startsWith('unit:')) list = scope.filter((c) => c.unit === range.slice(5));
              if (!list.length) { U.toast('该范围没有单词', 'warn'); return false; }
              this.startCram(U.shuffle(list).slice(0, limit).map((c) => c.id), type, '单元突击');
              return true;
            },
          },
        ],
      });
    },

    /* ========================================================================
       学习会话：一步式科学回忆（先判断再核对）+ 纯手动下一个 + 丝滑切词动画
       ======================================================================== */
    transitionCard(dir, fn) {
      if (this._transitioning) return;
      const cardEl = U.$('#study-card');
      if (!cardEl) { fn(dir); return; }
      this._transitioning = true;
      cardEl.classList.remove('anim-enter-next', 'anim-enter-prev', 'anim-shake');
      cardEl.classList.add(dir === 'prev' ? 'anim-leave-prev' : 'anim-leave-next');
      setTimeout(() => {
        this._transitioning = false;
        fn(dir);
      }, 145);
    },

    startStudy(extraNew, overrideDeckId) {
      if (overrideDeckId != null) {
        this.settings.activeDeckId = overrideDeckId;
        this.settings.activeUnit = '';
        this.saveSettings();
      }
      const plan = this.computeTodayPlan();
      const active = plan.learning.map((c) => ({
        cardId: c.id,
        kind: c.state === 'relearning' ? 'relearn' : 'learn',
        steps: c.pendingSteps && c.pendingSteps.length ? c.pendingSteps.slice() : ['ce', 'spell'],
        dueAt: 0,
        done: 0,
        fails: 0,
        extra: 0,
      }));
      const reviewIds = plan.reviews.map((c) => c.id);
      const secondaryIds = (plan.autoSecondary || []).map((c) => c.id);
      let newIds;
      if (extraNew > 0) {
        const allNew = this.cardsInScope(this.settings.activeDeckId, this.settings.activeUnit)
          .filter((c) => !c.suspended && c.state === 'new')
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        newIds = allNew.slice(0, extraNew).map((c) => c.id);
      } else {
        newIds = plan.newQueue.map((c) => c.id);
      }
      if (!active.length && !reviewIds.length && !secondaryIds.length && !newIds.length) {
        return U.toast('当前范围没有待学或待复单词', 'info');
      }
      this.session = new VT.Session(this, { mode: 'study', active, reviewIds, secondaryIds, newIds });
      this.sessionTitle = '学习';
      this.enterStudyMode();
    },

    startSecondary(reviewIds, secondaryIds, title) {
      if ((!reviewIds || !reviewIds.length) && (!secondaryIds || !secondaryIds.length)) {
        return U.toast('没有可二次学习的单词', 'info');
      }
      this.session = new VT.Session(this, {
        mode: 'secondary',
        reviewIds: (reviewIds || []).slice(),
        secondaryIds: (secondaryIds || []).slice(),
      });
      this.sessionTitle = title || '科学二次学习';
      this.enterStudyMode();
    },

    startCram(cardIds, cramType, title) {
      if (!cardIds || !cardIds.length) return U.toast('没有可练习的单词', 'warn');
      this.session = new VT.Session(this, { mode: 'cram', cramType: cramType || 'mix', cramIds: cardIds.slice() });
      this.sessionTitle = title || '突击';
      this.enterStudyMode();
    },

    enterStudyMode() {
      this._transitioning = false;
      document.body.classList.add('in-study');
      U.$$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-study'));
      this.prepareNextCard(null, 'next');
    },

    exitStudy() {
      const hadWork = !!(this.session && this.session.stats && this.session.stats.answers > 0);
      this._transitioning = false;
      VT.tts.stop();
      this.session = null;
      this.studyUI = null;
      document.body.classList.remove('in-study');
      U.$$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + this.tab));
      this.render();
      if (hadWork && VT.sync) VT.sync.scheduleAutoPush(1200);
    },

    prefetchUpcomingAudio() {
      if (!this.session) return;
      const nextIds = [this.session.newQ[0], this.session.reviewQ[0], this.session.secondaryQ[0], this.session.cramQ[0]].filter(Boolean);
      nextIds.slice(0, 2).forEach((id) => {
        const c = this.cards.get(id);
        if (c) VT.tts.prefetch(c.word, this.settings.accent);
      });
    },

    prepareNextCard(existingItem, enterDir) {
      if (!this.session) return;
      const it = existingItem || this.session.next();
      if (!it) {
        this.studyUI = { done: true };
        sfx.play('done');
        this.renderStudy();
        return;
      }
      const card = this.cards.get(it.cardId);
      let qtype = it.qtype;
      let options = null;
      let cloze = null;

      if (qtype === 'ec' || qtype === 'listen') {
        options = card.meaning ? Q.buildOptions(card, this.getOptionPool(card), 'meaning') : null;
        if (!options) qtype = 'flip';
      } else if (qtype === 'ce') {
        options = card.meaning ? Q.buildOptions(card, this.getOptionPool(card), 'word') : null;
        if (!options) qtype = 'flip';
      } else if (qtype === 'cloze') {
        cloze = Q.clozeInfo(card);
        if (!cloze) qtype = 'spell';
      }

      this.studyUI = {
        done: false,
        item: it,
        card,
        qtype,
        options,
        cloze,
        revealed: false,
        chosenIdx: null,
        spellResult: null,
        hintLevel: 0,
        pendingRating: null,
        banner: null,
        retypeDone: false,
        enterDir: enterDir || 'next',
        justWrong: false,
      };
      this.renderStudy();
      this.prefetchUpcomingAudio();

      if (this.settings.autoSpeak || qtype === 'listen' || qtype === 'dictation') {
        if (qtype === 'intro' || qtype === 'flip' || qtype === 'ec' || qtype === 'listen' || qtype === 'dictation') {
          const btn = U.$('#view-study [data-act="speak"]');
          this.speak(card.word, false, btn);
        }
      }
    },

    speak(text, slow, btnEl) {
      if (!text) return;
      const rate = slow ? Math.max(0.6, (this.settings.speechRate || 0.95) * 0.72) : this.settings.speechRate || 0.95;
      U.$$('.speak-btn.speaking').forEach((el) => el.classList.remove('speaking'));
      VT.tts.speak(text, this.settings.accent, rate, {
        onStart: () => { if (btnEl) btnEl.classList.add('speaking'); },
        onEnd: () => { if (btnEl) btnEl.classList.remove('speaking'); },
      });
    },

    highlightExample(card) {
      const ex = card.example || '';
      if (!ex) return '';
      const info = Q.clozeInfo(card);
      if (!info) return U.esc(ex);
      return `${U.esc(info.before)}<mark class="ex-hl">${U.esc(info.answer)}</mark>${U.esc(info.after)}`;
    },

    makeHintMask(word, level) {
      const clean = String(word || '').split('/')[0].replace(/\(.*?\)/g, '').trim();
      if (!clean) return '';
      return clean
        .split('')
        .map((ch, i) => {
          if (!/[A-Za-z]/.test(ch)) return ch;
          if (i === 0) return ch;
          if (level >= 3 && (i === clean.length - 1 || i % 2 === 0)) return ch;
          if (level >= 2 && (i === clean.length - 1 || i % 3 === 0)) return ch;
          return '_';
        })
        .join(' ');
    },

    letterCount(word) {
      const clean = String(word || '').split('/')[0].replace(/\(.*?\)/g, '').trim();
      return (clean.match(/[A-Za-z]/g) || []).length;
    },

    suspendCurrentCard() {
      if (!this.session || !this.studyUI || !this.studyUI.card) return;
      const card = this.studyUI.card;
      card.suspended = true;
      card.updatedAt = Date.now();
      this.saveCard(card);
      this.session._drop(card.id);
      this.session.current = null;
      U.toast('已斩词：' + card.word, 'info', 1400);
      this.transitionCard('next', () => this.prepareNextCard(null, 'next'));
    },

    /** 自动从词库中检索最易混淆的形近词（防止串词，记得更清晰） */
    findConfusables(card) {
      if (!card || !card.word || card.word.length < 4 || /\s/.test(card.word)) return [];
      const key = U.normWord(card.word);
      const seen = new Set([key]);
      const hits = [];
      for (const c of this.cards.values()) {
        if (!c.meaning || !c.word || /\s/.test(c.word)) continue;
        const k = U.normWord(c.word);
        if (seen.has(k)) continue;
        seen.add(k);
        const s = Q.similarity(card.word, c.word);
        if (s >= 0.64) hits.push({ c, s });
      }
      hits.sort((a, b) => b.s - a.s);
      return hits.slice(0, 2).map((x) => x.c);
    },

    /** 一步式科学回忆：直接先选「不认识 / 模糊 / 认识」，立即展开释义供核对，手动点「下一个」 */
    judgeRecall(rating) {
      const ui = this.studyUI;
      if (!ui || ui.revealed) return;
      ui.revealed = true;
      ui.pendingRating = rating;
      const it = ui.item;
      const prev = this.session.preview() || {};

      if (rating === 1) {
        sfx.play('wrong');
        ui.banner = {
          cls: 'again',
          text: it.kind === 'intro' ? '不认识 · 8词后开启 4 轮跨模态巩固（英中→听音→中英→拼写）' : '不认识 · 6词后开启 3 轮间隔重学',
        };
      } else if (rating === 2) {
        sfx.play('ok');
        ui.banner = {
          cls: 'good',
          text: it.kind === 'intro' ? '模糊 · 8词后开启 3 轮巩固（英中→中英→拼写）' : '模糊 · 8词后追加 1 轮主动提取巩固',
        };
      } else {
        sfx.play('ok');
        const ivl = it.kind === 'review' && prev[3] ? ` · 预计 ${prev[3]}后复习` : it.kind === 'intro' ? ' · 8词后经中英与拼写 2 轮防伪熟校验' : ' · 已巩固';
        ui.banner = { cls: 'good', text: '认识' + ivl + '（想错了可点左侧纠正）' };
      }
      this.renderStudy();
    },

    correctToForgot() {
      const ui = this.studyUI;
      if (!ui || !ui.revealed) return;
      ui.pendingRating = 1;
      ui.justWrong = true;
      sfx.play('wrong');
      ui.banner = { cls: 'again', text: '已更正为不认识 · 稍后间隔重练' };
      this.renderStudy();
    },

    renderStudy() {
      const root = U.$('#view-study');
      if (!this.session || !this.studyUI) return;
      if (this.studyUI.done) return this.renderStudySummary(root);

      const ui = this.studyUI;
      const card = ui.card;
      const it = ui.item;
      const counts = this.session.counts();
      const pct = Math.round(this.session.progress() * 100);
      const qtype = ui.qtype;
      const activeEntry = this.session.active.find((a) => a.cardId === card.id);
      const today = this.today();
      const ret = this.cardRetrievability(card, today);

      let cardAnimCls = '';
      if (ui.enterDir === 'next') cardAnimCls += 'anim-enter-next ';
      else if (ui.enterDir === 'prev') cardAnimCls += 'anim-enter-prev ';
      if (ui.justWrong) cardAnimCls += 'anim-shake ';
      ui.enterDir = null;
      ui.justWrong = false;

      let stepHtml = '';
      if (activeEntry) {
        const total = activeEntry.done + activeEntry.steps.length;
        const dots = [];
        for (let i = 0; i < total; i++) {
          dots.push(`<span class="step-dot ${i < activeEntry.done ? 'done' : i === activeEntry.done ? 'cur' : ''}"></span>`);
        }
        stepHtml = `<span class="step-meta"><span>${activeEntry.done + 1}/${total}</span><span class="step-dots">${dots.join('')}</span></span>`;
      }

      const barsSvg = `<span class="voice-bars" aria-hidden="true"><i></i><i></i><i></i></span>`;
      const speakRow = (big) =>
        `<button type="button" class="speak-btn ${big ? 'big' : ''}" data-act="speak" title="播放发音 (R)">
           ${barsSvg}<span>${big ? '播放读音' : this.settings.accent === 'uk' ? '英' : '美'}</span>
         </button>
         <button type="button" class="speak-btn" data-act="flip-accent">${this.settings.accent === 'uk' ? '切美音' : '切英音'}</button>` +
        (big ? `<button type="button" class="speak-btn" data-act="speak-slow">慢速</button>` : '');

      const typeBadge =
        it.kind === 'secondary'
          ? '二次学习 · ' + (Q.TYPE_LABEL[qtype] || qtype)
          : it.kind === 'review' && qtype === 'flip'
          ? '二次复习'
          : Q.TYPE_LABEL[qtype] || qtype;

      let bodyHtml = '';
      if (qtype === 'intro' || qtype === 'flip') {
        bodyHtml = `
          <div class="word-hero">
            <div class="word-display">${U.esc(card.word)}${card.star ? '<span class="word-star" title="更高要求">*</span>' : ''}</div>
            <div class="word-phon-row">
              ${card.phonetic ? `<span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}
              ${speakRow(false)}
            </div>
          </div>`;
      } else if (qtype === 'ec') {
        bodyHtml = `
          <div class="word-hero">
            <div class="word-display">${U.esc(card.word)}${card.star ? '<span class="word-star">*</span>' : ''}</div>
            <div class="word-phon-row">
              ${card.phonetic ? `<span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}
              ${speakRow(false)}
            </div>
          </div>
          ${this.renderChoiceListHtml(ui, 'meaning')}`;
      } else if (qtype === 'ce') {
        bodyHtml = `
          <div class="prompt-meaning">
            ${card.pos ? `<span class="pos-tag">${U.esc(card.pos)}</span>` : ''}
            <span class="meaning-main">${U.richMeaning(card.meaning) || '（未填释义）'}</span>
          </div>
          ${this.renderChoiceListHtml(ui, 'word')}`;
      } else if (qtype === 'listen') {
        bodyHtml = `
          <div class="word-hero">
            ${
              ui.revealed
                ? `<div class="word-display">${U.esc(card.word)}</div>
                   <div class="word-phon-row">${card.phonetic ? `<span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}${speakRow(false)}</div>`
                : `<div class="word-phon-row" style="margin-top:4px">${speakRow(true)}</div>
                   <p class="card-sub" style="margin-top:10px">听发音，选出正确释义</p>`
            }
          </div>
          ${this.renderChoiceListHtml(ui, 'meaning')}`;
      } else if (qtype === 'spell' || qtype === 'dictation' || qtype === 'cloze') {
        bodyHtml = this.renderTypingBodyHtml(ui, speakRow);
      }

      let revealHtml = '';
      if (ui.revealed) {
        const confusables = this.findConfusables(card);
        const confuseHtml = confusables.length
          ? `<div class="confuse-box">
               <span class="confuse-lbl">易混辨析</span>
               ${confusables
                 .map(
                   (cw) =>
                     `<button type="button" class="confuse-chip" data-csay="${U.esc(cw.word)}" title="点击听读音"><b>${U.esc(cw.word)}</b> ${U.esc(U.shortMeaning(cw.meaning, 12))}</button>`
                 )
                 .join('')}
             </div>`
          : '';

        revealHtml = `
          <div class="reveal-panel">
            ${ui.banner ? `<div class="feedback-banner ${ui.banner.cls}"><span>${U.esc(ui.banner.text)}</span></div>` : ''}
            ${
              qtype !== 'ce' && qtype !== 'spell' && qtype !== 'cloze'
                ? `<div class="reveal-meaning">
                     ${card.pos ? `<span class="pos-tag">${U.esc(card.pos)}</span>` : ''}
                     <span>${U.richMeaning(card.meaning) || '（未填释义）'}</span>
                   </div>`
                : `<div class="reveal-meaning" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                     <div>
                       <span style="font-family:var(--font-en);font-weight:800;font-size:20px;color:var(--ink-1)">${U.esc(card.word)}</span>
                       ${card.phonetic ? ` <span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}
                     </div>
                     ${speakRow(false)}
                   </div>
                   <div style="font-size:15px;color:var(--ink-2)">
                     ${card.pos ? `<span class="pos-tag">${U.esc(card.pos)}</span>` : ''}${U.richMeaning(card.meaning)}
                   </div>`
            }
            ${card.enDef ? `<div class="en-def">${U.esc(card.enDef)}</div>` : ''}
            ${confuseHtml}
            ${
              card.example
                ? `<div class="example-box">
                     <div class="example-en">${this.highlightExample(card)} <button type="button" class="speak-btn" style="padding:2px 7px;font-size:11px;margin-left:4px" data-act="speak-ex">读</button></div>
                     ${card.exampleCn ? `<div class="example-cn">${U.esc(card.exampleCn)}</div>` : ''}
                   </div>`
                : ''
            }
            ${card.note ? `<div class="note-box"><strong>助记</strong>${U.esc(card.note)}</div>` : ''}
            <div class="mem-meta-row">
              <span>${card.S > 0 ? `稳定度 ${U.fmtIvl(card.S)}${ret != null ? ' · 保持率 ' + Math.round(ret * 100) + '%' : ''}` : '首次学习'}</span>
              <div style="display:flex;gap:4px">
                <button type="button" class="btn ghost sm" style="min-height:26px;padding:0 8px" data-act="suspend-card">太熟斩词</button>
                <button type="button" class="btn ghost sm" style="min-height:26px;padding:0 8px" data-act="edit-card">${card.note ? '编辑' : '+ 助记'}</button>
              </div>
            </div>
          </div>`;
      }

      const dockHtml = this.renderStudyDockHtml(ui);

      root.innerHTML = `
        <div class="study-shell">
          <div class="study-bar">
            <button type="button" class="icon-btn" id="study-exit" title="返回" aria-label="返回">←</button>
            <div class="study-counts">
              <span>新 <b>${counts.new}</b></span>
              <span>·</span>
              <span>固 <b>${counts.learn}</b></span>
              <span>·</span>
              <span>复 <b>${counts.review}</b></span>
            </div>
            <div class="study-tools">
              <button type="button" class="icon-btn" id="study-undo" title="撤销 (Z)" ${this.session.canUndo() ? '' : 'disabled'}>↩</button>
              <button type="button" class="icon-btn" id="study-edit" title="编辑词条">✎</button>
            </div>
          </div>
          <div class="study-prog"><div class="study-prog-fill" style="width:${pct}%"></div></div>

          <div class="study-stage">
            <div class="study-card ${cardAnimCls}" id="study-card">
              <div class="study-card-meta">
                <div class="meta-left">
                  <span class="pill outline">${U.esc(typeBadge)}</span>
                  ${card.unit ? `<span class="pill">${U.esc(card.unit)}</span>` : ''}
                  ${card.leech ? `<span class="pill solid">顽固词</span>` : ''}
                </div>
                ${stepHtml}
              </div>
              ${bodyHtml}
              ${revealHtml}
            </div>
          </div>

          <div class="study-dock">${dockHtml}</div>
        </div>`;

      U.$('#study-exit', root).addEventListener('click', () => this.exitStudy());
      U.$('#study-undo', root).addEventListener('click', () => this.doUndo());
      U.$('#study-edit', root).addEventListener('click', () => this.openCardModal(card.id, true));

      U.$$('[data-act="speak"]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.speak(card.word, false, b); }));
      U.$$('[data-csay]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.speak(b.dataset.csay, false, b); }));
      U.$$('[data-act="speak-slow"]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.speak(card.word, true, b); }));
      U.$$('[data-act="speak-ex"]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.speak(card.example, false, b); }));
      U.$$('[data-act="flip-accent"]', root).forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this.settings.accent = this.settings.accent === 'uk' ? 'us' : 'uk';
          this.saveSettings();
          this.renderStudy();
          const sp = U.$('#view-study [data-act="speak"]');
          this.speak(card.word, false, sp);
        });
      });
      U.$$('[data-act="edit-card"]', root).forEach((b) => b.addEventListener('click', () => this.openCardModal(card.id, true)));
      U.$$('[data-act="suspend-card"]', root).forEach((b) => b.addEventListener('click', () => this.suspendCurrentCard()));

      U.$$('[data-judge]', root).forEach((b) => b.addEventListener('click', () => this.judgeRecall(parseInt(b.dataset.judge, 10))));
      U.$$('.choice-btn', root).forEach((b) => b.addEventListener('click', () => this.handleChoice(parseInt(b.dataset.idx, 10))));

      const giveUpBtn = U.$('#btn-giveup', root);
      if (giveUpBtn) giveUpBtn.addEventListener('click', () => this.giveUpQuiz());
      const nextBtn = U.$('#btn-next-card', root);
      if (nextBtn) nextBtn.addEventListener('click', () => this.commitAnswer(ui.pendingRating || 3));
      const wrongBtn = U.$('#btn-correct-wrong', root);
      if (wrongBtn) wrongBtn.addEventListener('click', () => this.correctToForgot());
      const markHardBtn = U.$('#btn-mark-hard', root);
      if (markHardBtn) markHardBtn.addEventListener('click', () => this.commitAnswer(2));
      const retryBtn = U.$('#btn-retry-spell', root);
      if (retryBtn) {
        retryBtn.addEventListener('click', () => {
          ui.revealed = false;
          ui.spellResult = null;
          ui.pendingRating = null;
          ui.banner = null;
          this.renderStudy();
        });
      }
      const hintBtn = U.$('#btn-spell-hint', root);
      if (hintBtn) hintBtn.addEventListener('click', () => this.bumpSpellHint());

      const spellForm = U.$('#spell-form', root);
      if (spellForm) {
        const inp = U.$('#spell-input', root);
        if (inp && !ui.revealed) setTimeout(() => inp.focus(), 40);
        spellForm.addEventListener('submit', (e) => {
          e.preventDefault();
          if (inp) this.handleSpellSubmit(inp.value);
        });
      }
      const retypeForm = U.$('#retype-form', root);
      if (retypeForm) {
        const rinp = U.$('#retype-input', root);
        retypeForm.addEventListener('submit', (e) => {
          e.preventDefault();
          const target = ui.cloze ? ui.cloze.answer : card.word;
          const chk = Q.checkSpelling(rinp.value, target, ui.cloze ? [card.word] : null);
          if (chk.verdict === 'correct') {
            ui.retypeDone = true;
            sfx.play('ok');
            this.renderStudy();
          } else {
            sfx.play('wrong');
            rinp.focus();
          }
        });
      }
    },

    bumpSpellHint() {
      const ui = this.studyUI;
      if (!ui || ui.revealed) return;
      if (ui.qtype !== 'spell' && ui.qtype !== 'dictation' && ui.qtype !== 'cloze') return;
      if (ui.hintLevel >= 3) return;
      ui.hintLevel++;
      this.renderStudy();
    },

    renderChoiceListHtml(ui, mode) {
      return (
        `<div class="choice-list">` +
        ui.options
          .map((o, idx) => {
            let cls = '';
            let keyChar = String(idx + 1);
            if (ui.revealed) {
              if (o.correct) { cls = 'is-correct'; keyChar = '✓'; }
              else if (idx === ui.chosenIdx) { cls = 'is-wrong'; keyChar = '✕'; }
              else cls = 'is-dim';
            }
            const label =
              mode === 'word'
                ? `<span class="choice-word">${U.esc(o.word)}</span>`
                : `<span>${o.pos ? `<span class="pos-tag">${U.esc(o.pos)}</span>` : ''}${U.richMeaning(o.meaning, 32)}</span>`;
            return `<button type="button" class="choice-btn ${cls}" data-idx="${idx}" ${ui.revealed ? 'disabled' : ''}>
              <span class="choice-key">${keyChar}</span>
              <div>${label}</div>
            </button>`;
          })
          .join('') +
        `</div>`
      );
    },

    renderTypingBodyHtml(ui, speakRow) {
      const card = ui.card;
      const qtype = ui.qtype;
      const target = ui.cloze ? ui.cloze.answer : card.word;
      const nLetters = this.letterCount(target);

      let promptHtml = '';
      if (qtype === 'spell') {
        promptHtml = `
          <div class="prompt-meaning">
            ${card.pos ? `<span class="pos-tag">${U.esc(card.pos)}</span>` : ''}
            <span class="meaning-main">${U.richMeaning(card.meaning) || '（未填释义）'}</span>
            ${card.phonetic ? `<div class="phonetic-text" style="margin-top:6px">${U.esc(card.phonetic)}</div>` : ''}
          </div>`;
      } else if (qtype === 'dictation') {
        promptHtml = `
          <div class="word-hero">
            <div class="word-phon-row">${speakRow(true)}</div>
            <p class="card-sub" style="margin-top:10px">${ui.hintLevel >= 1 ? (card.pos ? U.esc(card.pos) + ' ' : '') + U.richMeaning(card.meaning, 30) : '听发音，拼写出完整单词'}</p>
          </div>`;
      } else if (qtype === 'cloze' && ui.cloze) {
        const c = ui.cloze;
        promptHtml = `
          <div class="cloze-sentence">
            ${U.esc(c.before)}<span class="cloze-blank">${ui.revealed ? U.esc(c.answer) : '&nbsp;&nbsp;&nbsp;&nbsp;'}</span>${U.esc(c.after)}
          </div>
          <div class="card-sub" style="text-align:center">
            ${card.exampleCn ? U.esc(card.exampleCn) + ' · ' : ''}${card.pos ? U.esc(card.pos) + ' ' : ''}${U.richMeaning(card.meaning, 24)}
          </div>`;
      }

      if (!ui.revealed) {
        const mask = ui.hintLevel > 0 ? this.makeHintMask(target, ui.hintLevel) : '';
        const hintLabel = ui.hintLevel === 0 ? '提示首字母' : ui.hintLevel === 1 ? '再多提示' : ui.hintLevel === 2 ? '更多字母' : '已全提示';
        return `
          ${promptHtml}
          <form class="spell-form" id="spell-form" autocomplete="off">
            <input type="text" id="spell-input" class="spell-input" placeholder="输入拼写（${nLetters} 字母）" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" enterkeyhint="done" />
            <div class="spell-hint-row">
              <span class="spell-mask">${U.esc(mask || (nLetters ? nLetters + ' 个字母' : ''))}</span>
              <button type="button" class="btn ghost sm" id="btn-spell-hint" ${ui.hintLevel >= 3 ? 'disabled' : ''}>${hintLabel}<span class="kbd desktop-kbd">Alt+H</span></button>
            </div>
          </form>`;
      }

      const res = ui.spellResult;
      if (!res) return promptHtml;
      const marks = U.diffMarks(res.typed || '', res.target);
      const charsHtml = res.target
        .split('')
        .map((ch, i) => `<span class="diff-ch ${marks[i] ? 'hit' : 'miss'}">${U.esc(ch)}</span>`)
        .join('');
      const verdictText =
        res.verdict === 'correct'
          ? '拼写正确'
          : res.verdict === 'almost'
          ? '仅差 1 字母'
          : res.typed
          ? '拼写有误（反白为漏拼/错拼）'
          : '正确答案';

      const retypeHtml =
        res.verdict === 'wrong' && !ui.retypeDone
          ? `<form id="retype-form" style="display:flex;gap:8px;margin-top:8px" autocomplete="off">
               <input type="text" id="retype-input" class="input sm" placeholder="跟拼一遍巩固（可选）" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" />
               <button type="submit" class="btn soft sm">校验</button>
             </form>`
          : ui.retypeDone
          ? `<div class="card-sub" style="color:var(--ink-1);text-align:center;margin-top:6px">✓ 已完成跟拼</div>`
          : '';

      return `
        ${promptHtml}
        <div class="diff-box">
          <div class="diff-verdict">${verdictText}</div>
          <div class="diff-target">${charsHtml}</div>
          ${res.typed && res.verdict !== 'correct' ? `<div class="diff-typed">你的输入：${U.esc(res.typed)}</div>` : ''}
          ${retypeHtml}
        </div>`;
    },

    renderStudyDockHtml(ui) {
      const qtype = ui.qtype;
      const it = ui.item;

      // 一步式回忆（intro / flip）：直接 3 选，不设中间查词步骤；揭示后手动点下一个
      if (qtype === 'intro' || qtype === 'flip') {
        if (!ui.revealed) {
          const prev = it.kind === 'review' ? this.session.preview() || {} : {};
          const isRev = it.kind === 'review' || it.kind === 'secondary';
          return `
            <div class="rate-grid-3">
              <button type="button" class="rate-btn" data-judge="1"><strong>不认识</strong><span>${isRev ? '3轮重学' : '5轮巩固'}</span></button>
              <button type="button" class="rate-btn" data-judge="2"><strong>模糊</strong><span>${isRev ? '追加巩固' : '4轮巩固'}</span></button>
              <button type="button" class="rate-btn r3" data-judge="3"><strong>认识</strong><span>${prev[3] || (isRev ? '已巩固' : '3轮校验')}</span></button>
            </div>`;
        }
        if (ui.pendingRating === 1) {
          return `<button type="button" class="btn primary lg block" id="btn-next-card">下一个 →<span class="kbd desktop-kbd" style="color:inherit;border-color:currentColor;opacity:0.5">Space</span></button>`;
        }
        return `
          <div class="dock-row">
            <button type="button" class="btn" id="btn-correct-wrong" style="flex:0 0 32%">记错了</button>
            <button type="button" class="btn primary lg" id="btn-next-card">下一个 →</button>
          </div>`;
      }

      if (qtype === 'ec' || qtype === 'ce' || qtype === 'listen') {
        if (!ui.revealed) return `<button type="button" class="btn ghost block" id="btn-giveup">没印象，看答案</button>`;
        if (ui.pendingRating === 1) return `<button type="button" class="btn primary lg block" id="btn-next-card">下一个 →</button>`;
        return `
          <div class="dock-row">
            <button type="button" class="btn" id="btn-mark-hard" style="flex:0 0 32%">有点勉强</button>
            <button type="button" class="btn primary lg" id="btn-next-card">下一个 →</button>
          </div>`;
      }

      if (!ui.revealed) {
        return `
          <div class="dock-row">
            <button type="button" class="btn ghost" id="btn-giveup" style="flex:0 0 32%">看答案</button>
            <button type="submit" form="spell-form" class="btn primary lg">检查拼写</button>
          </div>`;
      }
      if (ui.spellResult && ui.spellResult.verdict === 'almost') {
        return `
          <div class="dock-row">
            <button type="button" class="btn" id="btn-retry-spell">重拼</button>
            <button type="button" class="btn primary lg" id="btn-next-card">记作模糊，下一个 →</button>
          </div>`;
      }
      if (ui.pendingRating === 1) return `<button type="button" class="btn primary lg block" id="btn-next-card">下一个 →</button>`;
      return `
        <div class="dock-row">
          <button type="button" class="btn" id="btn-mark-hard" style="flex:0 0 32%">有点勉强</button>
          <button type="button" class="btn primary lg" id="btn-next-card">下一个 →</button>
        </div>`;
    },

    handleChoice(idx) {
      const ui = this.studyUI;
      if (!ui || ui.revealed || !ui.options || !ui.options[idx]) return;
      ui.chosenIdx = idx;
      ui.revealed = true;
      const picked = ui.options[idx];
      if (picked.correct) {
        ui.pendingRating = 3;
        ui.banner = { cls: 'good', text: '正确' };
        sfx.play('ok');
      } else {
        ui.pendingRating = 1;
        ui.justWrong = true;
        ui.banner = { cls: 'again', text: '答错了 · 将在 6 词后再次强化' };
        sfx.play('wrong');
      }
      this.renderStudy();
      if (this.settings.autoSpeak || ui.qtype === 'ce') {
        const sp = U.$('#view-study [data-act="speak"]');
        this.speak(ui.card.word, false, sp);
      }
    },

    handleSpellSubmit(val) {
      const ui = this.studyUI;
      if (!ui || ui.revealed) return;
      const target = ui.cloze ? ui.cloze.answer : ui.card.word;
      const extra = ui.cloze ? [ui.card.word] : null;
      const chk = Q.checkSpelling(val, target, extra);
      if (chk.verdict === 'empty') return U.toast('请先输入拼写', 'info', 1400);
      ui.spellResult = chk;
      ui.revealed = true;
      if (chk.verdict === 'correct') {
        const rating = ui.hintLevel >= 2 ? 2 : 3;
        ui.pendingRating = rating;
        sfx.play('ok');
        ui.banner = { cls: 'good', text: rating === 2 ? '借助提示拼对 · 记作模糊' : '拼写正确' };
      } else if (chk.verdict === 'almost') {
        ui.pendingRating = 2;
        ui.justWrong = true;
        sfx.play('wrong');
        ui.banner = { cls: 'again', text: '仅差 1 字母 · 可重拼或点下一个' };
      } else {
        ui.pendingRating = 1;
        ui.justWrong = true;
        sfx.play('wrong');
        ui.banner = { cls: 'again', text: '拼写有误 · 将在 6 词后再次强化' };
      }
      this.renderStudy();
      if (this.settings.autoSpeak) {
        const sp = U.$('#view-study [data-act="speak"]');
        this.speak(ui.card.word, false, sp);
      }
    },

    giveUpQuiz() {
      const ui = this.studyUI;
      if (!ui || ui.revealed) return;
      ui.revealed = true;
      ui.pendingRating = 1;
      ui.justWrong = true;
      sfx.play('wrong');
      if (ui.qtype === 'spell' || ui.qtype === 'dictation' || ui.qtype === 'cloze') {
        const target = ui.cloze ? ui.cloze.answer : ui.card.word;
        ui.spellResult = { verdict: 'wrong', dist: target.length, target, typed: '' };
      }
      ui.banner = { cls: 'again', text: '已加入稍后间隔巩固' };
      this.renderStudy();
      if (this.settings.autoSpeak) {
        const sp = U.$('#view-study [data-act="speak"]');
        this.speak(ui.card.word, false, sp);
      }
    },

    commitAnswer(rating) {
      if (!this.session || !this.studyUI || !this.studyUI.item || this._transitioning) return;
      const ms = Date.now() - (this.studyUI.item.shownAt || Date.now());
      const res = this.session.answer({ rating, ms });
      if (res) {
        if (res.leech) U.toast('已标记顽固词：' + res.card.word, 'warn', 2200);
        else if (res.graduated && res.interval != null) U.toast(res.card.word + ' · ' + U.fmtIvl(res.interval) + '后复习', 'ok', 1200);
      }
      this.transitionCard('next', () => this.prepareNextCard(null, 'next'));
    },

    doUndo() {
      if (!this.session || !this.session.canUndo() || this._transitioning) return;
      const prev = this.session.undo();
      if (prev) this.transitionCard('prev', () => this.prepareNextCard(prev, 'prev'));
    },

    renderStudySummary(root) {
      const st = this.session.stats;
      const acc = st.answers ? Math.round((st.correct / st.answers) * 100) : 100;
      const mistakes = st.mistakes.map((id) => this.cards.get(id)).filter(Boolean);
      root.innerHTML = `
        <div class="study-shell">
          <div class="study-bar">
            <button type="button" class="icon-btn" id="sum-back">←</button>
            <strong style="font-size:15px">本轮完成</strong>
            <span style="width:34px"></span>
          </div>
          <div class="study-stage">
            <div class="study-card anim-enter-next">
              <div class="empty-state" style="padding:10px 0 4px">
                <div class="empty-icon">✓</div>
                <h2 class="empty-title">本轮学习完成</h2>
              </div>
              <div class="summary-grid">
                <div class="summary-kpi"><strong>${st.newCount} / ${st.reviewCount}</strong><span>本轮新学 / 复习</span></div>
                <div class="summary-kpi"><strong>${acc}%</strong><span>提取正确率</span></div>
                <div class="summary-kpi"><strong>${st.answers}</strong><span>作答次数</span></div>
                <div class="summary-kpi"><strong>${U.fmtDuration(st.ms)}</strong><span>用时</span></div>
              </div>
              ${
                mistakes.length
                  ? `<div>
                       <div class="card-title-row" style="margin-bottom:8px">
                         <h4 class="card-title" style="font-size:14px">本轮错词（${mistakes.length}）</h4>
                         <button type="button" class="btn soft sm" id="sum-drill-mistakes">二次强化</button>
                       </div>
                       <div class="word-list">
                         ${mistakes
                           .map(
                             (c) => `<div class="word-row" data-cid="${U.esc(c.id)}">
                               <div class="wr-main">
                                 <div class="wr-top"><span class="wr-word">${U.esc(c.word)}</span><span class="wr-phon">${U.esc(c.phonetic)}</span></div>
                                 <div class="wr-meaning">${c.pos ? `<span class="pos-tag">${U.esc(c.pos)}</span>` : ''}${U.richMeaning(c.meaning)}</div>
                               </div>
                             </div>`
                           )
                           .join('')}
                       </div>
                     </div>`
                  : ''
              }
              <div class="dock-row">
                <button type="button" class="btn" id="sum-recall">看今日回忆列表</button>
                <button type="button" class="btn primary lg" id="sum-home">返回</button>
              </div>
            </div>
          </div>
        </div>`;
      U.$('#sum-back', root).addEventListener('click', () => this.exitStudy());
      U.$('#sum-home', root).addEventListener('click', () => this.exitStudy());
      U.$('#sum-recall', root).addEventListener('click', () => {
        this.recall.dayKey = 'today';
        this.recall.filter = 'all';
        this.tab = 'stats';
        this.exitStudy();
      });
      const drill = U.$('#sum-drill-mistakes', root);
      if (drill) drill.addEventListener('click', () => this.startSecondary([], mistakes.map((c) => c.id), '本轮错词二次强化'));
      U.$$('.word-row[data-cid]', root).forEach((r) => r.addEventListener('click', () => this.openCardModal(r.dataset.cid, false)));
    },

    onKeyDown(e) {
      if (!this.session || !this.studyUI || this.studyUI.done) return;
      if (U.$('#modal-root .modal-wrap')) return;
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      const ui = this.studyUI;

      if (e.altKey && (e.key === 'h' || e.key === 'H')) { e.preventDefault(); this.bumpSpellHint(); return; }
      if (typing) return;

      if (e.key === 'h' || e.key === 'H') { e.preventDefault(); this.bumpSpellHint(); return; }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        const sp = U.$('#view-study [data-act="speak"]');
        this.speak(ui.card.word, false, sp);
        return;
      }
      if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); this.doUndo(); return; }
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (ui.revealed && ui.pendingRating != null) this.commitAnswer(ui.pendingRating);
        return;
      }
      if (/^[1-4]$/.test(e.key)) {
        const n = parseInt(e.key, 10);
        if (!ui.revealed && (ui.qtype === 'intro' || ui.qtype === 'flip') && n <= 3) {
          e.preventDefault();
          this.judgeRecall(n);
        } else if (!ui.revealed && (ui.qtype === 'ec' || ui.qtype === 'ce' || ui.qtype === 'listen')) {
          e.preventDefault();
          this.handleChoice(n - 1);
        }
      }
    },

    /* ========================================================================
       视图 2（第二标签页）：已学总览 & 当天学过的单词列表（背后回忆模式）+ FSRS 曲线
       ======================================================================== */
    renderStats() {
      const root = U.$('#view-stats');
      const today = this.today();
      const all = Array.from(this.cards.values());
      const learned = all.filter((c) => c.state !== 'new');
      const mastered = all.filter((c) => c.state === 'review' && (c.S || 0) >= 21);
      const reviewing = all.filter((c) => c.state === 'review' && (c.S || 0) < 21);
      const learning = all.filter((c) => c.state === 'learning' || c.state === 'relearning');
      const tlog = this.daylog[today] || { newCount: 0, reviews: 0, answers: 0, correct: 0 };

      const studiedDays = this.getStudiedDays();
      if (this.recall.dayKey !== 'today' && this.recall.dayKey !== 'all' && !studiedDays.includes(Number(this.recall.dayKey))) {
        this.recall.dayKey = 'today';
      }

      const rawDayEntries = this.getDayWordEntries(this.recall.dayKey);
      const dayEntries = rawDayEntries.filter((e) => {
        if (this.recall.filter === 'new') return e.isNew;
        if (this.recall.filter === 'review') return e.isReview;
        if (this.recall.filter === 'wrong') return e.wrongCount > 0;
        return true;
      });

      const dayChipsHtml =
        studiedDays
          .slice(0, 6)
          .map((d) => {
            const key = d === today ? 'today' : String(d);
            const active = String(this.recall.dayKey) === key;
            const lbl = d === today ? '今天' : d === today - 1 ? '昨天' : U.dayLabel(d);
            const cnt = this.getDayWordEntries(key).length;
            return `<button type="button" class="chip ${active ? 'active' : ''}" data-rday="${key}">${lbl} <span class="chip-dot">${cnt}</span></button>`;
          })
          .join('') +
        `<button type="button" class="chip ${this.recall.dayKey === 'all' ? 'active' : ''}" data-rday="all">全部已学 <span class="chip-dot">${learned.length}</span></button>`;

      const barsSvg = `<span class="voice-bars" aria-hidden="true"><i></i><i></i><i></i></span>`;
      const recallRowsHtml = dayEntries.length
        ? `<div class="word-list" id="recall-word-list">
            ${dayEntries
              .map(({ card: c, isNew, isReview, wrongCount }) => {
                const isPeeked = !this.recall.blind || this.recall.peeked.has(c.id);
                return `
                  <div class="word-row ${this.recall.blind ? 'is-blind' : ''} ${isPeeked ? 'is-peeked' : ''}" data-rcid="${U.esc(c.id)}">
                    <div class="wr-main">
                      <div class="wr-top">
                        <span class="wr-word">${U.esc(c.word)}${c.star ? '<span style="color:var(--ink-3);font-weight:400;margin-left:2px">*</span>' : ''}</span>
                        ${c.phonetic ? `<span class="wr-phon">${U.esc(c.phonetic)}</span>` : ''}
                      </div>
                      <div class="blind-mask">轻点回忆释义</div>
                      <div class="wr-meaning-inner">
                        <div class="wr-meaning">${c.pos ? `<span class="pos-tag">${U.esc(c.pos)}</span>` : ''}${U.richMeaning(c.meaning)}</div>
                        ${c.enDef ? `<div class="card-sub" style="margin-top:3px;font-family:var(--font-en)">${U.esc(c.enDef)}</div>` : ''}
                      </div>
                      <div class="wr-tags">
                        ${c.unit ? `<span class="pill">${U.esc(c.unit)}</span>` : ''}
                        ${isNew ? `<span class="pill outline">新学</span>` : ''}
                        ${isReview ? `<span class="pill">二次学习</span>` : ''}
                        ${wrongCount > 0 ? `<span class="pill solid">错 ${wrongCount}</span>` : ''}
                      </div>
                    </div>
                    <div class="wr-right">
                      <button type="button" class="speak-btn" style="padding:4px 9px;font-size:11.5px" data-rsay="${U.esc(c.word)}" title="朗读">${barsSvg}</button>
                    </div>
                  </div>`;
              })
              .join('')}
          </div>`
        : `<div class="empty-state" style="padding:22px 0"><p class="card-sub">${this.recall.dayKey === 'today' ? '今天还没有学完的单词，先去「学习」背几个词吧。' : '该筛选条件下暂无已学单词。'}</p></div>`;

      // 未来 14 天复习负荷预测 & 14 天打卡
      const forecast = [];
      for (let i = 0; i < 14; i++) {
        const day = today + i;
        let cnt = 0;
        for (const c of all) {
          if (c.suspended || c.state === 'new') continue;
          if (i === 0 ? c.dueDay == null || c.dueDay <= today : c.dueDay === day) cnt++;
        }
        forecast.push({ day, label: i === 0 ? '今天' : U.dayLabel(day), count: cnt });
      }
      const history = [];
      for (let i = 13; i >= 0; i--) {
        const day = today - i;
        const l = this.daylog[day] || {};
        history.push({ day, label: i === 0 ? '今' : U.weekday(day), dateLabel: i === 0 ? '今天' : U.dayLabel(day), answers: l.answers || 0 });
      }

      const streak = this.getStreak();
      const totalN = all.length || 1;

      root.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-val">${learned.length} <span style="font-size:13px;font-weight:400;color:var(--ink-3)">/ ${all.length}</span></div><div class="kpi-lbl">累计已学单词</div></div>
          <div class="kpi-card"><div class="kpi-val">${tlog.newCount || 0} <span style="font-size:13px;font-weight:400;color:var(--ink-3)">/ ${this.settings.dailyNew || 40}</span></div><div class="kpi-lbl">今日新学（不含复习）</div></div>
          <div class="kpi-card"><div class="kpi-val">${tlog.reviews || 0}</div><div class="kpi-lbl">今日二次学习</div></div>
          <div class="kpi-card"><div class="kpi-val">${mastered.length}</div><div class="kpi-lbl">长期掌握 (S≥21天)</div></div>
        </div>

        <div class="card">
          <div class="card-title-row" style="flex-wrap:wrap">
            <div>
              <h2 class="card-title" style="font-size:16px">已学单词 · 背后回忆清单</h2>
              <div class="card-sub">开启「遮住释义」看英文自测，轻点任意词条核对释义</div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn ${this.recall.blind ? 'primary' : ''} sm" id="btn-toggle-blind">${this.recall.blind ? '遮住释义：开' : '显示全部'}</button>
              ${dayEntries.length ? `<button type="button" class="btn soft sm" id="btn-sec-this-list">二次学习这 ${dayEntries.length} 词</button>` : ''}
            </div>
          </div>

          <div class="chip-scroll" style="margin-bottom:8px" id="recall-day-chips">${dayChipsHtml}</div>
          <div class="chip-scroll" style="margin-bottom:12px" id="recall-filter-chips">
            <button type="button" class="chip ${this.recall.filter === 'all' ? 'active' : ''}" data-rf="all">全部 ${rawDayEntries.length}</button>
            <button type="button" class="chip ${this.recall.filter === 'new' ? 'active' : ''}" data-rf="new">新学 ${rawDayEntries.filter((e) => e.isNew).length}</button>
            <button type="button" class="chip ${this.recall.filter === 'review' ? 'active' : ''}" data-rf="review">复习 ${rawDayEntries.filter((e) => e.isReview).length}</button>
            <button type="button" class="chip ${this.recall.filter === 'wrong' ? 'active' : ''}" data-rf="wrong">错词 ${rawDayEntries.filter((e) => e.wrongCount > 0).length}</button>
          </div>

          ${recallRowsHtml}
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">近 14 天打卡与记忆分布</h3>
            <span class="pill outline">连续 ${streak} 天</span>
          </div>
          <div class="streak-dots" style="margin-bottom:14px">
            ${history.map((h) => {
              const lvl = h.answers >= 60 ? 'l3' : h.answers >= 20 ? 'l2' : h.answers > 0 ? 'l1' : '';
              return `<div class="sdot-col" title="${h.dateLabel}：作答 ${h.answers} 次"><div class="sdot ${lvl} ${h.day === today ? 'today' : ''}"></div><span class="sdot-lbl">${h.label}</span></div>`;
            }).join('')}
          </div>
          <div class="mastery-bar" style="height:7px">
            <div class="mb-mastered" style="width:${(mastered.length / totalN) * 100}%"></div>
            <div class="mb-review" style="width:${(reviewing.length / totalN) * 100}%"></div>
            <div class="mb-learn" style="width:${(learning.length / totalN) * 100}%"></div>
          </div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-dot" style="background:var(--chart-1)"></span>掌握 ${mastered.length}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--chart-2)"></span>复习 ${reviewing.length}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--chart-3)"></span>巩固 ${learning.length}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--bg-hover)"></span>未学 ${all.length - learned.length}</span>
          </div>
        </div>

        <div class="card">
          <div class="card-title-row"><h3 class="card-title">未来 14 天 FSRS 二次复习预测</h3><span class="card-sub">目标保持率 ${Math.round(this.settings.retention * 100)}%</span></div>
          <div class="chart-wrap">${this.svgBarChart(forecast, (d) => [{ v: d.count, color: d.day === today ? 'var(--chart-1)' : 'var(--chart-2)' }])}</div>
        </div>
      `;

      U.$('#btn-toggle-blind', root).addEventListener('click', () => {
        this.recall.blind = !this.recall.blind;
        this.recall.peeked.clear();
        this.renderStats();
      });

      const secListBtn = U.$('#btn-sec-this-list', root);
      if (secListBtn) {
        secListBtn.addEventListener('click', () => {
          const ids = dayEntries.map((e) => e.card.id);
          this.startSecondary([], ids, '回忆清单二次学习');
        });
      }

      U.$$('#recall-day-chips .chip', root).forEach((ch) => {
        ch.addEventListener('click', () => {
          this.recall.dayKey = ch.dataset.rday;
          this.recall.peeked.clear();
          this.renderStats();
        });
      });
      U.$$('#recall-filter-chips .chip', root).forEach((ch) => {
        ch.addEventListener('click', () => {
          this.recall.filter = ch.dataset.rf;
          this.renderStats();
        });
      });

      U.$$('[data-rsay]', root).forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this.speak(b.dataset.rsay, false, b);
        });
      });

      U.$$('.word-row[data-rcid]', root).forEach((row) => {
        row.addEventListener('click', () => {
          const cid = row.dataset.rcid;
          if (this.recall.blind) {
            if (this.recall.peeked.has(cid)) {
              this.recall.peeked.delete(cid);
              row.classList.remove('is-peeked');
            } else {
              this.recall.peeked.add(cid);
              row.classList.add('is-peeked');
            }
          } else {
            this.openCardModal(cid, false);
          }
        });
      });
    },

    svgBarChart(items, seriesFn) {
      const W = 560; const H = 148; const padL = 28; const padR = 10; const padT = 16; const padB = 24;
      const plotW = W - padL - padR; const plotH = H - padT - padB;
      const totals = items.map((d) => seriesFn(d).reduce((s, x) => s + x.v, 0));
      const maxV = Math.max(5, ...totals);
      const step = plotW / items.length;
      const bw = Math.max(10, step * 0.54);

      const gridLines = [0, 0.5, 1]
        .map((r) => {
          const y = padT + plotH * (1 - r);
          return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="${r === 0 ? '' : '3 3'}" />
                  <text x="${padL - 5}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--ink-3)">${Math.round(maxV * r)}</text>`;
        })
        .join('');

      const bars = items
        .map((d, i) => {
          const cx = padL + step * (i + 0.5);
          let yBottom = padT + plotH;
          let tot = 0;
          const rects = seriesFn(d)
            .map((sg) => {
              if (!sg.v) return '';
              tot += sg.v;
              const h = (sg.v / maxV) * plotH;
              yBottom -= h;
              return `<rect x="${cx - bw / 2}" y="${yBottom}" width="${bw}" height="${Math.max(2, h)}" rx="2.5" fill="${sg.color}" />`;
            })
            .join('');
          const lbl = i % 2 === 0 || i === items.length - 1 ? `<text x="${cx}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--ink-3)">${U.esc(d.label)}</text>` : '';
          const topVal = tot > 0 ? `<text x="${cx}" y="${Math.max(11, yBottom - 4)}" text-anchor="middle" font-size="9.5" fill="var(--ink-2)">${tot}</text>` : '';
          return rects + topVal + lbl;
        })
        .join('');

      return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img">${gridLines}${bars}</svg>`;
    },

    /* ========================================================================
       视图 3：词库
       ======================================================================== */
    getFilteredBrowseCards() {
      const today = this.today();
      const scopeCards = this.cardsInScope(this.browse.deckId, '');
      const q = this.browse.query.trim().toLowerCase();
      return scopeCards.filter((c) => {
        if (this.browse.unit && c.unit !== this.browse.unit) return false;
        if (this.browse.status === 'due' && (c.suspended || c.state === 'new' || (c.dueDay != null && c.dueDay > today))) return false;
        if (this.browse.status === 'new' && c.state !== 'new') return false;
        if (this.browse.status === 'learning' && c.state !== 'learning' && c.state !== 'relearning') return false;
        if (this.browse.status === 'review' && c.state !== 'review') return false;
        if (this.browse.status === 'mastered' && !(c.state === 'review' && (c.S || 0) >= 21)) return false;
        if (this.browse.status === 'leech' && !c.leech) return false;
        if (this.browse.status === 'suspended' && !c.suspended) return false;
        if (q) {
          const hay = (c.word + ' ' + U.plainMeaning(c.meaning) + ' ' + c.unit + ' ' + c.note).toLowerCase();
          if (hay.indexOf(q) < 0) return false;
        }
        return true;
      });
    },

    renderWordListOnly() {
      const root = U.$('#view-decks');
      const box = U.$('#deck-word-results', root);
      if (!box) return;
      const today = this.today();
      const filtered = this.getFilteredBrowseCards();
      const shown = filtered.slice(0, this.browse.limit);

      const cntEl = U.$('#deck-filtered-count', root);
      if (cntEl) cntEl.textContent = String(filtered.length);
      const cramBtn = U.$('#btn-cram-filtered', root);
      if (cramBtn) {
        cramBtn.hidden = !filtered.length;
        cramBtn.textContent = `突击 ${Math.min(filtered.length, 40)} 词`;
      }

      if (!shown.length) {
        box.innerHTML = `<div class="empty-state" style="padding:24px 0"><p class="card-sub">无匹配词条</p></div>`;
        return;
      }

      const barsSvg = `<span class="voice-bars" aria-hidden="true"><i></i><i></i><i></i></span>`;
      box.innerHTML =
        `<div class="word-list">` +
        shown
          .map((c) => {
            const pillCls = c.leech ? 'solid' : c.state === 'review' ? 'outline' : '';
            const pillTxt =
              c.suspended
                ? '已斩'
                : c.state === 'new'
                ? '未学'
                : c.state === 'review'
                ? (c.S >= 21 ? '掌握 · ' : '') + U.fmtDue(c.dueDay, today)
                : '巩固';
            return `
              <div class="word-row ${c.suspended ? 'is-suspended' : ''}" data-cid="${U.esc(c.id)}">
                <div class="wr-main">
                  <div class="wr-top">
                    <span class="wr-word">${U.esc(c.word)}${c.star ? '<span style="color:var(--ink-3);font-weight:400;margin-left:2px">*</span>' : ''}</span>
                    ${c.phonetic ? `<span class="wr-phon">${U.esc(c.phonetic)}</span>` : ''}
                  </div>
                  <div class="wr-meaning">${c.pos ? `<span class="pos-tag">${U.esc(c.pos)}</span>` : ''}${U.richMeaning(c.meaning) || '（无释义）'}</div>
                  <div class="wr-tags">
                    ${c.unit ? `<span class="pill">${U.esc(c.unit)}</span>` : ''}
                    ${c.leech ? `<span class="pill solid">顽固词</span>` : ''}
                    ${c.note ? `<span class="pill">助记</span>` : ''}
                  </div>
                </div>
                <div class="wr-right">
                  <span class="pill ${pillCls}">${U.esc(pillTxt)}</span>
                  <button type="button" class="speak-btn" style="padding:4px 9px;font-size:11.5px" data-say="${U.esc(c.word)}" title="朗读发音">${barsSvg}</button>
                </div>
              </div>`;
          })
          .join('') +
        `</div>` +
        (filtered.length > shown.length
          ? `<button type="button" class="btn soft block" style="margin-top:12px" id="btn-more-words">加载更多（剩余 ${filtered.length - shown.length} 词）</button>`
          : '');

      const moreBtn = U.$('#btn-more-words', box);
      if (moreBtn) moreBtn.addEventListener('click', () => { this.browse.limit += 80; this.renderWordListOnly(); });
      U.$$('[data-say]', box).forEach((b) => {
        b.addEventListener('click', (e) => { e.stopPropagation(); this.speak(b.dataset.say, false, b); });
      });
      U.$$('.word-row[data-cid]', box).forEach((row) => row.addEventListener('click', () => this.openCardModal(row.dataset.cid, false)));
    },

    renderDecks() {
      const root = U.$('#view-decks');
      const decks = Array.from(this.decks.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const today = this.today();

      if (!decks.length) {
        root.innerHTML = `
          <div class="card empty-state">
            <div class="empty-icon">书</div>
            <h2 class="empty-title">暂无词书</h2>
            <div class="empty-actions">
              <button type="button" class="btn primary" id="d-load-tb">载入内置教材词表</button>
              <button type="button" class="btn" id="d-go-import">上传新词表</button>
            </div>
          </div>`;
        U.$('#d-load-tb', root).addEventListener('click', () => this.seedTextbookDeck(true).then(() => this.render()));
        U.$('#d-go-import', root).addEventListener('click', () => this.setTab('import'));
        return;
      }

      if (this.browse.deckId !== 'all' && !this.decks.has(this.browse.deckId)) this.browse.deckId = 'all';

      const deckCardsHtml = decks
        .map((d) => {
          const list = this.cardsInScope(d.id, '');
          const n = list.length || 1;
          const mastered = list.filter((c) => c.state === 'review' && (c.S || 0) >= 21).length;
          const reviewing = list.filter((c) => c.state === 'review' && (c.S || 0) < 21).length;
          const learning = list.filter((c) => c.state === 'learning' || c.state === 'relearning').length;
          const due = list.filter((c) => !c.suspended && c.state !== 'new' && (c.dueDay == null || c.dueDay <= today)).length;
          return `
            <div class="deck-card ${this.browse.deckId === d.id ? 'active' : ''}" data-deck="${U.esc(d.id)}">
              <div class="deck-head">
                <div>
                  <div class="deck-name">${U.esc(d.name)}</div>
                  <div class="deck-meta">${list.length} 词 · ${due ? due + ' 待复习' : '无到期'}</div>
                </div>
                <div class="deck-actions">
                  <button type="button" class="icon-btn" data-dact="rename" data-id="${U.esc(d.id)}" title="重命名">✎</button>
                  <button type="button" class="icon-btn" data-dact="export" data-id="${U.esc(d.id)}" title="导出 CSV">↓</button>
                  <button type="button" class="icon-btn" data-dact="del" data-id="${U.esc(d.id)}" title="删除">✕</button>
                </div>
              </div>
              <div class="mastery-bar">
                <div class="mb-mastered" style="width:${(mastered / n) * 100}%"></div>
                <div class="mb-review" style="width:${(reviewing / n) * 100}%"></div>
                <div class="mb-learn" style="width:${(learning / n) * 100}%"></div>
              </div>
              <div class="deck-study-row">
                <div class="deck-legend">
                  <span>掌握 ${mastered}</span>
                  <span>巩固 ${reviewing + learning}</span>
                  <span>未学 ${list.length - mastered - reviewing - learning}</span>
                </div>
                <button type="button" class="btn primary sm" style="min-height:28px" data-dact="study" data-id="${U.esc(d.id)}">背诵</button>
              </div>
            </div>`;
        })
        .join('');

      const scopeCards = this.cardsInScope(this.browse.deckId, '');
      const units = this.sortUnits(Array.from(new Set(scopeCards.map((c) => c.unit).filter(Boolean))));
      if (this.browse.unit && !units.includes(this.browse.unit)) this.browse.unit = '';

      root.innerHTML = `
        <div class="card-title-row">
          <h2 class="card-title" style="font-size:16px">词书（${decks.length}）</h2>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn sm" id="btn-new-deck">+ 新建</button>
            <button type="button" class="btn primary sm" id="btn-to-import">上传词表</button>
          </div>
        </div>

        <div class="deck-grid">${deckCardsHtml}</div>

        <div class="card">
          <div class="card-title-row" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">${this.browse.deckId === 'all' ? '全部词条' : U.esc(this.decks.get(this.browse.deckId).name)}（<span id="deck-filtered-count">0</span>）</h3>
              ${this.browse.deckId !== 'all' ? `<button type="button" class="btn ghost sm" id="btn-show-all-decks" style="padding:0;min-height:22px;font-size:12px">查看全部词书</button>` : ''}
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn soft sm" id="btn-add-word">+ 录词</button>
              <button type="button" class="btn sm" id="btn-cram-filtered">突击</button>
            </div>
          </div>

          <div class="filter-bar">
            <input type="search" class="input sm" id="word-search" placeholder="搜索单词、释义或单元…" value="${U.esc(this.browse.query)}" />
            <select class="select sm" id="word-status" style="width:auto;min-width:110px">
              <option value="all" ${this.browse.status === 'all' ? 'selected' : ''}>全部状态</option>
              <option value="due" ${this.browse.status === 'due' ? 'selected' : ''}>今日到期</option>
              <option value="new" ${this.browse.status === 'new' ? 'selected' : ''}>未学</option>
              <option value="learning" ${this.browse.status === 'learning' ? 'selected' : ''}>巩固中</option>
              <option value="review" ${this.browse.status === 'review' ? 'selected' : ''}>复习中</option>
              <option value="mastered" ${this.browse.status === 'mastered' ? 'selected' : ''}>已掌握</option>
              <option value="leech" ${this.browse.status === 'leech' ? 'selected' : ''}>顽固词</option>
              <option value="suspended" ${this.browse.status === 'suspended' ? 'selected' : ''}>已斩词</option>
            </select>
          </div>

          ${
            units.length
              ? `<div class="chip-scroll" style="margin-bottom:12px" id="unit-chips">
                   <button type="button" class="chip ${!this.browse.unit ? 'active' : ''}" data-u="">全部单元</button>
                   ${units.map((u) => `<button type="button" class="chip ${this.browse.unit === u ? 'active' : ''}" data-u="${U.esc(u)}">${U.esc(u)}</button>`).join('')}
                 </div>`
              : ''
          }

          <div id="deck-word-results"></div>
        </div>`;

      this.renderWordListOnly();

      U.$('#btn-new-deck', root).addEventListener('click', () => this.createEmptyDeck());
      U.$('#btn-to-import', root).addEventListener('click', () => this.setTab('import'));
      const showAll = U.$('#btn-show-all-decks', root);
      if (showAll) showAll.addEventListener('click', () => { this.browse.deckId = 'all'; this.browse.unit = ''; this.browse.limit = 60; this.renderDecks(); });

      U.$$('.deck-card', root).forEach((dc) => {
        dc.addEventListener('click', (e) => {
          if (e.target.closest('[data-dact]')) return;
          this.browse.deckId = dc.dataset.deck;
          this.browse.unit = '';
          this.browse.limit = 60;
          this.settings.activeDeckId = dc.dataset.deck;
          this.settings.activeUnit = '';
          this.saveSettings();
          this.renderDecks();
        });
      });

      U.$$('[data-dact]', root).forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const act = btn.dataset.dact;
          const id = btn.dataset.id;
          if (act === 'study') this.startStudy(0, id);
          else if (act === 'rename') this.renameDeck(id);
          else if (act === 'export') this.exportDeckCSV(id);
          else if (act === 'del') this.deleteDeck(id);
        });
      });

      const searchInp = U.$('#word-search', root);
      let composing = false;
      const runFilter = U.debounce(() => { this.browse.query = searchInp.value; this.browse.limit = 60; this.renderWordListOnly(); }, 130);
      searchInp.addEventListener('compositionstart', () => { composing = true; });
      searchInp.addEventListener('compositionend', () => { composing = false; runFilter(); });
      searchInp.addEventListener('input', () => { if (!composing) runFilter(); });

      U.$('#word-status', root).addEventListener('change', (e) => { this.browse.status = e.target.value; this.browse.limit = 60; this.renderWordListOnly(); });
      U.$$('#unit-chips .chip', root).forEach((ch) => {
        ch.addEventListener('click', () => {
          this.browse.unit = ch.dataset.u;
          this.browse.limit = 60;
          U.$$('#unit-chips .chip', root).forEach((x) => x.classList.toggle('active', x.dataset.u === this.browse.unit));
          this.renderWordListOnly();
        });
      });
      U.$('#btn-add-word', root).addEventListener('click', () => this.openAddWordModal(this.browse.deckId !== 'all' ? this.browse.deckId : decks[0].id));
      U.$('#btn-cram-filtered', root).addEventListener('click', () => {
        const filtered = this.getFilteredBrowseCards();
        if (!filtered.length) return;
        this.startCram(U.shuffle(filtered).slice(0, 40).map((c) => c.id), 'mix', '筛选突击');
      });
    },

    createEmptyDeck() {
      U.modal({
        title: '新建词书',
        body: `<div class="field"><label>名称</label><input type="text" class="input sm" id="new-deck-name" placeholder="例如：大学英语四级核心词" /></div>`,
        onOpen: (m) => setTimeout(() => U.$('#new-deck-name', m).focus(), 40),
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '创建',
            cls: 'primary',
            onClick: (m) => {
              const v = U.$('#new-deck-name', m).value.trim();
              if (!v) return false;
              const deck = { id: U.uid(), name: v, createdAt: Date.now() };
              this.decks.set(deck.id, deck);
              this.browse.deckId = deck.id;
              this.settings.activeDeckId = deck.id;
              this.settings.activeUnit = '';
              Promise.all([VT.db.put('decks', deck), this.saveSettings()]).then(() => this.render());
              return true;
            },
          },
        ],
      });
    },

    renameDeck(id) {
      const deck = this.decks.get(id);
      if (!deck) return;
      U.modal({
        title: '重命名',
        body: `<div class="field"><input type="text" class="input sm" id="rn-name" value="${U.esc(deck.name)}" /></div>`,
        onOpen: (m) => setTimeout(() => U.$('#rn-name', m).select(), 40),
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '保存',
            cls: 'primary',
            onClick: (m) => {
              const v = U.$('#rn-name', m).value.trim();
              if (!v) return false;
              deck.name = v;
              VT.db.put('decks', deck).then(() => {
                if (VT.sync) VT.sync.scheduleAutoPush(1500);
                this.render();
              });
              return true;
            },
          },
        ],
      });
    },

    async deleteDeck(id) {
      const deck = this.decks.get(id);
      if (!deck) return;
      const cards = this.cardsInScope(id, '');
      const ok = await U.confirm(`删除「${deck.name}」及全部 ${cards.length} 词？`, { title: '删除词书', okText: '删除', danger: true });
      if (!ok) return;
      const ids = cards.map((c) => c.id);
      const idSet = new Set(ids);
      ids.forEach((cid) => this.cards.delete(cid));
      this.decks.delete(id);
      this.logs = this.logs.filter((l) => !idSet.has(l.cardId));
      if (this.settings.activeDeckId === id) { this.settings.activeDeckId = 'all'; this.settings.activeUnit = ''; }
      if (this.browse.deckId === id) this.browse.deckId = 'all';
      await Promise.all([VT.db.del('decks', id), VT.db.delMany('cards', ids), VT.db.delLogsForCards(idSet), this.saveSettings()]);
      if (VT.sync) VT.sync.scheduleAutoPush(1500);
      this.render();
    },

    exportDeckCSV(id) {
      const deck = this.decks.get(id);
      if (!deck) return;
      const cards = this.cardsInScope(id, '');
      const cell = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
      const header = ['word', 'phonetic', 'pos', 'meaning', 'example', 'exampleCn', 'unit', 'note'].join(',');
      const rows = cards.map((c) => [c.word, c.phonetic, c.pos, U.plainMeaning(c.meaning), c.example, c.exampleCn, c.unit, c.note].map(cell).join(','));
      U.download(deck.name + '.csv', '\uFEFF' + [header].concat(rows).join('\r\n'), 'text/csv;charset=utf-8');
      U.toast('已导出 CSV', 'ok');
    },

    openAddWordModal(deckId) {
      const decks = Array.from(this.decks.values());
      U.modal({
        title: '添加单词',
        body: `
          <div class="field"><label>词书</label><select class="select sm" id="aw-deck">${decks.map((d) => `<option value="${U.esc(d.id)}" ${d.id === deckId ? 'selected' : ''}>${U.esc(d.name)}</option>`).join('')}</select></div>
          <div class="field-row">
            <div class="field"><label>单词 *</label><input type="text" class="input sm" id="aw-word" /></div>
            <div class="field"><label>音标</label><input type="text" class="input sm" id="aw-phon" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label>词性</label><input type="text" class="input sm" id="aw-pos" /></div>
            <div class="field"><label>单元</label><input type="text" class="input sm" id="aw-unit" /></div>
          </div>
          <div class="field"><label>中文释义（用 **词义** 标记高频加粗）</label><input type="text" class="input sm" id="aw-mean" /></div>
          <div class="field"><label>英文释义（可选）</label><input type="text" class="input sm" id="aw-endef" /></div>
          <div class="field"><label>例句（可选）</label><input type="text" class="input sm" id="aw-ex" /></div>
          <div class="field"><label>助记（可选）</label><textarea class="textarea" rows="2" id="aw-note"></textarea></div>
        `,
        onOpen: (m) => setTimeout(() => U.$('#aw-word', m).focus(), 40),
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '添加',
            cls: 'primary',
            onClick: (m) => {
              const word = U.$('#aw-word', m).value.trim();
              if (!word) return false;
              const entry = {
                word,
                phonetic: U.$('#aw-phon', m).value.trim(),
                pos: U.$('#aw-pos', m).value.trim(),
                meaning: U.$('#aw-mean', m).value.trim(),
                enDef: U.$('#aw-endef', m).value.trim(),
                example: U.$('#aw-ex', m).value.trim(),
                unit: U.$('#aw-unit', m).value.trim(),
                note: U.$('#aw-note', m).value.trim(),
              };
              const targetId = U.$('#aw-deck', m).value;
              VT.parser.autofill([entry]).then(() => {
                const c = this.createCardObj(targetId, entry, 0);
                this.cards.set(c.id, c);
                return this.saveCard(c);
              }).then(() => this.render());
              return true;
            },
          },
        ],
      });
    },

    openCardModal(cardId, fromStudy) {
      const card = this.cards.get(cardId);
      if (!card) return;
      const today = this.today();
      const ret = this.cardRetrievability(card, today);
      const stateMap = { new: '未学', learning: '巩固中', review: '复习中', relearning: '重学中' };

      U.modal({
        title: card.word,
        wide: true,
        body: `
          <div class="card" style="background:var(--bg-subtle);padding:11px;margin-bottom:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12.5px">
              <span>${stateMap[card.state] || card.state}${card.suspended ? '（已斩）' : ''} · 复习 ${card.reps || 0} 次 · 遗忘 ${card.lapses || 0} 次</span>
              <button type="button" class="speak-btn" style="padding:3px 9px" id="ec-speak">朗读</button>
            </div>
            ${card.S > 0 ? `<div style="font-size:12px;color:var(--ink-3);margin-top:4px">稳定度 ${U.fmtIvl(card.S)} · 难度 ${(card.D || 5).toFixed(1)} · 提取率 ${Math.round((ret || 0) * 100)}% · ${card.dueDay != null ? U.fmtDue(card.dueDay, today) : '今天'}</div>` : ''}
          </div>
          <div class="field-row">
            <div class="field"><label>单词</label><input type="text" class="input sm" id="ec-word" value="${U.esc(card.word)}" /></div>
            <div class="field"><label>音标</label><input type="text" class="input sm" id="ec-phon" value="${U.esc(card.phonetic)}" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label>词性</label><input type="text" class="input sm" id="ec-pos" value="${U.esc(card.pos)}" /></div>
            <div class="field"><label>单元</label><input type="text" class="input sm" id="ec-unit" value="${U.esc(card.unit)}" /></div>
          </div>
          <div class="field"><label>中文释义（用 **词义** 标记高频加粗）</label><input type="text" class="input sm" id="ec-mean" value="${U.esc(card.meaning)}" /></div>
          <div class="field"><label>英文释义</label><input type="text" class="input sm" id="ec-endef" value="${U.esc(card.enDef || '')}" /></div>
          <div class="field"><label>例句</label><input type="text" class="input sm" id="ec-ex" value="${U.esc(card.example)}" /></div>
          <div class="field"><label>助记笔记</label><textarea class="textarea" rows="2" id="ec-note">${U.esc(card.note)}</textarea></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
            <button type="button" class="btn sm" id="ec-toggle-sus">${card.suspended ? '恢复学习' : '斩词跳过'}</button>
            <button type="button" class="btn sm" id="ec-reset-mem">重置进度</button>
            ${!fromStudy ? `<button type="button" class="btn danger sm" id="ec-del">删除</button>` : ''}
          </div>
        `,
        onOpen: (m, close) => {
          U.$('#ec-speak', m).addEventListener('click', (e) => this.speak(card.word, false, e.currentTarget));
          U.$('#ec-toggle-sus', m).addEventListener('click', () => {
            card.suspended = !card.suspended;
            card.updatedAt = Date.now();
            this.saveCard(card).then(() => { close(); this.render(); });
          });
          U.$('#ec-reset-mem', m).addEventListener('click', () => {
            Object.assign(card, { state: 'new', S: 0, D: 0, ivl: 0, dueDay: null, last: null, reps: 0, lapses: 0, leech: false, pendingSteps: null, updatedAt: Date.now() });
            this.saveCard(card).then(() => { close(); this.render(); });
          });
          const delBtn = U.$('#ec-del', m);
          if (delBtn) {
            delBtn.addEventListener('click', async () => {
              if (!(await U.confirm('删除「' + card.word + '」？', { danger: true, okText: '删除' }))) return;
              this.cards.delete(card.id);
              await Promise.all([VT.db.del('cards', card.id), VT.db.delLogsForCards(new Set([card.id]))]);
              this.logs = this.logs.filter((l) => l.cardId !== card.id);
              close();
              this.render();
            });
          }
        },
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '保存',
            cls: 'primary',
            onClick: (m) => {
              const w = U.$('#ec-word', m).value.trim();
              if (!w) return false;
              card.word = w;
              card.phonetic = U.$('#ec-phon', m).value.trim();
              card.pos = U.$('#ec-pos', m).value.trim();
              card.unit = U.$('#ec-unit', m).value.trim();
              card.meaning = U.$('#ec-mean', m).value.trim();
              card.enDef = U.$('#ec-endef', m).value.trim();
              card.example = U.$('#ec-ex', m).value.trim();
              card.note = U.$('#ec-note', m).value.trim();
              card.updatedAt = Date.now();
              this.saveCard(card).then(() => this.render());
              return true;
            },
          },
        ],
      });
    },

    /* ========================================================================
       视图 4：上传词表
       ======================================================================== */
    renderImport() {
      const root = U.$('#view-import');
      const imp = this.imp;
      const decks = Array.from(this.decks.values());
      const unitsFound = Array.from(new Set(imp.entries.map((e) => e.unit).filter(Boolean)));
      const missingCount = imp.entries.filter((e) => !e.meaning).length;
      const autoCount = imp.entries.filter((e) => e.autofilled).length;
      const indexedEntries = imp.entries
        .map((e, idx) => ({ e, idx }))
        .filter(({ e }) => (imp.filter === 'missing' ? !e.meaning : imp.filter === 'autofilled' ? !!e.autofilled : true));

      root.innerHTML = `
        <div class="card">
          <div class="card-title-row">
            <div>
              <h2 class="card-title" style="font-size:16px">上传词表</h2>
              <div class="card-sub">本地解析，支持多文件批量上传，缺义自动补全四六级词库</div>
            </div>
          </div>

          <div class="seg-tabs">
            <button type="button" class="seg-btn ${imp.mode === 'file' ? 'active' : ''}" data-imode="file">上传文件</button>
            <button type="button" class="seg-btn ${imp.mode === 'paste' ? 'active' : ''}" data-imode="paste">粘贴文本</button>
          </div>

          ${
            imp.mode === 'file'
              ? `<div class="dropzone" id="imp-dropzone" tabindex="0" role="button">
                   <input type="file" id="imp-file" accept=".txt,.csv,.tsv,.md,.xlsx,.docx,.pdf" multiple hidden />
                   <div class="dropzone-title">${imp.busy ? U.esc(imp.busyText || '解析中…') : '点击选择文件或拖放到此处'}</div>
                   <div class="dropzone-sub">可同时多选文件自动分单元；按 Ctrl+V 可直接粘贴文本</div>
                   <button type="button" class="btn primary" id="imp-pick-btn" ${imp.busy ? 'disabled' : ''}>选择文件</button>
                   <div class="format-badges">
                     <span class="format-badge">.xlsx</span>
                     <span class="format-badge">.docx</span>
                     <span class="format-badge">.pdf</span>
                     <span class="format-badge">.csv</span>
                     <span class="format-badge">.txt</span>
                   </div>
                 </div>`
              : `<div>
                   <textarea class="textarea" rows="7" id="imp-paste" placeholder="粘贴单词表，每行一个单词…">${U.esc(imp.pasteText)}</textarea>
                   <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px">
                     <button type="button" class="btn primary" id="imp-parse-paste" ${imp.busy ? 'disabled' : ''}>解析</button>
                   </div>
                 </div>`
          }

          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
            <button type="button" class="btn ghost sm" id="imp-dl-csv">CSV 模板</button>
            <button type="button" class="btn ghost sm" id="imp-dl-txt">TXT 模板</button>
          </div>
        </div>

        ${
          imp.entries.length
            ? `<div class="card" id="imp-preview-card">
                 <div class="card-title-row" style="flex-wrap:wrap">
                   <div>
                     <h3 class="card-title">预览（${imp.entries.length} 词）</h3>
                     <div class="wr-tags" style="margin-top:4px">
                       ${imp.dup ? `<span class="pill">去重 ${imp.dup}</span>` : ''}
                       ${imp.autofilled ? `<span class="pill">补全 ${imp.autofilled}</span>` : ''}
                       ${unitsFound.length ? `<span class="pill">${unitsFound.length} 单元</span>` : ''}
                       ${imp.skipped.length ? `<button type="button" class="pill outline" id="imp-show-skipped" style="cursor:pointer">跳过 ${imp.skipped.length} 行</button>` : ''}
                     </div>
                   </div>
                   <div style="display:flex;gap:6px">
                     ${imp.entries.length >= 20 ? `<button type="button" class="btn soft sm" id="imp-auto-chunk">每25词分组</button>` : ''}
                     <button type="button" class="btn ghost sm" id="imp-clear-preview">清空</button>
                   </div>
                 </div>

                 <div class="import-opts-grid">
                   <div class="field" style="margin:0">
                     <label>目标词书</label>
                     <div style="display:flex;gap:8px">
                       <select class="select sm" id="imp-deck-mode" style="width:110px;flex-shrink:0">
                         <option value="new" ${imp.deckMode === 'new' ? 'selected' : ''}>新建词书</option>
                         ${decks.length ? `<option value="append" ${imp.deckMode === 'append' ? 'selected' : ''}>并入已有</option>` : ''}
                       </select>
                       ${
                         imp.deckMode === 'new' || !decks.length
                           ? `<input type="text" class="input sm" id="imp-deck-name" value="${U.esc(imp.deckName)}" placeholder="词书名称" />`
                           : `<select class="select sm" id="imp-target-deck">${decks.map((d) => `<option value="${U.esc(d.id)}" ${d.id === imp.targetDeckId ? 'selected' : ''}>${U.esc(d.name)}</option>`).join('')}</select>`
                       }
                     </div>
                   </div>
                   <div style="display:flex;flex-direction:column;justify-content:center;gap:6px">
                     <label class="check-row"><input type="checkbox" id="imp-opt-autofill" ${imp.autoFill ? 'checked' : ''} /> 自动补全缺失音标与释义</label>
                     <label class="check-row"><input type="checkbox" id="imp-opt-skipdup" ${imp.skipExisting ? 'checked' : ''} /> 跳过目标词书重复词</label>
                   </div>
                 </div>

                 <div class="chip-scroll" style="margin-bottom:10px" id="imp-filter-chips">
                   <button type="button" class="chip ${imp.filter === 'all' ? 'active' : ''}" data-if="all">全部 (${imp.entries.length})</button>
                   ${missingCount ? `<button type="button" class="chip ${imp.filter === 'missing' ? 'active' : ''}" data-if="missing">缺少释义 (${missingCount})</button>` : ''}
                   ${autoCount ? `<button type="button" class="chip ${imp.filter === 'autofilled' ? 'active' : ''}" data-if="autofilled">已补全 (${autoCount})</button>` : ''}
                 </div>

                 <div class="preview-table-wrap">
                   <table class="preview-table">
                     <thead><tr><th style="width:34px">#</th><th>单词</th><th>音标</th><th>词性</th><th>释义</th><th>单元</th><th style="width:34px"></th></tr></thead>
                     <tbody>
                       ${indexedEntries
                         .slice(0, imp.previewLimit)
                         .map(
                           ({ e, idx }) => `<tr data-row="${idx}" class="${!e.meaning ? 'row-warn' : ''}">
                             <td style="color:var(--ink-3)">${idx + 1}</td>
                             <td><input data-f="word" value="${U.esc(e.word)}" /></td>
                             <td><input data-f="phonetic" value="${U.esc(e.phonetic)}" style="font-family:var(--font-mono)" /></td>
                             <td><input data-f="pos" value="${U.esc(e.pos)}" style="min-width:46px" /></td>
                             <td><input data-f="meaning" value="${U.esc(e.meaning)}" placeholder="请补释义" style="min-width:130px" /></td>
                             <td><input data-f="unit" value="${U.esc(e.unit)}" style="min-width:64px" /></td>
                             <td><button type="button" class="icon-btn" style="min-width:26px;height:26px" data-del-row="${idx}">✕</button></td>
                           </tr>`
                         )
                         .join('')}
                     </tbody>
                   </table>
                 </div>
                 ${indexedEntries.length > imp.previewLimit ? `<button type="button" class="btn ghost sm block" style="margin-top:8px" id="imp-more-rows">展开更多</button>` : ''}
                 <div style="margin-top:14px"><button type="button" class="btn primary lg block" id="imp-confirm-btn">确认导入 ${imp.entries.length} 词</button></div>
               </div>`
            : ''
        }`;

      U.$$('[data-imode]', root).forEach((b) => b.addEventListener('click', () => { imp.mode = b.dataset.imode; this.renderImport(); }));

      if (imp.mode === 'file') {
        const dz = U.$('#imp-dropzone', root);
        const fi = U.$('#imp-file', root);
        const pick = U.$('#imp-pick-btn', root);
        dz.addEventListener('click', () => fi.click());
        pick.addEventListener('click', (e) => { e.stopPropagation(); fi.click(); });
        dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
        dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
        dz.addEventListener('drop', (e) => {
          e.preventDefault();
          dz.classList.remove('dragover');
          if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) this.handleImportFiles(Array.from(e.dataTransfer.files));
        });
        fi.addEventListener('change', () => { if (fi.files && fi.files.length) this.handleImportFiles(Array.from(fi.files)); });
      } else {
        const ta = U.$('#imp-paste', root);
        ta.addEventListener('input', () => { imp.pasteText = ta.value; });
        U.$('#imp-parse-paste', root).addEventListener('click', () => this.handleImportPaste());
      }

      U.$('#imp-dl-csv', root).addEventListener('click', () => U.download('词表模板.csv', '\uFEFFword,phonetic,pos,meaning,unit\r\nabandon,/əˈbændən/,v.,放弃；抛弃,Unit 1\r\n', 'text/csv;charset=utf-8'));
      U.$('#imp-dl-txt', root).addEventListener('click', () => U.download('词表模板.txt', 'Unit 1\n1. abandon /əˈbændən/ v. 放弃；抛弃\n', 'text/plain;charset=utf-8'));

      if (imp.entries.length) {
        U.$('#imp-clear-preview', root).addEventListener('click', () => { imp.entries = []; imp.skipped = []; imp.dup = 0; imp.autofilled = 0; imp.filter = 'all'; this.renderImport(); });
        const chunkBtn = U.$('#imp-auto-chunk', root);
        if (chunkBtn) chunkBtn.addEventListener('click', () => { imp.entries.forEach((e, i) => { e.unit = 'List ' + (Math.floor(i / 25) + 1); }); this.renderImport(); });
        const sk = U.$('#imp-show-skipped', root);
        if (sk) sk.addEventListener('click', () => U.modal({ title: '跳过行', body: `<pre style="white-space:pre-wrap;font-size:12px;max-height:50vh;overflow:auto">${U.esc(imp.skipped.join('\n'))}</pre>`, actions: [{ label: '关闭', cls: 'primary' }] }));
        U.$$('#imp-filter-chips .chip', root).forEach((ch) => ch.addEventListener('click', () => { imp.filter = ch.dataset.if; imp.previewLimit = 80; this.renderImport(); }));
        U.$('#imp-deck-mode', root).addEventListener('change', (e) => { imp.deckMode = e.target.value; if (imp.deckMode === 'append' && !imp.targetDeckId && decks[0]) imp.targetDeckId = decks[0].id; this.renderImport(); });
        const dn = U.$('#imp-deck-name', root);
        if (dn) dn.addEventListener('input', () => { imp.deckName = dn.value; });
        const td = U.$('#imp-target-deck', root);
        if (td) td.addEventListener('change', () => { imp.targetDeckId = td.value; });
        U.$('#imp-opt-autofill', root).addEventListener('change', async (e) => {
          imp.autoFill = e.target.checked;
          if (imp.autoFill) { imp.autofilled += await VT.parser.autofill(imp.entries); this.renderImport(); }
        });
        U.$('#imp-opt-skipdup', root).addEventListener('change', (e) => { imp.skipExisting = e.target.checked; });
        U.$$('.preview-table tr[data-row]', root).forEach((tr) => {
          const i = parseInt(tr.dataset.row, 10);
          U.$$('input[data-f]', tr).forEach((inp) => inp.addEventListener('input', () => { imp.entries[i][inp.dataset.f] = inp.value.trim(); }));
        });
        U.$$('[data-del-row]', root).forEach((btn) => btn.addEventListener('click', () => { imp.entries.splice(parseInt(btn.dataset.delRow, 10), 1); this.renderImport(); }));
        const more = U.$('#imp-more-rows', root);
        if (more) more.addEventListener('click', () => { imp.previewLimit += 120; this.renderImport(); });
        U.$('#imp-confirm-btn', root).addEventListener('click', () => this.commitImport());
      }
    },

    async handleImportFiles(files) {
      const imp = this.imp;
      imp.busy = true;
      const merged = { entries: [], skipped: [] };
      const multi = files.length > 1;
      try {
        for (let fi = 0; fi < files.length; fi++) {
          const file = files[fi];
          const base = file.name.replace(/\.[^.]+$/, '');
          imp.busyText = multi ? `读取 (${fi + 1}/${files.length}) ${file.name}…` : `读取 ${file.name}…`;
          this.renderImport();
          const res = await VT.parser.parseFile(file, {
            detectUnits: imp.detectUnits,
            unit: multi ? base : '',
            onProgress: (p, total) => {
              const t = U.$('.dropzone-title');
              if (t) t.textContent = `解析 PDF ${p}/${total}…`;
            },
          });
          merged.entries.push(...(res.entries || []));
          merged.skipped.push(...(res.skipped || []));
        }
        await this.finishParsePreview(merged, multi ? `自定义词表（${files.length}文件）` : files[0].name.replace(/\.[^.]+$/, ''));
      } catch (err) {
        U.toast(err && err.message ? err.message : '解析失败', 'err', 4000);
      } finally {
        imp.busy = false;
        imp.busyText = '';
        this.renderImport();
      }
    },

    async handleImportPaste() {
      const imp = this.imp;
      if (!imp.pasteText.trim()) return U.toast('请先粘贴内容', 'warn');
      imp.busy = true;
      this.renderImport();
      try {
        const res = VT.parser.parseText(imp.pasteText, { detectUnits: imp.detectUnits });
        await this.finishParsePreview(res, '自定义词表 ' + U.dayLabel(this.today()));
      } catch (err) {
        U.toast('解析失败', 'err');
      } finally {
        imp.busy = false;
        this.renderImport();
      }
    },

    async finishParsePreview(res, defaultName) {
      const imp = this.imp;
      const d = VT.parser.dedupe(res.entries || []);
      if (!d.entries.length) return U.toast('未识别到有效单词', 'warn');
      const autofilled = imp.autoFill ? await VT.parser.autofill(d.entries) : 0;
      imp.entries = d.entries;
      imp.skipped = res.skipped || [];
      imp.dup = d.dup;
      imp.autofilled = autofilled;
      imp.filter = 'all';
      imp.previewLimit = 80;
      if (!imp.deckName || imp.deckMode === 'new') imp.deckName = defaultName;
      U.toast(`识别 ${d.entries.length} 词`, 'ok');
    },

    async commitImport() {
      const imp = this.imp;
      const valid = imp.entries.filter((e) => e.word && e.word.trim());
      if (!valid.length) return;
      let deck;
      if (imp.deckMode === 'append' && imp.targetDeckId && this.decks.has(imp.targetDeckId)) {
        deck = this.decks.get(imp.targetDeckId);
      } else {
        deck = { id: U.uid(), name: (imp.deckName || '').trim() || '自定义词表', createdAt: Date.now() };
        this.decks.set(deck.id, deck);
        await VT.db.put('decks', deck);
      }
      const existing = new Set();
      if (imp.skipExisting) {
        for (const c of this.cards.values()) if (c.deckId === deck.id) existing.add(U.normWord(c.word));
      }
      const toAdd = [];
      valid.forEach((e, i) => {
        if (imp.skipExisting && existing.has(U.normWord(e.word))) return;
        const card = this.createCardObj(deck.id, e, i);
        this.cards.set(card.id, card);
        toAdd.push(card);
      });
      if (!toAdd.length) return U.toast('单词均已存在', 'info');
      await VT.db.putMany('cards', toAdd);
      this.settings.activeDeckId = deck.id;
      this.settings.activeUnit = '';
      this.browse.deckId = deck.id;
      await this.saveSettings();
      if (VT.sync) VT.sync.scheduleAutoPush(1500);
      imp.entries = []; imp.skipped = []; imp.pasteText = ''; imp.dup = 0; imp.autofilled = 0; imp.filter = 'all';
      U.toast(`已导入 ${toAdd.length} 词`, 'ok');
      this.setTab('today');
    },

    /* ========================================================================
       设置与备份
       ======================================================================== */
    openSettings() {
      const s = this.settings;
      const t = s.types || {};
      U.modal({
        title: '设置与备份',
        wide: true,
        body: `
          <div class="field-row">
            <div class="field"><label>每日新词数（不含复习）</label><input type="number" class="input sm" id="st-dnew" min="5" max="200" value="${s.dailyNew}" /></div>
            <div class="field"><label>单轮复习上限</label><input type="number" class="input sm" id="st-drev" min="20" max="1000" value="${s.dailyReview}" /></div>
          </div>
          <div class="field-row">
            <div class="field">
              <label>记忆保持率（<span id="st-ret-val">${Math.round(s.retention * 100)}%</span>）</label>
              <input type="range" id="st-ret" min="80" max="95" step="1" value="${Math.round(s.retention * 100)}" style="width:100%" />
            </div>
            <div class="field"><label>并发学习词数（6~25）</label><input type="number" class="input sm" id="st-batch" min="6" max="25" value="${s.batchSize}" /><div class="field-hint">越大则同一词再现距离越远</div></div>
          </div>
          <div class="field-row">
            <div class="field"><label>发音口音</label><select class="select sm" id="st-accent"><option value="us" ${s.accent === 'us' ? 'selected' : ''}>美式真人音 (US)</option><option value="uk" ${s.accent === 'uk' ? 'selected' : ''}>英式真人音 (UK)</option></select></div>
            <div class="field"><label>语速</label><select class="select sm" id="st-rate"><option value="0.78" ${s.speechRate <= 0.8 ? 'selected' : ''}>0.8x 较慢</option><option value="0.95" ${s.speechRate > 0.8 && s.speechRate <= 0.98 ? 'selected' : ''}>0.95x 标准</option><option value="1.05" ${s.speechRate > 0.98 ? 'selected' : ''}>1.05x 稍快</option></select></div>
          </div>
          <div class="field" style="display:flex;flex-direction:column;gap:8px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
              <label class="check-row" style="margin:0"><input type="checkbox" id="st-autospeak" ${s.autoSpeak ? 'checked' : ''} /> 自动播放真人读音</label>
              <button type="button" class="btn soft sm" id="st-test-tts">试听</button>
            </div>
            <label class="check-row"><input type="checkbox" id="st-mixweak" ${s.mixWeakReviews !== false ? 'checked' : ''} /> 每日学习自动混入复习词与薄弱已学词（新词与复习一起学）</label>
            <label class="check-row"><input type="checkbox" id="st-sfx" ${s.soundEffects ? 'checked' : ''} /> 柔和答题反馈音效</label>
          </div>
          <div class="field">
            <label>题型</label>
            <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px">
              <label class="check-row"><input type="checkbox" data-t="flip" ${t.flip !== false ? 'checked' : ''} /> 主动回忆</label>
              <label class="check-row"><input type="checkbox" data-t="ec" ${t.ec !== false ? 'checked' : ''} /> 英 → 中</label>
              <label class="check-row"><input type="checkbox" data-t="ce" ${t.ce !== false ? 'checked' : ''} /> 中 → 英</label>
              <label class="check-row"><input type="checkbox" data-t="listen" ${t.listen !== false ? 'checked' : ''} /> 听音辨义</label>
              <label class="check-row"><input type="checkbox" data-t="spell" ${t.spell !== false ? 'checked' : ''} /> 看义拼写</label>
              <label class="check-row"><input type="checkbox" data-t="dictation" ${t.dictation !== false ? 'checked' : ''} /> 纯听写</label>
              <label class="check-row"><input type="checkbox" data-t="cloze" ${t.cloze !== false ? 'checked' : ''} /> 例句挖空</label>
            </div>
          </div>
          <div class="divider"></div>
          <div class="field">
            <label>跨设备同步与数据备份</label>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn primary sm" id="st-open-sync">跨设备云同步 / 扫码同步</button>
              <button type="button" class="btn sm" id="st-export-json">导出备份</button>
              <button type="button" class="btn sm" id="st-import-json">恢复备份</button>
              <input type="file" id="st-json-file" accept=".json,application/json" hidden />
              <button type="button" class="btn sm" id="st-reload-tb">重载教材词表</button>
              <button type="button" class="btn danger sm" id="st-reset-all">重置进度</button>
            </div>
          </div>
        `,
        onOpen: (m, close) => {
          const rng = U.$('#st-ret', m);
          const lbl = U.$('#st-ret-val', m);
          rng.addEventListener('input', () => { lbl.textContent = rng.value + '%'; });
          U.$('#st-test-tts', m).addEventListener('click', () => {
            VT.tts.speak('enlightened', U.$('#st-accent', m).value, parseFloat(U.$('#st-rate', m).value) || 0.95);
          });
          const openSyncBtn = U.$('#st-open-sync', m);
          if (openSyncBtn) openSyncBtn.addEventListener('click', () => { close(); setTimeout(() => this.openSyncModal(), 180); });
          U.$('#st-export-json', m).addEventListener('click', () => this.exportBackupJSON());
          const jf = U.$('#st-json-file', m);
          U.$('#st-import-json', m).addEventListener('click', () => jf.click());
          jf.addEventListener('change', () => { if (jf.files && jf.files[0]) this.importBackupJSON(jf.files[0], close); });
          U.$('#st-reload-tb', m).addEventListener('click', async () => {
            if (!(await U.confirm('重新载入内置大学英语教材词表（358 词）？该词书已有进度将被重置。', { okText: '重新载入' }))) return;
            await this.seedTextbookDeck(true);
            close();
            this.render();
          });
          U.$('#st-reset-all', m).addEventListener('click', async () => {
            if (!(await U.confirm('重置所有单词的记忆进度？（词表本身保留）', { danger: true, okText: '重置' }))) return;
            const list = [];
            for (const c of this.cards.values()) {
              Object.assign(c, { state: 'new', S: 0, D: 0, ivl: 0, dueDay: null, last: null, firstSeenDay: null, reps: 0, lapses: 0, leech: false, pendingSteps: null });
              list.push(c);
            }
            this.logs = [];
            this.daylog = {};
            await Promise.all([VT.db.putMany('cards', list), VT.db.clear('logs'), this.saveDaylog()]);
            U.toast('进度已重置', 'info');
            close();
            this.render();
          });
        },
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '保存',
            cls: 'primary',
            onClick: (m) => {
              s.dailyNew = U.clamp(parseInt(U.$('#st-dnew', m).value, 10) || 40, 5, 200);
              s.dailyReview = U.clamp(parseInt(U.$('#st-drev', m).value, 10) || 300, 20, 1000);
              s.retention = U.clamp((parseInt(U.$('#st-ret', m).value, 10) || 90) / 100, 0.75, 0.96);
              s.batchSize = U.clamp(parseInt(U.$('#st-batch', m).value, 10) || 14, 6, 25);
              s.accent = U.$('#st-accent', m).value;
              s.speechRate = parseFloat(U.$('#st-rate', m).value) || 0.95;
              s.autoSpeak = U.$('#st-autospeak', m).checked;
              s.mixWeakReviews = U.$('#st-mixweak', m).checked;
              s.soundEffects = U.$('#st-sfx', m).checked;
              const types = {};
              let anyOn = false;
              U.$$('[data-t]', m).forEach((cb) => { types[cb.dataset.t] = cb.checked; if (cb.checked) anyOn = true; });
              if (!anyOn) types.flip = true;
              s.types = types;
              this.saveSettings().then(() => this.render());
              return true;
            },
          },
        ],
      });
    },

    /* ========================================================================
       跨设备同步中心（GitHub 私有云同步 + 面对面扫码一键同步）
       ======================================================================== */
    openSyncModal(initialTab) {
      if (!VT.sync) return U.toast('同步模块未加载', 'err');
      let tab = initialTab || (VT.sync.isConnected() ? 'gh' : 'gh');
      let showPairQR = true;
      let busyConnect = false;
      let errMsg = '';
      let snapCache = null;

      U.modal({
        title: '跨设备同步',
        wide: true,
        body: `<div id="sync-modal-inner"></div>`,
        onOpen: (m, close) => {
          const inner = U.$('#sync-modal-inner', m);

          const renderInner = async () => {
            const S = VT.sync;
            const connected = S.isConnected();

            let contentHtml = '';
            if (tab === 'gh') {
              if (!connected) {
                const tokenUrl = 'https://github.com/settings/tokens/new?scopes=gist&description=LexiMem-Vocab-Sync';
                contentHtml = `
                  <div class="sync-steps">
                    <div><b>第 1 步</b>：点击下方按钮打开 GitHub，页面已自动勾选最小权限 <b>gist</b>，拉到底部点绿色 <b>Generate token</b> 并复制生成的密钥。</div>
                    <div><b>第 2 步</b>：将密钥粘贴到下方，本机自动创建/发现同一账号下的私有云存档（Secret Gist），以后多设备自动合并词书与背词进度。</div>
                  </div>
                  <a class="btn block" href="${tokenUrl}" target="_blank" rel="noopener noreferrer" style="margin-bottom:12px;text-decoration:none">
                    前往 GitHub 一键生成同步密钥 (gist) ↗
                  </a>
                  <div class="field">
                    <label for="gh-token-input">GitHub 同步密钥（Token）</label>
                    <div class="sync-paste-row">
                      <input type="password" class="input sm" id="gh-token-input" placeholder="粘贴 ghp_... 或 github_pat_..." autocomplete="off" spellcheck="false" />
                      <button type="button" class="btn soft sm" id="gh-toggle-vis" style="flex-shrink:0">显示</button>
                    </div>
                    <div class="field-hint">仅存在你本机浏览器中，直连 api.github.com，不经任何第三方服务器。</div>
                  </div>
                  <button type="button" class="btn primary lg block" id="gh-connect-btn" ${busyConnect ? 'disabled' : ''}>
                    ${busyConnect ? '正在连接并同步…' : '连接 GitHub 并立即同步'}
                  </button>
                  ${errMsg ? `<div class="sync-error-box" id="gh-err-box">${U.esc(errMsg)}</div>` : ''}
                `;
              } else {
                const pairUrl = S.buildGitHubPairUrl();
                const pairSvg = pairUrl && VT.qr ? VT.qr.toSVG(pairUrl, 200) : '';
                const avatarHtml = S.cfg.avatar
                  ? `<img src="${U.esc(S.cfg.avatar)}" alt="" />`
                  : U.esc((S.cfg.username || 'G').slice(0, 1).toUpperCase());
                contentHtml = `
                  <div class="sync-card">
                    <div class="sync-user-row">
                      <div class="sync-user-left">
                        <span class="sync-avatar-mono">${avatarHtml}</span>
                        <div style="min-width:0">
                          <div class="sync-user-name">@${U.esc(S.cfg.username || 'GitHub')}</div>
                          <div class="sync-user-meta">私有 Gist · 上次同步：${U.esc(S.formatSyncTime(S.cfg.lastSyncAt))}</div>
                        </div>
                      </div>
                      <span class="pill ${S.state === 'err' ? 'outline' : 'solid'}">${S.state === 'syncing' ? '同步中' : S.state === 'err' ? '异常' : '已连接'}</span>
                    </div>
                    ${S.lastError && S.state === 'err' ? `<div class="sync-error-box">${U.esc(S.lastError)}</div>` : ''}
                    <div class="dock-row" style="margin-top:12px">
                      <button type="button" class="btn primary sm" id="gh-sync-now" ${S._busy ? 'disabled' : ''}>${S._busy ? '同步中…' : '立即双向同步'}</button>
                      <button type="button" class="btn sm" id="gh-disconnect" style="flex:0 0 auto">退出绑定</button>
                    </div>
                  </div>

                  <div class="field" style="margin-bottom:12px">
                    <label class="check-row"><input type="checkbox" id="gh-auto-toggle" ${S.cfg.auto ? 'checked' : ''} /> 背完单词及切回页面时自动云同步</label>
                  </div>

                  <div class="qr-stage">
                    <div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:8px">
                      <strong style="font-size:13.5px">手机扫码一键登录同账号</strong>
                      <button type="button" class="btn ghost sm" id="gh-toggle-qr" style="min-height:26px;padding:0 8px">${showPairQR ? '隐藏二维码' : '显示二维码'}</button>
                    </div>
                    ${
                      showPairQR && pairSvg
                        ? `<div class="qr-frame" id="gh-pair-qr">${pairSvg}</div>
                           <div class="card-sub">用手机相机 / 微信扫一扫，打开页面确认即可绑定同一云账号，无需手输密钥</div>`
                        : `<div class="card-sub" style="padding:8px 0">已隐藏配对二维码，点击右上角可随时展开给另一台设备扫码</div>`
                    }
                    <div class="sync-warn-note">隐私提示：此配对码包含你的 GitHub 同步密钥，仅限本人设备扫码，请勿截图分享给他人。</div>
                    <button type="button" class="btn soft sm block" id="gh-copy-pair">复制一键配对链接（发给自己打开）</button>
                  </div>
                `;
              }
            } else {
              // Tab 2: 扫码同步进度（免登录 · 离线直传）
              if (!snapCache) snapCache = await S.buildSnapshotUrl();
              const snap = snapCache;
              const qrSvg = snap.fitsQR && VT.qr ? VT.qr.toSVG(snap.url, 210) : '';
              const customDeckCount = Array.from(this.decks.values()).filter((d) => d.id !== 'deck-textbook-u1-u7').length;

              contentHtml = `
                <div class="qr-stage">
                  <div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:8px;flex-wrap:wrap">
                    <strong style="font-size:13.5px">本机进度二维码（免登录）</strong>
                    <span class="pill">已打包 ${snap.count} 词进度</span>
                  </div>
                  ${
                    snap.fitsQR && qrSvg
                      ? `<div class="qr-frame" id="snap-qr">${qrSvg}</div>
                         <div class="card-sub">${
                           snap.count > 0
                             ? '用另一台设备扫一扫直接打开链接，自动智能合并教材进度与近 14 天打卡（不覆盖、不重复）'
                             : '当前尚无已学教材词进度，背完几个词后即可扫码同步给手机'
                         }</div>`
                      : `<div class="sync-warn-note">当前已学词条与笔记较多，已超出单张二维码最佳容量。请直接点击下方「复制同步码」发给另一台设备粘贴，或使用左侧「GitHub 云同步」无限容量自动同步。</div>`
                  }
                  <div class="dock-row" style="width:100%">
                    <button type="button" class="btn primary sm" id="snap-copy-code">复制同步码</button>
                    <button type="button" class="btn sm" id="snap-copy-url">复制同步链接</button>
                  </div>
                  <input type="text" class="input sm" id="snap-code-preview" readonly value="${U.esc(snap.code)}" aria-label="本机同步码" style="font-family:var(--font-mono);font-size:11.5px;color:var(--ink-2)" />
                  ${
                    customDeckCount > 0
                      ? `<div class="card-sub" style="width:100%;text-align:left">提示：你还有 ${customDeckCount} 本自定义上传词书，完整跨设备同步请切换到左侧「GitHub 云同步」。</div>`
                      : ''
                  }
                </div>

                <div class="field" style="margin-bottom:4px">
                  <label for="snap-paste-input">接收进度：粘贴同步码或同步链接</label>
                  <div class="sync-paste-row">
                    <input type="text" class="input sm" id="snap-paste-input" placeholder="粘贴 LM:... 或 #sync_snap=... / #sync_gh=..." autocomplete="off" spellcheck="false" />
                    <button type="button" class="btn primary sm" id="snap-apply-btn" style="flex-shrink:0">合并</button>
                  </div>
                  <div class="field-hint">支持智能双向去重合并，保留两台设备中更高的复习次数与最新笔记。</div>
                </div>
                ${errMsg ? `<div class="sync-error-box" id="snap-err-box">${U.esc(errMsg)}</div>` : ''}
              `;
            }

            inner.innerHTML = `
              <div class="seg-tabs" id="sync-tabs">
                <button type="button" class="seg-btn ${tab === 'gh' ? 'active' : ''}" data-stab="gh">GitHub 云同步${connected ? ' · 已连' : ''}</button>
                <button type="button" class="seg-btn ${tab === 'qr' ? 'active' : ''}" data-stab="qr">扫码同步进度</button>
              </div>
              ${contentHtml}
            `;

            U.$$('#sync-tabs .seg-btn', inner).forEach((btn) => {
              btn.addEventListener('click', () => {
                tab = btn.dataset.stab;
                errMsg = '';
                snapCache = null;
                renderInner();
              });
            });

            if (tab === 'gh' && !connected) {
              const inp = U.$('#gh-token-input', inner);
              const vis = U.$('#gh-toggle-vis', inner);
              const connBtn = U.$('#gh-connect-btn', inner);
              vis.addEventListener('click', () => {
                const isPwd = inp.type === 'password';
                inp.type = isPwd ? 'text' : 'password';
                vis.textContent = isPwd ? '隐藏' : '显示';
              });
              const doConnect = async () => {
                const tok = inp.value.trim();
                if (!tok) {
                  errMsg = '请先粘贴 GitHub Token（勾选 gist 权限生成）';
                  renderInner();
                  return;
                }
                busyConnect = true;
                errMsg = '';
                renderInner();
                try {
                  await S.connectGitHub(tok);
                  busyConnect = false;
                  renderInner();
                } catch (e) {
                  busyConnect = false;
                  errMsg = e && e.message ? e.message : '连接失败，请检查 Token 与网络';
                  renderInner();
                }
              };
              connBtn.addEventListener('click', doConnect);
              inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doConnect(); } });
            } else if (tab === 'gh' && connected) {
              U.$('#gh-sync-now', inner).addEventListener('click', async () => {
                await S.syncNow({ silent: false });
                renderInner();
              });
              U.$('#gh-disconnect', inner).addEventListener('click', async () => {
                if (!(await U.confirm('退出 GitHub 云同步绑定？（本机已背数据会完整保留，不会删除）', { okText: '退出绑定' }))) return;
                await S.disconnect();
                U.toast('已退出云同步', 'info');
                renderInner();
              });
              U.$('#gh-auto-toggle', inner).addEventListener('change', async (e) => {
                S.cfg.auto = e.target.checked;
                await S.saveCfg();
              });
              U.$('#gh-toggle-qr', inner).addEventListener('click', () => {
                showPairQR = !showPairQR;
                renderInner();
              });
              U.$('#gh-copy-pair', inner).addEventListener('click', async () => {
                const url = S.buildGitHubPairUrl();
                if (url && (await S.copyText(url))) U.toast('已复制一键配对链接（含密钥，请仅发给自己）', 'ok', 2800);
                else U.toast('复制失败，请直接扫码', 'warn');
              });
            } else {
              const prevInp = U.$('#snap-code-preview', inner);
              if (prevInp) prevInp.addEventListener('click', () => prevInp.select());
              U.$('#snap-copy-code', inner).addEventListener('click', async () => {
                if (snapCache && (await S.copyText(snapCache.code))) U.toast('已复制同步码', 'ok');
                else U.toast('复制失败', 'warn');
              });
              U.$('#snap-copy-url', inner).addEventListener('click', async () => {
                if (snapCache && (await S.copyText(snapCache.url))) U.toast('已复制同步链接', 'ok');
                else U.toast('复制失败', 'warn');
              });
              const pInp = U.$('#snap-paste-input', inner);
              const applyBtn = U.$('#snap-apply-btn', inner);
              const doApply = async () => {
                errMsg = '';
                try {
                  const res = await S.applyPastedInput(pInp.value);
                  if (res.kind === 'gh') {
                    U.toast(`已绑定 GitHub 账号 @${res.username}`, 'ok', 2600);
                    tab = 'gh';
                    renderInner();
                  } else {
                    U.toast(`合并成功！共同步 ${res.total} 词进度（更新 ${res.updated} 词）`, 'ok', 2800);
                    snapCache = null;
                    pInp.value = '';
                    renderInner();
                  }
                } catch (e) {
                  errMsg = e && e.message ? e.message : '解析失败，请确认粘贴内容完整';
                  renderInner();
                }
              };
              applyBtn.addEventListener('click', doApply);
              pInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doApply(); } });
            }
          };

          renderInner();
        },
        actions: [{ label: '完成', cls: 'ghost' }],
      });
    },

    exportBackupJSON() {
      const payload = { app: 'vocab-trainer-leximem', version: 3, exportedAt: new Date().toISOString(), decks: Array.from(this.decks.values()), cards: Array.from(this.cards.values()), daylog: this.daylog, settings: this.settings };
      U.download(`词忆备份-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload), 'application/json;charset=utf-8');
      U.toast('已导出备份', 'ok');
    },

    async importBackupJSON(file, closeModal) {
      try {
        const data = JSON.parse(VT.parser.decodeText(await file.arrayBuffer()));
        if (!data || !Array.isArray(data.decks) || !Array.isArray(data.cards)) throw new Error('无效备份文件');
        if (!(await U.confirm(`导入 ${data.decks.length} 本词书、${data.cards.length} 词？`, { okText: '确认导入' }))) return;
        data.decks.forEach((d) => this.decks.set(d.id, d));
        data.cards.forEach((c) => this.cards.set(c.id, c));
        if (data.daylog && typeof data.daylog === 'object') Object.assign(this.daylog, data.daylog);
        if (data.settings && typeof data.settings === 'object') this.settings = Object.assign({}, this.settings, data.settings);
        await Promise.all([VT.db.putMany('decks', data.decks), VT.db.putMany('cards', data.cards), this.saveDaylog(), this.saveSettings()]);
        this.applyTheme(this.settings.theme === 'dark' ? 'dark' : 'light', false);
        U.toast('恢复成功', 'ok');
        if (closeModal) closeModal();
        this.render();
      } catch (err) {
        U.toast('恢复失败', 'err');
      }
    },
  };

  VT.app = app;
  document.addEventListener('DOMContentLoaded', () => app.init());
})();
