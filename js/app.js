/* ============================================================================
   词忆 · LexiMem — 主应用控制器与视图层（v1.1 优化版）
   依赖：VT.util, VT.FSRS, VT.db, VT.parser, VT.Session, VT.quiz, VT.tts, VT_SAMPLE
   ============================================================================ */
(function () {
  'use strict';

  const VT = (window.VT = window.VT || {});
  const U = VT.util;
  const Q = VT.quiz;

  const DEFAULT_SETTINGS = {
    dailyNew: 20,
    dailyReview: 200,
    retention: 0.9,
    maxInterval: 365,
    batchSize: 5,
    dayStart: 4,
    leechThreshold: 5,
    accent: 'us',
    speechRate: 0.9,
    autoSpeak: true,
    autoAdvance: true,
    soundEffects: true,
    examDate: '',
    examName: '',
    theme: 'paper',
    activeDeckId: 'all',
    activeUnit: '',
    types: { flip: true, ec: true, ce: true, listen: true, spell: true, dictation: true, cloze: true },
  };

  const THEME_ORDER = ['paper', 'sepia', 'ink'];
  const THEME_META = {
    paper: { label: '纸', name: '纸白', color: '#1E3A6E' },
    sepia: { label: '暖', name: '护眼', color: '#2C4A6E' },
    ink: { label: '夜', name: '暗黑', color: '#0F1218' },
  };

  const FALLBACK_DISTRACTORS = [
    { id: '_fb1', word: 'abundant', pos: 'adj.', meaning: '丰富的；充裕的' },
    { id: '_fb2', word: 'accurate', pos: 'adj.', meaning: '准确的；精确的' },
    { id: '_fb3', word: 'achieve', pos: 'v.', meaning: '实现；达到；取得' },
    { id: '_fb4', word: 'adapt', pos: 'v.', meaning: '适应；改编' },
    { id: '_fb5', word: 'adequate', pos: 'adj.', meaning: '足够的；适当的' },
    { id: '_fb6', word: 'advocate', pos: 'v.', meaning: '提倡；拥护' },
    { id: '_fb7', word: 'allocate', pos: 'v.', meaning: '分配；拨出' },
    { id: '_fb8', word: 'anticipate', pos: 'v.', meaning: '预期；预料' },
  ];

  /* ---------------- 零依赖 Web Audio 柔和反馈音效 ---------------- */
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
          tone(523.25, 0, 0.11, 0.055);
          tone(659.25, 0.07, 0.14, 0.055);
        } else if (kind === 'wrong') {
          tone(220, 0, 0.12, 0.05, 'triangle');
          tone(185, 0.08, 0.15, 0.045, 'triangle');
        } else if (kind === 'done') {
          tone(523.25, 0, 0.12, 0.05);
          tone(659.25, 0.09, 0.12, 0.05);
          tone(783.99, 0.18, 0.22, 0.06);
        }
      } catch (e) { /* 忽略音频上下文限制 */ }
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
    _autoTimer: null,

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
      filter: 'all', // 'all' | 'missing' | 'autofilled'
      busy: false,
      busyText: '',
      previewLimit: 80,
    },

    /* ---------------- 初始化 ---------------- */
    async init() {
      try {
        const [decks, cards, logs, savedSettings, savedDaylog] = await Promise.all([
          VT.db.getAll('decks'),
          VT.db.getAll('cards'),
          VT.db.getAll('logs'),
          VT.db.getKV('settings'),
          VT.db.getKV('daylog'),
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
        if (this.settings.activeDeckId !== 'all' && !this.decks.has(this.settings.activeDeckId)) {
          this.settings.activeDeckId = 'all';
          this.settings.activeUnit = '';
        }
        this.browse.deckId = this.settings.activeDeckId;
        this.applyTheme(this.settings.theme, false);
        this.syncFSRS();
        this.bindGlobalEvents();
        this.updateBadges();
        this.render();
        this.registerSW();
      } catch (err) {
        console.error(err);
        U.toast('本地数据库初始化失败：' + (err && err.message ? err.message : err), 'err', 5000);
      }
    },

    registerSW() {
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      }
    },

    syncFSRS() {
      this.fsrs.setOptions({ retention: this.settings.retention, maxInterval: this.settings.maxInterval });
    },

    today() {
      return U.dayIndex(Date.now(), this.settings.dayStart);
    },

    saveSettings() {
      this.syncFSRS();
      return VT.db.setKV('settings', this.settings);
    },

    saveCard(card) {
      return VT.db.put('cards', card);
    },

    saveDaylog() {
      return VT.db.setKV('daylog', this.daylog);
    },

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

    /* ---------------- 供 VT.Session 调用的干扰池 ---------------- */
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
      const t = THEME_META[theme] ? theme : 'paper';
      this.settings.theme = t;
      document.documentElement.setAttribute('data-theme', t);
      const lbl = U.$('#theme-label');
      if (lbl) lbl.textContent = THEME_META[t].label;
      const meta = U.$('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', THEME_META[t].color);
      if (save !== false) this.saveSettings();
    },

    cycleTheme() {
      const idx = THEME_ORDER.indexOf(this.settings.theme);
      const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
      this.applyTheme(next, true);
      U.toast('已切换为「' + THEME_META[next].name + '」主题', 'info', 1400);
    },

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
      const el = U.$('#nav-word-count');
      if (el) el.textContent = String(this.cards.size);
    },

    bindGlobalEvents() {
      U.$('#brand-home').addEventListener('click', () => this.setTab('today'));
      U.$('#btn-theme').addEventListener('click', () => this.cycleTheme());
      U.$('#btn-settings').addEventListener('click', () => this.openSettings());
      U.$('#btn-science').addEventListener('click', () => this.openScienceModal());
      U.$$('.nav-pill, .tab-item').forEach((b) => {
        b.addEventListener('click', () => this.setTab(b.dataset.tab));
      });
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
      else if (this.tab === 'decks') this.renderDecks();
      else if (this.tab === 'import') this.renderImport();
      else if (this.tab === 'stats') this.renderStats();
    },

    /* ---------------- 统计与范围辅助 ---------------- */
    sampleCount() {
      return String(window.VT_SAMPLE || '').split(/\r?\n/).filter((l) => l.trim()).length || 30;
    },

    cardsInScope(deckId, unitFilter) {
      const id = deckId != null ? deckId : this.settings.activeDeckId;
      const u = unitFilter !== undefined ? unitFilter : '';
      const arr = [];
      for (const c of this.cards.values()) {
        if (id !== 'all' && c.deckId !== id) continue;
        if (u && c.unit !== u) continue;
        arr.push(c);
      }
      return arr;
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

    computeTodayPlan(deckId, unitFilter) {
      const today = this.today();
      const useUnit = unitFilter !== undefined ? unitFilter : (deckId == null ? this.settings.activeUnit : '');
      const scope = this.cardsInScope(deckId, useUnit).filter((c) => !c.suspended);
      const learning = [];
      const reviews = [];
      const news = [];
      let tomorrowDue = 0;
      for (const c of scope) {
        if (c.state === 'learning' || c.state === 'relearning') {
          if (c.dueDay == null || c.dueDay <= today) learning.push(c);
        } else if (c.state === 'review') {
          if (c.dueDay != null && c.dueDay <= today) reviews.push(c);
          else if (c.dueDay === today + 1) tomorrowDue++;
        } else {
          news.push(c);
        }
      }
      reviews.sort((a, b) => (a.dueDay || 0) - (b.dueDay || 0) || (a.S || 0) - (b.S || 0));
      news.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

      const tlog = this.daylog[today] || { newCount: 0, reviews: 0, answers: 0, correct: 0, ms: 0 };
      const remNewQuota = Math.max(0, (this.settings.dailyNew || 20) - (tlog.newCount || 0));
      const plannedNew = news.slice(0, remNewQuota);
      const plannedReviews = reviews.slice(0, Math.max(10, this.settings.dailyReview || 200));

      // 估算所需时间（分钟）：复习约 10 秒/词，巩固约 18 秒/词，新词约 35 秒/词
      const estSec = plannedReviews.length * 10 + learning.length * 18 + plannedNew.length * 35;
      const estMin = estSec > 0 ? Math.max(1, Math.round(estSec / 60)) : 0;

      return {
        totalScope: scope.length,
        learning,
        reviews: plannedReviews,
        allDueReviews: reviews.length,
        newQueue: plannedNew,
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
      const todayDay = this.today();
      const targetDay = Math.floor(targetTs / 86400000);
      const daysLeft = targetDay - todayDay;
      if (daysLeft < 0) return null;
      // 考前预留 2 天纯复习缓冲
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
        example: String(e.example || '').trim(),
        exampleCn: String(e.exampleCn || '').trim(),
        unit: String(e.unit || '').trim(),
        note: String(e.note || '').trim(),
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

    async loadSampleDeck() {
      const parsed = VT.parser.parseText(window.VT_SAMPLE || '', { ext: 'txt' });
      const { entries } = VT.parser.dedupe(parsed.entries);
      if (!entries.length) return;
      const deck = { id: U.uid(), name: `大学英语核心示例词表 (${entries.length}词)`, createdAt: Date.now() };
      const half = Math.ceil(entries.length / 2);
      const cards = entries.map((e, i) => this.createCardObj(deck.id, Object.assign({}, e, { unit: e.unit || (i < half ? 'Unit 1' : 'Unit 2') }), i));
      this.decks.set(deck.id, deck);
      cards.forEach((c) => this.cards.set(c.id, c));
      this.settings.activeDeckId = deck.id;
      this.settings.activeUnit = '';
      this.browse.deckId = deck.id;
      await Promise.all([VT.db.put('decks', deck), VT.db.putMany('cards', cards), this.saveSettings()]);
      U.toast('已载入示例词表（' + cards.length + ' 词），立即开始体验科学背词！', 'ok');
      this.setTab('today');
    },

    /* ========================================================================
       视图 1：今日学习仪表盘
       ======================================================================== */
    renderToday() {
      const root = U.$('#view-today');
      const scnt = this.sampleCount();
      if (!this.cards.size) {
        root.innerHTML = `
          <div class="card empty-state">
            <div class="empty-icon">Aa</div>
            <h2 class="empty-title">欢迎使用「词忆 · LexiMem」</h2>
            <p class="empty-desc">
              专为大学英语单词表打造的科学背单词工具。上传你自己的 TXT / CSV / Excel / Word / PDF 词表，系统将以
              <strong>FSRS-5 间隔重复 + 预测试 + 扩展式主动提取 + 拼写纠错</strong> 为你安排每日最优记忆节奏。
            </p>
            <div class="empty-actions">
              <button type="button" class="btn primary lg" id="go-import-btn">上传我的大学英语词表</button>
              <button type="button" class="btn soft lg" id="load-sample-btn">加载大学英语示例词表（${scnt}词）</button>
            </div>
          </div>
          <div class="card">
            <div class="card-title-row">
              <h3 class="card-title">这套背词方法为什么更高效？</h3>
              <button type="button" class="btn ghost sm" id="open-science-inline">查看完整原理</button>
            </div>
            <div class="science-strip">
              <div class="science-mini"><strong>FSRS-5 记忆模型</strong><span>追踪每个词的稳定度与难度，在即将遗忘前精准提醒</span></div>
              <div class="science-mini"><strong>扩展式间隔提取</strong><span>新词经预测试→英译中→形近词辨析→拼写逐步加深</span></div>
              <div class="science-mini"><strong>双通道主动回忆</strong><span>内置英/美音发音、听写与例句挖空，拒绝机械刷眼熟</span></div>
            </div>
          </div>
        `;
        U.$('#go-import-btn', root).addEventListener('click', () => this.setTab('import'));
        U.$('#load-sample-btn', root).addEventListener('click', () => this.loadSampleDeck());
        U.$('#open-science-inline', root).addEventListener('click', () => this.openScienceModal());
        return;
      }

      const decks = Array.from(this.decks.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const activeDeck = this.settings.activeDeckId === 'all' ? null : this.decks.get(this.settings.activeDeckId);
      const deckCardsAll = this.cardsInScope(this.settings.activeDeckId, '').filter((c) => !c.suspended);
      const deckUnits = Array.from(new Set(deckCardsAll.map((c) => c.unit).filter(Boolean)));
      if (this.settings.activeUnit && !deckUnits.includes(this.settings.activeUnit)) {
        this.settings.activeUnit = '';
      }

      const plan = this.computeTodayPlan();
      const streak = this.getStreak();
      const today = this.today();
      const totalTodayTask = plan.learning.length + plan.reviews.length + plan.newQueue.length;
      const doneToday = (plan.todayLog.newCount || 0) + (plan.todayLog.reviews || 0);
      const goalTotal = Math.max(1, doneToday + totalTodayTask);
      const pct = Math.min(100, Math.round((doneToday / goalTotal) * 100));
      const leeches = this.cardsInScope(this.settings.activeDeckId, this.settings.activeUnit).filter((c) => !c.suspended && (c.leech || (c.lapses || 0) >= 2));
      const exam = this.examStatus(plan.allNewCount);

      // 圆形进度环参数
      const r = 26;
      const circ = 2 * Math.PI * r;
      const offset = circ * (1 - pct / 100);

      const deckChipsHtml =
        `<button type="button" class="chip ${this.settings.activeDeckId === 'all' ? 'active' : ''}" data-deck="all">全部词书 <span class="chip-dot">${this.cards.size}</span></button>` +
        decks
          .map((d) => {
            const p = this.computeTodayPlan(d.id, '');
            const due = p.learning.length + p.reviews.length;
            return `<button type="button" class="chip ${this.settings.activeDeckId === d.id ? 'active' : ''}" data-deck="${U.esc(d.id)}">${U.esc(d.name)} <span class="chip-dot">${due > 0 ? due + '待复' : p.totalScope}</span></button>`;
          })
          .join('');

      const unitChipsHtml =
        deckUnits.length > 0
          ? `<div class="chip-scroll" style="margin-bottom:12px" id="today-unit-chips">
               <button type="button" class="chip ${!this.settings.activeUnit ? 'active' : ''}" data-unit="">全部单元</button>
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
             <span>距 <strong>${U.esc(exam.name)}</strong> 还有 <strong>${exam.daysLeft}</strong> 天 · 剩余未学 ${plan.allNewCount} 词${exam.recDaily ? `，建议每日新学 <strong>${exam.recDaily}</strong> 词` : '（已全部覆盖！）'}</span>
             <div style="display:flex;gap:6px;align-items:center">
               ${exam.recDaily && exam.recDaily !== this.settings.dailyNew ? `<button type="button" class="btn primary sm" style="min-height:28px;font-size:12px" id="btn-apply-rec">采纳 ${exam.recDaily}词/天</button>` : ''}
               <button type="button" class="btn ghost sm" style="min-height:28px;font-size:12px;padding:0 6px" id="btn-edit-exam">调整</button>
             </div>
           </div>`
        : '';

      root.innerHTML = `
        <div class="chip-scroll" style="margin-bottom:8px" id="today-deck-chips">${deckChipsHtml}</div>
        ${unitChipsHtml}
        ${examBarHtml}

        <div class="card hero-card">
          <div class="hero-main-row">
            <div style="min-width:0;flex:1">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <h2 class="hero-greeting">${activeDeck ? U.esc(activeDeck.name) : '全部大学英语词书'}${this.settings.activeUnit ? ' · ' + U.esc(this.settings.activeUnit) : ''}</h2>
              </div>
              <div class="hero-meta">
                ${U.dayLabel(today)} 周${U.weekday(today)} · 保持率目标 ${Math.round(this.settings.retention * 100)}%
                ${plan.tomorrowDue ? ` · 明天待复 ${plan.tomorrowDue} 词` : ''}
                ${!exam ? ` · <button type="button" id="btn-set-exam" style="border:none;background:none;padding:0;color:var(--accent-ink);font-weight:600;cursor:pointer">设考期目标</button>` : ''}
              </div>
              <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                <span class="streak-pill">连续 ${streak} 天</span>
                ${plan.estMin ? `<span class="pill">预计约 ${plan.estMin} 分钟</span>` : ''}
              </div>
            </div>
            <div class="hero-ring" title="今日计划完成度 ${pct}%">
              <svg viewBox="0 0 64 64">
                <circle cx="32" cy="32" r="${r}" fill="none" stroke="var(--bg-subtle)" stroke-width="6" />
                <circle cx="32" cy="32" r="${r}" fill="none" stroke="${pct >= 100 ? 'var(--c-good)' : 'var(--accent)'}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" />
              </svg>
              <div class="hero-ring-txt">${pct}%<small>今日</small></div>
            </div>
          </div>

          <div class="today-nums">
            <div class="today-num-box">
              <div class="today-num-val c-review">${plan.reviews.length}</div>
              <div class="today-num-lbl">待复习</div>
            </div>
            <div class="today-num-box">
              <div class="today-num-val c-learn">${plan.learning.length}</div>
              <div class="today-num-lbl">巩固中</div>
            </div>
            <div class="today-num-box">
              <div class="today-num-val c-new">${plan.newQueue.length}</div>
              <div class="today-num-lbl">今日新词</div>
            </div>
          </div>

          ${
            totalTodayTask > 0
              ? `<button type="button" class="btn primary lg block" id="btn-start-study">开始今日科学学习（共 ${totalTodayTask} 词）</button>`
              : `<div style="display:flex;flex-direction:column;gap:8px">
                  <div class="feedback-banner good"><span>今日计划已全部完成！睡眠将进一步巩固长期记忆。</span></div>
                  <div class="dock-row">
                    ${plan.allNewCount > 0 ? `<button type="button" class="btn primary" id="btn-extra-new">加学 10 个新词</button>` : ''}
                    <button type="button" class="btn soft" id="btn-open-cram-done">考前自由突击</button>
                  </div>
                </div>`
          }

          <div class="today-progress-wrap">
            <div class="today-progress-head">
              <span>今日已完成：新学 ${plan.todayLog.newCount || 0} · 复习 ${plan.todayLog.reviews || 0}${plan.todayLog.ms ? ' · 用时 ' + U.fmtDuration(plan.todayLog.ms) : ''}</span>
              <span>剩余未学 ${plan.allNewCount}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">自由强化与考前突击</h3>
            <span class="card-sub">不打乱 FSRS 长期排期</span>
          </div>
          <div class="quick-grid">
            <button type="button" class="quick-btn" id="q-cram">
              <strong>考前单元突击</strong>
              <span>按单元与题型集中自测</span>
            </button>
            <button type="button" class="quick-btn" id="q-spell">
              <strong>专项拼写 / 听写</strong>
              <span>强化主动拼写与听觉提取</span>
            </button>
            <button type="button" class="quick-btn" id="q-leech">
              <strong>顽固错词攻克</strong>
              <span>${leeches.length ? leeches.length + ' 个高频易忘词' : '暂无顽固词'}</span>
            </button>
            <button type="button" class="quick-btn" id="q-upload">
              <strong>上传新词表</strong>
              <span>支持多文件 Excel/Word/PDF</span>
            </button>
          </div>
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">科学记忆流水线</h3>
            <button type="button" class="btn ghost sm" id="btn-science-card">原理解析</button>
          </div>
          <div class="science-strip">
            <div class="science-mini"><strong>1. 预测试编码</strong><span>先回忆再看答案，激活提取线索</span></div>
            <div class="science-mini"><strong>2. 扩展式提取</strong><span>间隔 3→6→10 卡，难度由辨识升至拼写</span></div>
            <div class="science-mini"><strong>3. FSRS-5 排期</strong><span>按稳定度动态推算最佳复习日</span></div>
          </div>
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
          this.saveSettings().then(() => {
            U.toast('已将每日新词目标设为 ' + exam.recDaily + ' 词', 'ok');
            this.renderToday();
          });
        });
      }
      const setExam = U.$('#btn-set-exam', root) || U.$('#btn-edit-exam', root);
      if (setExam) setExam.addEventListener('click', () => this.openExamModal());

      const startBtn = U.$('#btn-start-study', root);
      if (startBtn) startBtn.addEventListener('click', () => this.startStudy(0));
      const extraBtn = U.$('#btn-extra-new', root);
      if (extraBtn) extraBtn.addEventListener('click', () => this.startStudy(10));
      const cramDone = U.$('#btn-open-cram-done', root);
      if (cramDone) cramDone.addEventListener('click', () => this.openCramModal());

      U.$('#q-cram', root).addEventListener('click', () => this.openCramModal());
      U.$('#q-spell', root).addEventListener('click', () => this.openCramModal('spell'));
      U.$('#q-leech', root).addEventListener('click', () => {
        if (!leeches.length) return U.toast('当前范围还没有高频易忘词，继续保持！', 'info');
        this.startCram(leeches.map((c) => c.id), 'mix', '顽固错词攻克');
      });
      U.$('#q-upload', root).addEventListener('click', () => this.setTab('import'));
      U.$('#btn-science-card', root).addEventListener('click', () => this.openScienceModal());
    },

    openExamModal() {
      const s = this.settings;
      U.modal({
        title: '设置备考目标日期',
        body: `
          <p class="card-sub" style="margin-bottom:12px">设置考试日期后，首页会根据剩余未学词量自动为你推荐每日新词数（自动预留考前 2 天用于纯复习）。</p>
          <div class="field"><label>考试名称</label><input type="text" class="input sm" id="ex-name" value="${U.esc(s.examName)}" placeholder="如：大学英语期末考 / 四级 CET-4" /></div>
          <div class="field"><label>考试日期</label><input type="date" class="input sm" id="ex-date" value="${U.esc(s.examDate)}" /></div>
        `,
        actions: [
          ...(s.examDate
            ? [{
                label: '清除目标',
                cls: 'ghost',
                onClick: () => {
                  s.examDate = '';
                  s.examName = '';
                  this.saveSettings().then(() => { U.toast('已清除考期目标', 'info'); this.renderToday(); });
                  return true;
                },
              }]
            : [{ label: '取消', cls: 'ghost' }]),
          {
            label: '保存',
            cls: 'primary',
            onClick: (m) => {
              s.examName = U.$('#ex-name', m).value.trim() || '目标考试';
              s.examDate = U.$('#ex-date', m).value.trim();
              this.saveSettings().then(() => {
                U.toast(s.examDate ? '备考目标已保存' : '已清除考期目标', 'ok');
                this.renderToday();
              });
              return true;
            },
          },
        ],
      });
    },

    /* ---------------- 考前突击弹窗 ---------------- */
    openCramModal(defaultType) {
      const scope = this.cardsInScope(this.settings.activeDeckId, '').filter((c) => !c.suspended);
      if (!scope.length) return U.toast('当前词书没有可用单词', 'warn');
      const units = Array.from(new Set(scope.map((c) => c.unit).filter(Boolean)));
      const defRange = this.settings.activeUnit ? 'unit:' + this.settings.activeUnit : 'all';
      U.modal({
        title: '自由强化 / 考前突击',
        body: `
          <p class="card-sub" style="margin-bottom:12px">突击练习仅用于考前集中强化，不会破坏正常的 FSRS 复习节奏。</p>
          <div class="field">
            <label>练习范围</label>
            <select class="select" id="cram-range">
              <option value="all" ${defRange === 'all' ? 'selected' : ''}>当前词书全部单词（${scope.length} 词）</option>
              <option value="learned">已学过的单词（${scope.filter((c) => c.state !== 'new').length} 词）</option>
              <option value="new">尚未学的新词（${scope.filter((c) => c.state === 'new').length} 词）</option>
              <option value="hard">高难度 / 易错词（${scope.filter((c) => c.leech || c.lapses > 0 || (c.D || 0) >= 6.5).length} 词）</option>
              ${units.map((u) => `<option value="unit:${U.esc(u)}" ${defRange === 'unit:' + u ? 'selected' : ''}>单元：${U.esc(u)}（${scope.filter((c) => c.unit === u).length} 词）</option>`).join('')}
            </select>
          </div>
          <div class="field-row">
            <div class="field">
              <label>题型模式</label>
              <select class="select" id="cram-type">
                <option value="mix" ${!defaultType || defaultType === 'mix' ? 'selected' : ''}>智能混合题型</option>
                <option value="ec" ${defaultType === 'ec' ? 'selected' : ''}>英 → 中 选择</option>
                <option value="ce" ${defaultType === 'ce' ? 'selected' : ''}>中 → 英 形近辨析</option>
                <option value="listen" ${defaultType === 'listen' ? 'selected' : ''}>听音辨义</option>
                <option value="spell" ${defaultType === 'spell' ? 'selected' : ''}>看义拼写</option>
                <option value="dictation" ${defaultType === 'dictation' ? 'selected' : ''}>纯听写</option>
                <option value="cloze" ${defaultType === 'cloze' ? 'selected' : ''}>例句挖空</option>
                <option value="flip" ${defaultType === 'flip' ? 'selected' : ''}>极速翻卡自评</option>
              </select>
            </div>
            <div class="field">
              <label>抽词数量</label>
              <select class="select" id="cram-count">
                <option value="15">15 词</option>
                <option value="30" selected>30 词</option>
                <option value="50">50 词</option>
                <option value="9999">全部</option>
              </select>
            </div>
          </div>
        `,
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '开始练习',
            cls: 'primary',
            onClick: (m) => {
              const range = U.$('#cram-range', m).value;
              const type = U.$('#cram-type', m).value;
              const limit = parseInt(U.$('#cram-count', m).value, 10) || 30;
              let list = scope;
              if (range === 'learned') list = scope.filter((c) => c.state !== 'new');
              else if (range === 'new') list = scope.filter((c) => c.state === 'new');
              else if (range === 'hard') list = scope.filter((c) => c.leech || c.lapses > 0 || (c.D || 0) >= 6.5);
              else if (range.startsWith('unit:')) list = scope.filter((c) => c.unit === range.slice(5));
              if (!list.length) { U.toast('该筛选范围内没有单词', 'warn'); return false; }
              const picked = U.shuffle(list).slice(0, limit).map((c) => c.id);
              this.startCram(picked, type, '考前突击 · ' + (Q.TYPE_LABEL[type] || '混合'));
              return true;
            },
          },
        ],
      });
    },

    /* ========================================================================
       学习会话启动、自动跳转与渲染
       ======================================================================== */
    cancelAutoAdvance(quiet) {
      if (this._autoTimer) {
        clearTimeout(this._autoTimer);
        this._autoTimer = null;
        if (!quiet && this.studyUI && this.studyUI.autoPending) {
          this.studyUI.autoPending = false;
          this.studyUI.banner = { cls: 'good', text: '已暂停自动跳转，查看完点击下方继续' };
          this.renderStudy();
        }
      }
    },

    scheduleAutoAdvance(rating, ms) {
      this.cancelAutoAdvance(true);
      if (!this.settings.autoAdvance) return;
      if (this.studyUI) this.studyUI.autoPending = true;
      this._autoTimer = setTimeout(() => {
        this._autoTimer = null;
        if (this.session && this.studyUI && !this.studyUI.done && this.studyUI.autoPending) {
          this.commitAnswer(rating);
        }
      }, ms || 850);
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
      let newIds;
      if (extraNew > 0) {
        const allNew = this.cardsInScope(this.settings.activeDeckId, this.settings.activeUnit)
          .filter((c) => !c.suspended && c.state === 'new')
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        newIds = allNew.slice(0, extraNew).map((c) => c.id);
      } else {
        newIds = plan.newQueue.map((c) => c.id);
      }
      if (!active.length && !reviewIds.length && !newIds.length) {
        return U.toast('当前范围没有待学习或待复习的单词', 'info');
      }
      this.session = new VT.Session(this, { mode: 'study', active, reviewIds, newIds });
      this.sessionTitle = '科学学习';
      this.enterStudyMode();
    },

    startCram(cardIds, cramType, title) {
      if (!cardIds || !cardIds.length) return U.toast('没有可练习的单词', 'warn');
      this.session = new VT.Session(this, { mode: 'cram', cramType: cramType || 'mix', cramIds: cardIds.slice() });
      this.sessionTitle = title || '考前突击';
      this.enterStudyMode();
    },

    enterStudyMode() {
      this.cancelAutoAdvance(true);
      document.body.classList.add('in-study');
      U.$$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-study'));
      this.prepareNextCard();
    },

    exitStudy() {
      this.cancelAutoAdvance(true);
      if (VT.tts.ok) { try { speechSynthesis.cancel(); } catch (e) {} }
      this.session = null;
      this.studyUI = null;
      document.body.classList.remove('in-study');
      U.$$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + this.tab));
      this.render();
    },

    prepareNextCard(existingItem) {
      this.cancelAutoAdvance(true);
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
        autoPending: false,
        banner: null,
        retypeDone: false,
        justEntered: true,
        justWrong: false,
      };
      this.renderStudy();

      if (this.settings.autoSpeak || qtype === 'listen' || qtype === 'dictation') {
        if (qtype === 'intro' || qtype === 'flip' || qtype === 'ec' || qtype === 'listen' || qtype === 'dictation') {
          this.speak(card.word);
        }
      }
    },

    speak(text, slow) {
      if (!text) return;
      const rate = slow ? Math.max(0.55, (this.settings.speechRate || 0.9) * 0.72) : this.settings.speechRate || 0.9;
      VT.tts.speak(text, this.settings.accent, rate);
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
      this.cancelAutoAdvance(true);
      const card = this.studyUI.card;
      card.suspended = true;
      this.saveCard(card);
      this.session._drop(card.id);
      this.session.current = null;
      U.toast('已斩掉「' + card.word + '」（后续不再出现，可在词库中恢复）', 'info', 2200);
      this.prepareNextCard();
    },

    renderStudy() {
      const root = U.$('#view-study');
      if (!this.session || !this.studyUI) return;

      if (this.studyUI.done) {
        return this.renderStudySummary(root);
      }

      const ui = this.studyUI;
      const card = ui.card;
      const counts = this.session.counts();
      const pct = Math.round(this.session.progress() * 100);
      const qtype = ui.qtype;
      const activeEntry = this.session.active.find((a) => a.cardId === card.id);
      const today = this.today();
      const ret = this.cardRetrievability(card, today);
      const canTapCardToFlip = !ui.revealed && (qtype === 'intro' || qtype === 'flip');
      const cardAnimCls = (ui.justEntered ? 'anim-in ' : '') + (ui.justWrong ? 'anim-shake ' : '') + (canTapCardToFlip ? 'tappable' : '');
      ui.justEntered = false;
      ui.justWrong = false;

      let stepHtml = '';
      if (activeEntry) {
        const total = activeEntry.done + activeEntry.steps.length;
        const dots = [];
        for (let i = 0; i < total; i++) {
          dots.push(`<span class="step-dot ${i < activeEntry.done ? 'done' : i === activeEntry.done ? 'cur' : ''}"></span>`);
        }
        stepHtml = `<span class="step-dots" title="会话内扩展式提取步骤">${dots.join('')}</span>`;
      }

      const speakRow = (big) =>
        VT.tts.ok
          ? `<button type="button" class="speak-btn ${big ? 'big' : ''}" data-act="speak">
               <span>🔊</span><span>${big ? '播放发音' : this.settings.accent === 'uk' ? '英音' : '美音'}</span>
             </button>
             <button type="button" class="speak-btn" data-act="flip-accent" title="一键切换英音 / 美音">${this.settings.accent === 'uk' ? '换美音' : '换英音'}</button>` +
            (big ? `<button type="button" class="speak-btn" data-act="speak-slow">慢速 0.7x</button>` : '')
          : '';

      let bodyHtml = '';
      if (qtype === 'intro' || qtype === 'flip') {
        bodyHtml = `
          <div class="word-hero">
            <div class="word-display">${U.esc(card.word)}</div>
            <div class="word-phon-row">
              ${card.phonetic ? `<span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}
              ${speakRow(false)}
            </div>
            ${!ui.revealed ? `<p class="card-sub" style="margin-top:16px">${qtype === 'intro' ? '先在脑中尝试回忆中文意思，轻点卡片或下方按钮查看' : '回想它的词性与核心中文释义，轻点卡片翻面'}</p>` : ''}
          </div>
        `;
      } else if (qtype === 'ec') {
        bodyHtml = `
          <div class="word-hero">
            <div class="word-display">${U.esc(card.word)}</div>
            <div class="word-phon-row">
              ${card.phonetic ? `<span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}
              ${speakRow(false)}
            </div>
          </div>
          ${this.renderChoiceListHtml(ui, 'meaning')}
        `;
      } else if (qtype === 'ce') {
        bodyHtml = `
          <div class="prompt-meaning">
            ${card.pos ? `<span class="pos-tag">${U.esc(card.pos)}</span>` : ''}
            <span class="meaning-main">${U.esc(card.meaning || '（未填释义）')}</span>
          </div>
          ${this.renderChoiceListHtml(ui, 'word')}
        `;
      } else if (qtype === 'listen') {
        bodyHtml = `
          <div class="word-hero">
            ${
              ui.revealed
                ? `<div class="word-display">${U.esc(card.word)}</div>`
                : `<div class="word-phon-row" style="margin-top:4px">${speakRow(true)}</div>
                   <p class="card-sub" style="margin-top:10px">听发音，选出正确的中文释义</p>`
            }
            ${ui.revealed ? `<div class="word-phon-row">${card.phonetic ? `<span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}${speakRow(false)}</div>` : ''}
          </div>
          ${this.renderChoiceListHtml(ui, 'meaning')}
        `;
      } else if (qtype === 'spell' || qtype === 'dictation' || qtype === 'cloze') {
        bodyHtml = this.renderTypingBodyHtml(ui, speakRow);
      }

      let revealHtml = '';
      if (ui.revealed) {
        revealHtml = `
          <div class="reveal-panel">
            ${
              ui.banner
                ? `<div class="feedback-banner ${ui.banner.cls} ${ui.autoPending ? 'auto-bar-wrap' : ''}" id="fb-banner">
                     <span>${U.esc(ui.banner.text)}</span>
                     ${ui.autoPending ? `<button type="button" class="btn ghost sm" style="min-height:24px;padding:0 8px;font-size:12px;color:inherit" data-act="pause-auto">停下来看</button><div class="auto-bar-line" style="--auto-ms:850ms"></div>` : ''}
                   </div>`
                : ''
            }
            ${
              qtype !== 'ce' && qtype !== 'spell' && qtype !== 'cloze'
                ? `<div class="reveal-meaning">
                     ${card.pos ? `<span class="pos-tag">${U.esc(card.pos)}</span>` : ''}
                     <span>${U.esc(card.meaning || '（尚未填写释义，点击右上角可编辑）')}</span>
                   </div>`
                : `<div class="reveal-meaning" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                     <div>
                       <span style="font-family:var(--font-en);font-weight:800;font-size:20px">${U.esc(card.word)}</span>
                       ${card.phonetic ? ` <span class="phonetic-text">${U.esc(card.phonetic)}</span>` : ''}
                     </div>
                     ${speakRow(false)}
                   </div>
                   <div style="font-size:14.5px;color:var(--ink-2)">
                     ${card.pos ? `<span class="pos-tag">${U.esc(card.pos)}</span>` : ''}${U.esc(card.meaning || '')}
                   </div>`
            }
            ${
              card.example
                ? `<div class="example-box">
                     <div class="example-en">${this.highlightExample(card)} ${VT.tts.ok ? `<button type="button" class="speak-btn" style="padding:2px 7px;font-size:11px;margin-left:4px" data-act="speak-ex">🔊</button>` : ''}</div>
                     ${card.exampleCn ? `<div class="example-cn">${U.esc(card.exampleCn)}</div>` : ''}
                   </div>`
                : ''
            }
            ${card.note ? `<div class="note-box"><strong>助记</strong>${U.esc(card.note)}</div>` : ''}
            <div class="mem-meta-row">
              <span>${
                card.S > 0
                  ? `稳定度 ${U.fmtIvl(card.S)} · 难度 ${(card.D || 5).toFixed(1)}/10${ret != null ? ' · 提取率 ' + Math.round(ret * 100) + '%' : ''}`
                  : '新词首次编码'
              }</span>
              <div style="display:flex;gap:4px">
                <button type="button" class="btn ghost sm" style="min-height:28px;padding:0 8px" data-act="suspend-card" title="这个词太熟了，不再出现在复习计划中">斩词跳过</button>
                <button type="button" class="btn ghost sm" style="min-height:28px;padding:0 8px" data-act="edit-card">${card.note ? '编辑' : '+ 加助记'}</button>
              </div>
            </div>
          </div>
        `;
      }

      const dockHtml = this.renderStudyDockHtml(ui);

      root.innerHTML = `
        <div class="study-shell">
          <div class="study-bar">
            <button type="button" class="icon-btn" id="study-exit" title="返回仪表盘" aria-label="返回">←</button>
            <div class="study-counts" title="待学新词 / 会话巩固中 / 待复习">
              <span class="sc-new">新 ${counts.new}</span>
              <span style="color:var(--border-strong)">·</span>
              <span class="sc-learn">固 ${counts.learn}</span>
              <span style="color:var(--border-strong)">·</span>
              <span class="sc-review">复 ${counts.review}</span>
            </div>
            <div class="study-tools">
              <button type="button" class="mini-toggle ${this.settings.autoAdvance ? 'on' : ''}" id="study-auto-toggle" title="答对选择题/拼写后自动跳转下一题">连跳</button>
              <button type="button" class="icon-btn" id="study-undo" title="撤销上一题 (Z)" ${this.session.canUndo() ? '' : 'disabled'}>↩</button>
              <button type="button" class="icon-btn" id="study-edit" title="编辑此词 / 助记">✎</button>
            </div>
          </div>
          <div class="study-prog"><div class="study-prog-fill" style="width:${pct}%"></div></div>

          <div class="study-stage">
            <div class="study-card ${cardAnimCls}" id="study-card">
              <div class="study-card-meta">
                <div class="meta-left">
                  <span class="pill accent">${U.esc(Q.TYPE_LABEL[qtype] || qtype)}</span>
                  ${card.unit ? `<span class="pill">${U.esc(card.unit)}</span>` : ''}
                  ${card.leech ? `<span class="pill leech">顽固词</span>` : ''}
                  ${this.session.mode === 'cram' ? `<span class="pill">突击</span>` : ''}
                </div>
                ${stepHtml}
              </div>
              ${bodyHtml}
              ${revealHtml}
            </div>
          </div>

          <div class="study-dock">${dockHtml}</div>
        </div>
      `;

      // 绑定事件
      U.$('#study-exit', root).addEventListener('click', () => this.exitStudy());
      U.$('#study-undo', root).addEventListener('click', () => this.doUndo());
      U.$('#study-edit', root).addEventListener('click', () => {
        this.cancelAutoAdvance();
        this.openCardModal(card.id, true);
      });
      U.$('#study-auto-toggle', root).addEventListener('click', () => {
        this.settings.autoAdvance = !this.settings.autoAdvance;
        if (!this.settings.autoAdvance) this.cancelAutoAdvance();
        this.saveSettings();
        U.toast(this.settings.autoAdvance ? '已开启答对自动连跳' : '已关闭自动连跳（每题手动切换）', 'info', 1400);
        this.renderStudy();
      });

      const studyCardEl = U.$('#study-card', root);
      if (canTapCardToFlip) {
        studyCardEl.addEventListener('click', (e) => {
          if (e.target.closest('button, a, input, textarea')) return;
          this.revealFlip();
        });
      } else if (ui.autoPending) {
        studyCardEl.addEventListener('click', (e) => {
          if (e.target.closest('[data-act="speak"], [data-act="speak-ex"], [data-act="flip-accent"]')) {
            this.cancelAutoAdvance();
            return;
          }
          if (!e.target.closest('button, input')) this.cancelAutoAdvance();
        });
      }

      U.$$('[data-act="pause-auto"]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.cancelAutoAdvance(); }));
      U.$$('[data-act="speak"]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.speak(card.word, false); }));
      U.$$('[data-act="speak-slow"]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.speak(card.word, true); }));
      U.$$('[data-act="speak-ex"]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); this.cancelAutoAdvance(); this.speak(card.example, false); }));
      U.$$('[data-act="flip-accent"]', root).forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this.settings.accent = this.settings.accent === 'uk' ? 'us' : 'uk';
          this.saveSettings();
          this.speak(card.word, false);
          this.renderStudy();
        });
      });
      U.$$('[data-act="edit-card"]', root).forEach((b) => b.addEventListener('click', () => { this.cancelAutoAdvance(); this.openCardModal(card.id, true); }));
      U.$$('[data-act="suspend-card"]', root).forEach((b) => b.addEventListener('click', () => this.suspendCurrentCard()));

      U.$$('.choice-btn', root).forEach((b) => {
        b.addEventListener('click', () => this.handleChoice(parseInt(b.dataset.idx, 10)));
      });
      U.$$('.rate-btn', root).forEach((b) => {
        b.addEventListener('click', () => this.commitAnswer(parseInt(b.dataset.rate, 10)));
      });

      const revealBtn = U.$('#btn-reveal', root);
      if (revealBtn) revealBtn.addEventListener('click', () => this.revealFlip());
      const giveUpBtn = U.$('#btn-giveup', root);
      if (giveUpBtn) giveUpBtn.addEventListener('click', () => this.giveUpQuiz());
      const nextBtn = U.$('#btn-next-card', root);
      if (nextBtn) nextBtn.addEventListener('click', () => this.commitAnswer(ui.pendingRating || 3));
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
      if (hintBtn) {
        hintBtn.addEventListener('click', () => this.bumpSpellHint());
      }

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
            U.toast('跟拼正确！加深了拼写印象', 'ok', 1500);
            this.renderStudy();
          } else {
            sfx.play('wrong');
            U.toast('再核对一下字母顺序哦', 'warn', 1500);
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
            if (ui.revealed) {
              if (o.correct) cls = 'is-correct';
              else if (idx === ui.chosenIdx) cls = 'is-wrong';
              else cls = 'is-dim';
            }
            const label =
              mode === 'word'
                ? `<span class="choice-word">${U.esc(o.word)}</span>`
                : `<span>${o.pos ? `<span class="pos-tag">${U.esc(o.pos)}</span>` : ''}${U.esc(U.shortMeaning(o.meaning, 36))}</span>`;
            return `<button type="button" class="choice-btn ${cls}" data-idx="${idx}" ${ui.revealed ? 'disabled' : ''}>
              <span class="choice-key">${idx + 1}</span>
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
            <span class="meaning-main">${U.esc(card.meaning || '（未填释义）')}</span>
            ${card.phonetic ? `<div class="phonetic-text" style="margin-top:6px">${U.esc(card.phonetic)}</div>` : ''}
          </div>`;
      } else if (qtype === 'dictation') {
        promptHtml = `
          <div class="word-hero">
            <div class="word-phon-row">${speakRow(true)}</div>
            <p class="card-sub" style="margin-top:10px">${ui.hintLevel >= 1 ? U.esc((card.pos ? card.pos + ' ' : '') + U.shortMeaning(card.meaning, 32)) : '听发音拼写出完整单词（可点击提示看释义/首字母）'}</p>
          </div>`;
      } else if (qtype === 'cloze' && ui.cloze) {
        const c = ui.cloze;
        promptHtml = `
          <div class="cloze-sentence">
            ${U.esc(c.before)}<span class="cloze-blank">${ui.revealed ? U.esc(c.answer) : '&nbsp;&nbsp;&nbsp;&nbsp;'}</span>${U.esc(c.after)}
          </div>
          <div class="card-sub" style="text-align:center">
            ${card.exampleCn ? U.esc(card.exampleCn) + ' · ' : ''}${card.pos ? U.esc(card.pos) + ' ' : ''}${U.esc(U.shortMeaning(card.meaning, 24))}
          </div>`;
      }

      if (!ui.revealed) {
        const mask = ui.hintLevel > 0 ? this.makeHintMask(target, ui.hintLevel) : '';
        const hintLabel = ui.hintLevel === 0 ? '提示首字母' : ui.hintLevel === 1 ? '再多提示' : ui.hintLevel === 2 ? '更多字母' : '已全提示';
        return `
          ${promptHtml}
          <form class="spell-form" id="spell-form" autocomplete="off">
            <input
              type="text"
              id="spell-input"
              class="spell-input"
              placeholder="输入英文拼写（${nLetters} 字母）…"
              autocapitalize="off"
              autocorrect="off"
              autocomplete="off"
              spellcheck="false"
              enterkeyhint="done"
            />
            <div class="spell-hint-row">
              <span class="spell-mask">${U.esc(mask || (nLetters ? nLetters + ' 个字母' : ''))}</span>
              <button type="button" class="btn ghost sm" id="btn-spell-hint" ${ui.hintLevel >= 3 ? 'disabled' : ''}>${hintLabel}<span class="kbd desktop-kbd">Alt+H</span></button>
            </div>
          </form>
        `;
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
          ? '拼写完全正确！'
          : res.verdict === 'almost'
          ? '只差 1 个字母，非常接近了'
          : res.typed
          ? '拼写有误，红色下划线为漏拼或错拼位置'
          : '已查看正确答案';
      const vCls = res.verdict === 'correct' ? 'ok' : res.verdict === 'almost' ? 'almost' : 'wrong';

      const retypeHtml =
        res.verdict === 'wrong' && !ui.retypeDone
          ? `<form id="retype-form" style="display:flex;gap:8px;margin-top:8px" autocomplete="off">
               <input type="text" id="retype-input" class="input sm" placeholder="跟拼一遍加深记忆（可选）" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" />
               <button type="submit" class="btn soft sm">校验</button>
             </form>`
          : ui.retypeDone
          ? `<div class="card-sub" style="color:var(--c-good);text-align:center;margin-top:6px">✓ 已完成跟拼巩固</div>`
          : '';

      return `
        ${promptHtml}
        <div class="diff-box">
          <div class="diff-verdict ${vCls}">${verdictText}</div>
          <div class="diff-target">${charsHtml}</div>
          ${res.typed && res.verdict !== 'correct' ? `<div class="diff-typed">你的输入：${U.esc(res.typed)}</div>` : ''}
          ${retypeHtml}
        </div>
      `;
    },

    renderStudyDockHtml(ui) {
      const qtype = ui.qtype;
      const it = ui.item;
      if (qtype === 'intro' || qtype === 'flip') {
        if (!ui.revealed) {
          return `<button type="button" class="btn primary lg block" id="btn-reveal">${qtype === 'intro' ? '查看释义并自评' : '显示答案'}<span class="kbd desktop-kbd" style="color:#fff;border-color:rgba(255,255,255,0.35);background:rgba(255,255,255,0.12)">Space</span></button>`;
        }
        if (it.kind === 'intro') {
          return `
            <div class="rate-grid">
              <button type="button" class="rate-btn r1" data-rate="1"><strong>不认识</strong><span>3步巩固</span></button>
              <button type="button" class="rate-btn r2" data-rate="2"><strong>有印象</strong><span>2步巩固</span></button>
              <button type="button" class="rate-btn r3" data-rate="3"><strong>认识</strong><span>拼写验证</span></button>
              <button type="button" class="rate-btn r4" data-rate="4"><strong>太熟了</strong><span>直接排期</span></button>
            </div>`;
        }
        const prev = this.session.preview() || {};
        return `
          <div class="rate-grid">
            <button type="button" class="rate-btn r1" data-rate="1"><strong>重来</strong><span>${U.esc(prev[1] || '重学')}</span></button>
            <button type="button" class="rate-btn r2" data-rate="2"><strong>困难</strong><span>${U.esc(prev[2] || '')}</span></button>
            <button type="button" class="rate-btn r3" data-rate="3"><strong>良好</strong><span>${U.esc(prev[3] || '')}</span></button>
            <button type="button" class="rate-btn r4" data-rate="4"><strong>简单</strong><span>${U.esc(prev[4] || '')}</span></button>
          </div>`;
      }

      if (qtype === 'ec' || qtype === 'ce' || qtype === 'listen') {
        if (!ui.revealed) {
          return `<button type="button" class="btn ghost block" id="btn-giveup">完全没印象，直接看答案</button>`;
        }
        if (ui.pendingRating === 1) {
          return `<button type="button" class="btn primary lg block" id="btn-next-card">继续下一题（稍后重练）→</button>`;
        }
        return `
          <div class="dock-row">
            <button type="button" class="btn" id="btn-mark-hard" style="flex:0 0 34%">有点勉强</button>
            <button type="button" class="btn primary lg" id="btn-next-card">继续下一题 →</button>
          </div>`;
      }

      if (!ui.revealed) {
        return `
          <div class="dock-row">
            <button type="button" class="btn ghost" id="btn-giveup" style="flex:0 0 34%">看答案</button>
            <button type="submit" form="spell-form" class="btn primary lg">检查拼写</button>
          </div>`;
      }
      if (ui.spellResult && ui.spellResult.verdict === 'almost') {
        return `
          <div class="dock-row">
            <button type="button" class="btn" id="btn-retry-spell">重新拼写</button>
            <button type="button" class="btn primary lg" id="btn-next-card">记作困难继续 →</button>
          </div>`;
      }
      if (ui.pendingRating === 1) {
        return `<button type="button" class="btn primary lg block" id="btn-next-card">继续下一题（稍后强化）→</button>`;
      }
      return `
        <div class="dock-row">
          <button type="button" class="btn" id="btn-mark-hard" style="flex:0 0 34%">有点勉强</button>
          <button type="button" class="btn primary lg" id="btn-next-card">继续下一题 →</button>
        </div>`;
    },

    revealFlip() {
      if (!this.studyUI || this.studyUI.revealed) return;
      this.studyUI.revealed = true;
      this.renderStudy();
    },

    handleChoice(idx) {
      const ui = this.studyUI;
      if (!ui || ui.revealed || !ui.options || !ui.options[idx]) return;
      ui.chosenIdx = idx;
      ui.revealed = true;
      const picked = ui.options[idx];
      if (picked.correct) {
        ui.pendingRating = 3;
        ui.banner = { cls: 'good', text: this.settings.autoAdvance ? '回答正确！即将自动下一题…' : '回答正确！提取成功，记忆轨迹已强化' };
        sfx.play('ok');
        if (this.settings.autoAdvance) this.scheduleAutoAdvance(3, 850);
      } else {
        ui.pendingRating = 1;
        ui.justWrong = true;
        ui.banner = { cls: 'again', text: '答错了，没关系——系统将在几张卡片后再次强化它' };
        sfx.play('wrong');
      }
      if (this.settings.autoSpeak || ui.qtype === 'ce') this.speak(ui.card.word);
      this.renderStudy();
    },

    handleSpellSubmit(val) {
      const ui = this.studyUI;
      if (!ui || ui.revealed) return;
      const target = ui.cloze ? ui.cloze.answer : ui.card.word;
      const extra = ui.cloze ? [ui.card.word] : null;
      const chk = Q.checkSpelling(val, target, extra);
      if (chk.verdict === 'empty') {
        return U.toast('请先输入单词，或点击「看答案」', 'info', 1600);
      }
      ui.spellResult = chk;
      ui.revealed = true;
      if (chk.verdict === 'correct') {
        const rating = ui.hintLevel >= 2 ? 2 : 3;
        ui.pendingRating = rating;
        sfx.play('ok');
        ui.banner = {
          cls: rating === 2 ? 'hard' : 'good',
          text:
            rating === 2
              ? '借助提示拼对，记作「困难」巩固'
              : this.settings.autoAdvance
              ? '拼写完全正确！即将自动下一题…'
              : '主动拼写正确！生成效应显著提升记忆保持率',
        };
        if (rating === 3 && this.settings.autoAdvance) this.scheduleAutoAdvance(3, 850);
      } else if (chk.verdict === 'almost') {
        ui.pendingRating = 2;
        ui.justWrong = true;
        sfx.play('wrong');
        ui.banner = { cls: 'hard', text: '仅差 1 个字母！可以重新拼写一次或记作「困难」继续' };
      } else {
        ui.pendingRating = 1;
        ui.justWrong = true;
        sfx.play('wrong');
        ui.banner = { cls: 'again', text: '拼写有误，已自动加入稍后脚手架复习' };
      }
      if (this.settings.autoSpeak) this.speak(ui.card.word);
      this.renderStudy();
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
      ui.banner = { cls: 'again', text: '已记录为需重练，稍后将再次出现帮你牢固记住' };
      if (this.settings.autoSpeak) this.speak(ui.card.word);
      this.renderStudy();
    },

    commitAnswer(rating) {
      this.cancelAutoAdvance(true);
      if (!this.session || !this.studyUI || !this.studyUI.item) return;
      const ms = Date.now() - (this.studyUI.item.shownAt || Date.now());
      const res = this.session.answer({ rating, ms });
      if (res) {
        if (res.leech) {
          U.toast('「' + res.card.word + '」遗忘次数较多，已标记为顽固词，建议添加助记', 'warn', 3200);
        } else if (res.graduated && res.interval != null) {
          U.toast('✓ ' + res.card.word + ' 已排期 · ' + U.fmtIvl(res.interval) + '后复习', 'ok', 1500);
        }
      }
      this.prepareNextCard();
    },

    doUndo() {
      this.cancelAutoAdvance(true);
      if (!this.session || !this.session.canUndo()) return;
      const prev = this.session.undo();
      if (prev) {
        U.toast('已撤销上一题', 'info', 1200);
        this.prepareNextCard(prev);
      }
    },

    renderStudySummary(root) {
      const st = this.session.stats;
      const acc = st.answers ? Math.round((st.correct / st.answers) * 100) : 100;
      const mistakes = st.mistakes.map((id) => this.cards.get(id)).filter(Boolean);
      root.innerHTML = `
        <div class="study-shell">
          <div class="study-bar">
            <button type="button" class="icon-btn" id="sum-back">←</button>
            <strong style="font-size:15px">本轮学习完成</strong>
            <span style="width:36px"></span>
          </div>
          <div class="study-stage">
            <div class="study-card anim-in">
              <div class="empty-state" style="padding:12px 0 4px">
                <div class="empty-icon" style="background:var(--c-good-bg);color:var(--c-good)">✓</div>
                <h2 class="empty-title">${this.session.mode === 'cram' ? '突击练习已完成！' : '今日这一轮圆满完成！'}</h2>
                <p class="card-sub">每次主动提取都在加厚突触连接，按计划复习即可长久不忘。</p>
              </div>
              <div class="summary-grid">
                <div class="summary-kpi"><strong>${st.answers}</strong><span>总作答次数</span></div>
                <div class="summary-kpi"><strong>${acc}%</strong><span>提取正确率</span></div>
                <div class="summary-kpi"><strong>${st.newCount} / ${st.reviewCount}</strong><span>新学 / 复习</span></div>
                <div class="summary-kpi"><strong>${U.fmtDuration(st.ms)}</strong><span>专注用时</span></div>
              </div>
              ${
                mistakes.length
                  ? `<div>
                       <div class="card-title-row" style="margin-bottom:8px">
                         <h4 class="card-title" style="font-size:14px">本轮答错词（${mistakes.length}）</h4>
                         <button type="button" class="btn soft sm" id="sum-drill-mistakes">再强化一遍</button>
                       </div>
                       <div class="word-list">
                         ${mistakes
                           .map(
                             (c) => `<div class="word-row" data-cid="${U.esc(c.id)}">
                               <div class="wr-main">
                                 <div class="wr-top"><span class="wr-word">${U.esc(c.word)}</span><span class="wr-phon">${U.esc(c.phonetic)}</span></div>
                                 <div class="wr-meaning">${U.esc((c.pos ? c.pos + ' ' : '') + c.meaning)}</div>
                               </div>
                             </div>`
                           )
                           .join('')}
                       </div>
                     </div>`
                  : ''
              }
              <div class="dock-row" style="margin-top:8px">
                <button type="button" class="btn primary lg" id="sum-home">返回今日学习</button>
              </div>
            </div>
          </div>
        </div>
      `;
      U.$('#sum-back', root).addEventListener('click', () => this.exitStudy());
      U.$('#sum-home', root).addEventListener('click', () => this.exitStudy());
      const drill = U.$('#sum-drill-mistakes', root);
      if (drill) {
        drill.addEventListener('click', () => {
          this.startCram(mistakes.map((c) => c.id), 'mix', '本轮错词再强化');
        });
      }
      U.$$('.word-row[data-cid]', root).forEach((r) => {
        r.addEventListener('click', () => this.openCardModal(r.dataset.cid, false));
      });
    },

    onKeyDown(e) {
      if (!this.session || !this.studyUI || this.studyUI.done) return;
      if (U.$('#modal-root .modal-wrap')) return;
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      const ui = this.studyUI;

      // 拼写输入框中也支持 Alt+H 触发提示
      if (e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        this.bumpSpellHint();
        return;
      }
      if (typing) return;

      if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        this.bumpSpellHint();
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        this.speak(ui.card.word);
        return;
      }
      if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this.doUndo();
        return;
      }
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (!ui.revealed && (ui.qtype === 'intro' || ui.qtype === 'flip')) {
          this.revealFlip();
        } else if (ui.revealed && ui.pendingRating != null) {
          this.commitAnswer(ui.pendingRating);
        }
        return;
      }
      if (/^[1-4]$/.test(e.key)) {
        const n = parseInt(e.key, 10);
        if (!ui.revealed && (ui.qtype === 'ec' || ui.qtype === 'ce' || ui.qtype === 'listen')) {
          e.preventDefault();
          this.handleChoice(n - 1);
        } else if (ui.revealed && (ui.qtype === 'intro' || ui.qtype === 'flip')) {
          e.preventDefault();
          this.commitAnswer(n);
        }
      }
    },

    /* ========================================================================
       视图 2：词书与词库管理（支持中文输入法零抖动搜索）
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
          const hay = (c.word + ' ' + c.meaning + ' ' + c.unit + ' ' + c.note).toLowerCase();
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
        cramBtn.textContent = `突击这 ${Math.min(filtered.length, 40)} 词`;
      }

      if (!shown.length) {
        box.innerHTML = `<div class="empty-state" style="padding:24px 0"><p class="card-sub">当前筛选条件下没有匹配的单词。</p></div>`;
        return;
      }

      box.innerHTML =
        `<div class="word-list">` +
        shown
          .map((c) => {
            const pillCls = c.leech ? 'leech' : c.state === 'new' ? 'new' : c.state === 'review' ? 'review' : 'learn';
            const pillTxt =
              c.suspended
                ? '已暂停'
                : c.state === 'new'
                ? '未学'
                : c.state === 'review'
                ? (c.S >= 21 ? '已掌握 · ' : '') + U.fmtDue(c.dueDay, today)
                : '巩固中';
            return `
              <div class="word-row ${c.suspended ? 'is-suspended' : ''}" data-cid="${U.esc(c.id)}">
                <div class="wr-main">
                  <div class="wr-top">
                    <span class="wr-word">${U.esc(c.word)}</span>
                    ${c.phonetic ? `<span class="wr-phon">${U.esc(c.phonetic)}</span>` : ''}
                  </div>
                  <div class="wr-meaning">${c.pos ? `<span class="pos-tag">${U.esc(c.pos)}</span>` : ''}${U.esc(c.meaning || '（无释义）')}</div>
                  <div class="wr-tags">
                    ${c.unit ? `<span class="pill">${U.esc(c.unit)}</span>` : ''}
                    ${c.leech ? `<span class="pill leech">顽固词</span>` : ''}
                    ${c.note ? `<span class="pill">有助记</span>` : ''}
                  </div>
                </div>
                <div class="wr-right">
                  <span class="pill ${pillCls}">${U.esc(pillTxt)}</span>
                  ${VT.tts.ok ? `<button type="button" class="speak-btn" style="padding:3px 8px;font-size:11.5px" data-say="${U.esc(c.word)}">🔊</button>` : ''}
                </div>
              </div>`;
          })
          .join('') +
        `</div>` +
        (filtered.length > shown.length
          ? `<button type="button" class="btn soft block" style="margin-top:12px" id="btn-more-words">加载更多（剩余 ${filtered.length - shown.length} 词）</button>`
          : '');

      const moreBtn = U.$('#btn-more-words', box);
      if (moreBtn) {
        moreBtn.addEventListener('click', () => {
          this.browse.limit += 80;
          this.renderWordListOnly();
        });
      }
      U.$$('[data-say]', box).forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this.speak(b.dataset.say);
        });
      });
      U.$$('.word-row[data-cid]', box).forEach((row) => {
        row.addEventListener('click', () => this.openCardModal(row.dataset.cid, false));
      });
    },

    renderDecks() {
      const root = U.$('#view-decks');
      const decks = Array.from(this.decks.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const today = this.today();
      const scnt = this.sampleCount();

      if (!decks.length) {
        root.innerHTML = `
          <div class="card empty-state">
            <div class="empty-icon">书</div>
            <h2 class="empty-title">还没有任何词书</h2>
            <p class="empty-desc">上传你的大学英语单词表，或者新建空白词书手动录入。</p>
            <div class="empty-actions">
              <button type="button" class="btn primary" id="d-go-import">去上传词表</button>
              <button type="button" class="btn soft" id="d-load-sample">加载示例词表（${scnt}词）</button>
              <button type="button" class="btn" id="d-new-empty">新建空白词书</button>
            </div>
          </div>`;
        U.$('#d-go-import', root).addEventListener('click', () => this.setTab('import'));
        U.$('#d-load-sample', root).addEventListener('click', () => this.loadSampleDeck());
        U.$('#d-new-empty', root).addEventListener('click', () => this.createEmptyDeck());
        return;
      }

      if (this.browse.deckId !== 'all' && !this.decks.has(this.browse.deckId)) {
        this.browse.deckId = 'all';
      }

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
                  <div class="deck-meta">共 ${list.length} 词 · ${due ? due + ' 待复习' : '暂无到期'}</div>
                </div>
                <div class="deck-actions">
                  <button type="button" class="icon-btn" data-dact="rename" data-id="${U.esc(d.id)}" title="重命名">✎</button>
                  <button type="button" class="icon-btn" data-dact="export" data-id="${U.esc(d.id)}" title="导出 CSV">↓</button>
                  <button type="button" class="icon-btn" data-dact="del" data-id="${U.esc(d.id)}" title="删除词书">✕</button>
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
                <button type="button" class="btn soft sm" style="min-height:30px;font-size:12.5px" data-dact="study" data-id="${U.esc(d.id)}">开始学习</button>
              </div>
            </div>`;
        })
        .join('');

      const scopeCards = this.cardsInScope(this.browse.deckId, '');
      const units = Array.from(new Set(scopeCards.map((c) => c.unit).filter(Boolean)));
      if (this.browse.unit && !units.includes(this.browse.unit)) this.browse.unit = '';

      root.innerHTML = `
        <div class="card-title-row">
          <h2 class="card-title" style="font-size:17px">我的词书（${decks.length}）</h2>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn sm" id="btn-new-deck">+ 新建词书</button>
            <button type="button" class="btn primary sm" id="btn-to-import">上传词表</button>
          </div>
        </div>

        <div class="deck-grid">${deckCardsHtml}</div>

        <div class="card">
          <div class="card-title-row" style="flex-wrap:wrap">
            <div>
              <h3 class="card-title">${this.browse.deckId === 'all' ? '全部词条' : U.esc(this.decks.get(this.browse.deckId).name)}（<span id="deck-filtered-count">0</span>）</h3>
              ${this.browse.deckId !== 'all' ? `<button type="button" class="btn ghost sm" id="btn-show-all-decks" style="padding:0;min-height:24px;font-size:12px">查看全部词书</button>` : ''}
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn soft sm" id="btn-add-word">+ 录一词</button>
              <button type="button" class="btn sm" id="btn-cram-filtered">突击当前词</button>
            </div>
          </div>

          <div class="filter-bar">
            <input type="search" class="input sm" id="word-search" placeholder="搜索单词、释义、单元或助记…" value="${U.esc(this.browse.query)}" />
            <select class="select sm" id="word-status" style="width:auto;min-width:120px">
              <option value="all" ${this.browse.status === 'all' ? 'selected' : ''}>全部状态</option>
              <option value="due" ${this.browse.status === 'due' ? 'selected' : ''}>今日到期</option>
              <option value="new" ${this.browse.status === 'new' ? 'selected' : ''}>未学</option>
              <option value="learning" ${this.browse.status === 'learning' ? 'selected' : ''}>巩固中</option>
              <option value="review" ${this.browse.status === 'review' ? 'selected' : ''}>复习中</option>
              <option value="mastered" ${this.browse.status === 'mastered' ? 'selected' : ''}>长期掌握</option>
              <option value="leech" ${this.browse.status === 'leech' ? 'selected' : ''}>顽固词</option>
              <option value="suspended" ${this.browse.status === 'suspended' ? 'selected' : ''}>已暂停</option>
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
        </div>
      `;

      this.renderWordListOnly();

      U.$('#btn-new-deck', root).addEventListener('click', () => this.createEmptyDeck());
      U.$('#btn-to-import', root).addEventListener('click', () => this.setTab('import'));
      const showAll = U.$('#btn-show-all-decks', root);
      if (showAll) {
        showAll.addEventListener('click', () => {
          this.browse.deckId = 'all';
          this.browse.unit = '';
          this.browse.limit = 60;
          this.renderDecks();
        });
      }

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
      const runFilter = U.debounce(() => {
        this.browse.query = searchInp.value;
        this.browse.limit = 60;
        this.renderWordListOnly();
      }, 140);
      searchInp.addEventListener('compositionstart', () => { composing = true; });
      searchInp.addEventListener('compositionend', () => { composing = false; runFilter(); });
      searchInp.addEventListener('input', () => { if (!composing) runFilter(); });

      U.$('#word-status', root).addEventListener('change', (e) => {
        this.browse.status = e.target.value;
        this.browse.limit = 60;
        this.renderWordListOnly();
      });

      U.$$('#unit-chips .chip', root).forEach((ch) => {
        ch.addEventListener('click', () => {
          this.browse.unit = ch.dataset.u;
          this.browse.limit = 60;
          U.$$('#unit-chips .chip', root).forEach((x) => x.classList.toggle('active', x.dataset.u === this.browse.unit));
          this.renderWordListOnly();
        });
      });

      U.$('#btn-add-word', root).addEventListener('click', () => {
        const targetDeckId = this.browse.deckId !== 'all' ? this.browse.deckId : decks[0].id;
        this.openAddWordModal(targetDeckId);
      });

      U.$('#btn-cram-filtered', root).addEventListener('click', () => {
        const filtered = this.getFilteredBrowseCards();
        if (!filtered.length) return;
        const ids = U.shuffle(filtered).slice(0, 40).map((c) => c.id);
        this.startCram(ids, 'mix', '筛选词条突击');
      });
    },

    createEmptyDeck() {
      U.modal({
        title: '新建空白词书',
        body: `<div class="field"><label>词书名称</label><input type="text" class="input" id="new-deck-name" placeholder="例如：大学英语精读 Book 2" /></div>`,
        onOpen: (m) => setTimeout(() => U.$('#new-deck-name', m).focus(), 50),
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '创建',
            cls: 'primary',
            onClick: (m) => {
              const v = U.$('#new-deck-name', m).value.trim();
              if (!v) { U.toast('请输入词书名称', 'warn'); return false; }
              const deck = { id: U.uid(), name: v, createdAt: Date.now() };
              this.decks.set(deck.id, deck);
              this.browse.deckId = deck.id;
              this.settings.activeDeckId = deck.id;
              this.settings.activeUnit = '';
              Promise.all([VT.db.put('decks', deck), this.saveSettings()]).then(() => {
                U.toast('已创建词书「' + v + '」', 'ok');
                this.render();
              });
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
        title: '重命名词书',
        body: `<div class="field"><label>词书名称</label><input type="text" class="input" id="rn-name" value="${U.esc(deck.name)}" /></div>`,
        onOpen: (m) => setTimeout(() => U.$('#rn-name', m).select(), 40),
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '保存',
            cls: 'primary',
            onClick: (m) => {
              const v = U.$('#rn-name', m).value.trim();
              if (!v) { U.toast('名称不能为空', 'warn'); return false; }
              deck.name = v;
              VT.db.put('decks', deck).then(() => {
                U.toast('已更新词书名称', 'ok');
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
      const ok = await U.confirm(`确定删除词书「${deck.name}」及其中的 ${cards.length} 个单词与复习记录吗？此操作不可撤销。`, {
        title: '删除词书',
        okText: '确认删除',
        danger: true,
      });
      if (!ok) return;
      const ids = cards.map((c) => c.id);
      const idSet = new Set(ids);
      ids.forEach((cid) => this.cards.delete(cid));
      this.decks.delete(id);
      this.logs = this.logs.filter((l) => !idSet.has(l.cardId));
      if (this.settings.activeDeckId === id) { this.settings.activeDeckId = 'all'; this.settings.activeUnit = ''; }
      if (this.browse.deckId === id) this.browse.deckId = 'all';
      await Promise.all([
        VT.db.del('decks', id),
        VT.db.delMany('cards', ids),
        VT.db.delLogsForCards(idSet),
        this.saveSettings(),
      ]);
      U.toast('已删除词书', 'info');
      this.render();
    },

    exportDeckCSV(id) {
      const deck = this.decks.get(id);
      if (!deck) return;
      const cards = this.cardsInScope(id, '');
      const csvCell = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
      const header = ['word', 'phonetic', 'pos', 'meaning', 'example', 'exampleCn', 'unit', 'note'].join(',');
      const rows = cards.map((c) =>
        [c.word, c.phonetic, c.pos, c.meaning, c.example, c.exampleCn, c.unit, c.note].map(csvCell).join(',')
      );
      U.download(deck.name + '.csv', '\uFEFF' + [header].concat(rows).join('\r\n'), 'text/csv;charset=utf-8');
      U.toast('已导出 CSV（' + cards.length + ' 词）', 'ok');
    },

    openAddWordModal(deckId) {
      const decks = Array.from(this.decks.values());
      U.modal({
        title: '手动添加单词',
        body: `
          <div class="field">
            <label>所属词书</label>
            <select class="select" id="aw-deck">
              ${decks.map((d) => `<option value="${U.esc(d.id)}" ${d.id === deckId ? 'selected' : ''}>${U.esc(d.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field-row">
            <div class="field"><label>英文单词 / 短语 *</label><input type="text" class="input" id="aw-word" placeholder="如：accomplish" /></div>
            <div class="field"><label>音标（留空可自动补全）</label><input type="text" class="input" id="aw-phon" placeholder="如：/əˈkʌmplɪʃ/" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label>词性</label><input type="text" class="input" id="aw-pos" placeholder="如：v." /></div>
            <div class="field"><label>所属单元</label><input type="text" class="input" id="aw-unit" placeholder="如：Unit 1" /></div>
          </div>
          <div class="field"><label>中文释义（留空可尝试四六级词库补全）</label><input type="text" class="input" id="aw-mean" placeholder="如：完成；实现" /></div>
          <div class="field"><label>英文例句（可选）</label><input type="text" class="input" id="aw-ex" /></div>
          <div class="field"><label>例句中文（可选）</label><input type="text" class="input" id="aw-excn" /></div>
          <div class="field"><label>个人助记 / 词根笔记（可选）</label><textarea class="textarea" rows="2" id="aw-note"></textarea></div>
        `,
        onOpen: (m) => setTimeout(() => U.$('#aw-word', m).focus(), 50),
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '添加',
            cls: 'primary',
            onClick: (m) => {
              const word = U.$('#aw-word', m).value.trim();
              if (!word) { U.toast('请输入英文单词', 'warn'); return false; }
              const entry = {
                word,
                phonetic: U.$('#aw-phon', m).value.trim(),
                pos: U.$('#aw-pos', m).value.trim(),
                meaning: U.$('#aw-mean', m).value.trim(),
                example: U.$('#aw-ex', m).value.trim(),
                exampleCn: U.$('#aw-excn', m).value.trim(),
                unit: U.$('#aw-unit', m).value.trim(),
                note: U.$('#aw-note', m).value.trim(),
              };
              const targetId = U.$('#aw-deck', m).value;
              VT.parser.autofill([entry]).then(() => {
                const c = this.createCardObj(targetId, entry, 0);
                this.cards.set(c.id, c);
                return this.saveCard(c);
              }).then(() => {
                U.toast('已添加「' + word + '」', 'ok');
                this.render();
              });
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
      const stateMap = { new: '未学', learning: '新词巩固中', review: '间隔复习中', relearning: '遗忘重学中' };

      U.modal({
        title: card.word,
        wide: true,
        body: `
          <div class="card" style="background:var(--bg-subtle);padding:12px;margin-bottom:14px">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:13px">
              <span>状态：<strong>${stateMap[card.state] || card.state}</strong>${card.suspended ? '（已暂停）' : ''}</span>
              <span>复习 ${card.reps || 0} 次 · 遗忘 ${card.lapses || 0} 次</span>
            </div>
            <div style="font-size:12.5px;color:var(--ink-2);margin-top:6px">
              ${
                card.S > 0
                  ? `FSRS 稳定度 S = <strong>${U.fmtIvl(card.S)}</strong> · 难度 D = <strong>${(card.D || 5).toFixed(1)}</strong> · 当前提取率 R ≈ <strong>${Math.round((ret || 0) * 100)}%</strong> · 下次复习：${card.dueDay != null ? U.fmtDue(card.dueDay, today) : '今天'}`
                  : '尚未开始记忆排期'
              }
            </div>
          </div>
          <div class="field-row">
            <div class="field"><label>单词 / 短语</label><input type="text" class="input sm" id="ec-word" value="${U.esc(card.word)}" /></div>
            <div class="field"><label>音标</label><input type="text" class="input sm" id="ec-phon" value="${U.esc(card.phonetic)}" /></div>
          </div>
          <div class="field-row">
            <div class="field"><label>词性</label><input type="text" class="input sm" id="ec-pos" value="${U.esc(card.pos)}" /></div>
            <div class="field"><label>单元</label><input type="text" class="input sm" id="ec-unit" value="${U.esc(card.unit)}" /></div>
          </div>
          <div class="field"><label>中文释义</label><input type="text" class="input sm" id="ec-mean" value="${U.esc(card.meaning)}" /></div>
          <div class="field"><label>英文例句</label><input type="text" class="input sm" id="ec-ex" value="${U.esc(card.example)}" /></div>
          <div class="field"><label>例句中文</label><input type="text" class="input sm" id="ec-excn" value="${U.esc(card.exampleCn)}" /></div>
          <div class="field"><label>个人助记 / 词根联想（顽固词强烈建议填写）</label><textarea class="textarea" rows="2" id="ec-note" placeholder="如：ac(去)+complish(填满) → 完成">${U.esc(card.note)}</textarea></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
            <button type="button" class="btn sm" id="ec-toggle-sus">${card.suspended ? '恢复学习' : '暂停/斩掉此词'}</button>
            <button type="button" class="btn sm" id="ec-reset-mem">重置记忆进度</button>
            ${!fromStudy ? `<button type="button" class="btn danger sm" id="ec-del">删除单词</button>` : ''}
          </div>
        `,
        onOpen: (m, close) => {
          U.$('#ec-toggle-sus', m).addEventListener('click', () => {
            card.suspended = !card.suspended;
            this.saveCard(card).then(() => {
              U.toast(card.suspended ? '已暂停此词' : '已恢复学习', 'info');
              close();
              this.render();
            });
          });
          U.$('#ec-reset-mem', m).addEventListener('click', () => {
            Object.assign(card, { state: 'new', S: 0, D: 0, ivl: 0, dueDay: null, last: null, reps: 0, lapses: 0, leech: false, pendingSteps: null });
            this.saveCard(card).then(() => {
              U.toast('已重置为未学状态', 'info');
              close();
              this.render();
            });
          });
          const delBtn = U.$('#ec-del', m);
          if (delBtn) {
            delBtn.addEventListener('click', async () => {
              const ok = await U.confirm('确定删除单词「' + card.word + '」吗？', { danger: true, okText: '删除' });
              if (!ok) return;
              this.cards.delete(card.id);
              await Promise.all([VT.db.del('cards', card.id), VT.db.delLogsForCards(new Set([card.id]))]);
              this.logs = this.logs.filter((l) => l.cardId !== card.id);
              U.toast('已删除', 'info');
              close();
              this.render();
            });
          }
        },
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '保存修改',
            cls: 'primary',
            onClick: (m) => {
              const w = U.$('#ec-word', m).value.trim();
              if (!w) { U.toast('单词不能为空', 'warn'); return false; }
              card.word = w;
              card.phonetic = U.$('#ec-phon', m).value.trim();
              card.pos = U.$('#ec-pos', m).value.trim();
              card.unit = U.$('#ec-unit', m).value.trim();
              card.meaning = U.$('#ec-mean', m).value.trim();
              card.example = U.$('#ec-ex', m).value.trim();
              card.exampleCn = U.$('#ec-excn', m).value.trim();
              card.note = U.$('#ec-note', m).value.trim();
              this.saveCard(card).then(() => {
                U.toast('卡片已保存', 'ok', 1400);
                this.render();
              });
              return true;
            },
          },
        ],
      });
    },

    /* ========================================================================
       视图 3：手动上传词表（支持多文件批量上传、缺义筛查与自动分组）
       ======================================================================== */
    renderImport() {
      const root = U.$('#view-import');
      const imp = this.imp;
      const decks = Array.from(this.decks.values());
      const scnt = this.sampleCount();
      const unitsFound = Array.from(new Set(imp.entries.map((e) => e.unit).filter(Boolean)));
      const missingCount = imp.entries.filter((e) => !e.meaning).length;
      const autoCount = imp.entries.filter((e) => e.autofilled).length;

      const indexedEntries = imp.entries
        .map((e, idx) => ({ e, idx }))
        .filter(({ e }) => {
          if (imp.filter === 'missing') return !e.meaning;
          if (imp.filter === 'autofilled') return !!e.autofilled;
          return true;
        });

      root.innerHTML = `
        <div class="card">
          <div class="card-title-row">
            <div>
              <h2 class="card-title" style="font-size:17px">上传大学英语单词表</h2>
              <div class="card-sub">本地解析，支持一次选中多个单元文件，数据仅存于你的设备</div>
            </div>
          </div>

          <div class="seg-tabs">
            <button type="button" class="seg-btn ${imp.mode === 'file' ? 'active' : ''}" data-imode="file">上传文件（可多选）</button>
            <button type="button" class="seg-btn ${imp.mode === 'paste' ? 'active' : ''}" data-imode="paste">直接粘贴文本</button>
          </div>

          ${
            imp.mode === 'file'
              ? `<div class="dropzone" id="imp-dropzone" tabindex="0" role="button">
                   <input type="file" id="imp-file" accept=".txt,.csv,.tsv,.md,.xlsx,.docx,.pdf" multiple hidden />
                   <div class="dropzone-title">${imp.busy ? U.esc(imp.busyText || '正在解析文件…') : '点击选择单词表文件，或直接拖放到此处'}</div>
                   <div class="dropzone-sub">支持同时多选 Unit1 / Unit2 等文件自动按文件名分单元；本页面按 Ctrl+V 也可直接粘贴文本</div>
                   <button type="button" class="btn primary" id="imp-pick-btn" ${imp.busy ? 'disabled' : ''}>选择文件</button>
                   <div class="format-badges">
                     <span class="format-badge">.xlsx Excel</span>
                     <span class="format-badge">.docx Word</span>
                     <span class="format-badge">.pdf 文字版</span>
                     <span class="format-badge">.csv / .tsv</span>
                     <span class="format-badge">.txt / .md</span>
                   </div>
                 </div>`
              : `<div>
                   <textarea class="textarea" rows="8" id="imp-paste" placeholder="直接粘贴大学英语单词表（微信/PDF/教材电子版/Excel 均可），支持以下任意格式：\nUnit 1\nabandon /əˈbændən/ v. 放弃；抛弃\n1. ability n. 能力；才能\naccomplish  完成；实现\n甚至只粘贴纯英文单词列表，系统将自动用内置四六级词库补全音标与释义！">${U.esc(imp.pasteText)}</textarea>
                   <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap">
                     <button type="button" class="btn ghost sm" id="imp-fill-demo">填入格式示例</button>
                     <button type="button" class="btn primary" id="imp-parse-paste" ${imp.busy ? 'disabled' : ''}>智能解析词表</button>
                   </div>
                 </div>`
          }

          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">
            <button type="button" class="btn soft sm" id="imp-sample">一键加载大学英语示例（${scnt}词）</button>
            <button type="button" class="btn ghost sm" id="imp-dl-csv">下载 CSV 模板</button>
            <button type="button" class="btn ghost sm" id="imp-dl-txt">下载 TXT 模板</button>
          </div>
        </div>

        ${
          imp.entries.length
            ? `<div class="card" id="imp-preview-card">
                 <div class="card-title-row" style="flex-wrap:wrap">
                   <div>
                     <h3 class="card-title">解析预览（共 ${imp.entries.length} 词）</h3>
                     <div class="wr-tags" style="margin-top:4px">
                       ${imp.dup ? `<span class="pill">合并去重 ${imp.dup}</span>` : ''}
                       ${imp.autofilled ? `<span class="pill review">自动补全 ${imp.autofilled} 词</span>` : ''}
                       ${unitsFound.length ? `<span class="pill accent">识别 ${unitsFound.length} 个单元</span>` : ''}
                       ${imp.skipped.length ? `<button type="button" class="pill learn" id="imp-show-skipped" style="border:none;cursor:pointer">跳过 ${imp.skipped.length} 行（核对）</button>` : ''}
                     </div>
                   </div>
                   <div style="display:flex;gap:6px;flex-wrap:wrap">
                     ${imp.entries.length >= 20 ? `<button type="button" class="btn soft sm" id="imp-auto-chunk" title="把没有分单元的长词表按每 25 词切成 List 1 / List 2…">按每 25 词分组</button>` : ''}
                     <button type="button" class="btn ghost sm" id="imp-clear-preview">清空</button>
                   </div>
                 </div>

                 <div class="import-opts-grid">
                   <div class="field" style="margin:0">
                     <label>导入到哪本词书？</label>
                     <div style="display:flex;gap:8px">
                       <select class="select sm" id="imp-deck-mode" style="width:116px;flex-shrink:0">
                         <option value="new" ${imp.deckMode === 'new' ? 'selected' : ''}>新建词书</option>
                         ${decks.length ? `<option value="append" ${imp.deckMode === 'append' ? 'selected' : ''}>并入已有</option>` : ''}
                       </select>
                       ${
                         imp.deckMode === 'new' || !decks.length
                           ? `<input type="text" class="input sm" id="imp-deck-name" value="${U.esc(imp.deckName)}" placeholder="输入词书名称，如：新视野大学英语2" />`
                           : `<select class="select sm" id="imp-target-deck">
                                ${decks.map((d) => `<option value="${U.esc(d.id)}" ${d.id === imp.targetDeckId ? 'selected' : ''}>${U.esc(d.name)}</option>`).join('')}
                              </select>`
                       }
                     </div>
                   </div>
                   <div style="display:flex;flex-direction:column;justify-content:center;gap:6px">
                     <label class="check-row"><input type="checkbox" id="imp-opt-autofill" ${imp.autoFill ? 'checked' : ''} /> 自动补全缺失音标与释义（内置 3800+ 四六级词库）</label>
                     <label class="check-row"><input type="checkbox" id="imp-opt-skipdup" ${imp.skipExisting ? 'checked' : ''} /> 跳过目标词书中已存在的重复单词</label>
                   </div>
                 </div>

                 <div class="chip-scroll" style="margin-bottom:10px" id="imp-filter-chips">
                   <button type="button" class="chip ${imp.filter === 'all' ? 'active' : ''}" data-if="all">全部 (${imp.entries.length})</button>
                   ${missingCount ? `<button type="button" class="chip ${imp.filter === 'missing' ? 'active' : ''}" data-if="missing">缺少释义 (${missingCount})</button>` : ''}
                   ${autoCount ? `<button type="button" class="chip ${imp.filter === 'autofilled' ? 'active' : ''}" data-if="autofilled">已自动补全 (${autoCount})</button>` : ''}
                 </div>

                 <div class="preview-table-wrap">
                   <table class="preview-table">
                     <thead>
                       <tr><th style="width:36px">#</th><th>单词</th><th>音标</th><th>词性</th><th>中文释义</th><th>单元</th><th style="width:38px"></th></tr>
                     </thead>
                     <tbody>
                       ${indexedEntries
                         .slice(0, imp.previewLimit)
                         .map(
                           ({ e, idx }) => `<tr data-row="${idx}" class="${!e.meaning ? 'row-warn' : ''}">
                             <td style="color:var(--ink-3)">${idx + 1}</td>
                             <td><input data-f="word" value="${U.esc(e.word)}" /></td>
                             <td><input data-f="phonetic" value="${U.esc(e.phonetic)}" style="font-family:var(--font-mono)" /></td>
                             <td><input data-f="pos" value="${U.esc(e.pos)}" style="min-width:48px" /></td>
                             <td><input data-f="meaning" value="${U.esc(e.meaning)}" placeholder="请补充释义…" style="min-width:140px" /></td>
                             <td><input data-f="unit" value="${U.esc(e.unit)}" style="min-width:68px" /></td>
                             <td><button type="button" class="icon-btn" style="min-width:28px;height:28px" data-del-row="${idx}" title="移除">✕</button></td>
                           </tr>`
                         )
                         .join('')}
                     </tbody>
                   </table>
                 </div>
                 ${
                   indexedEntries.length > imp.previewLimit
                     ? `<button type="button" class="btn ghost sm block" style="margin-top:8px" id="imp-more-rows">展开更多预览（还有 ${indexedEntries.length - imp.previewLimit} 词）</button>`
                     : ''
                 }

                 <div style="margin-top:14px">
                   <button type="button" class="btn primary lg block" id="imp-confirm-btn">确认导入 ${imp.entries.length} 个单词并开始学习</button>
                 </div>
               </div>`
            : ''
        }
      `;

      U.$$('[data-imode]', root).forEach((b) => {
        b.addEventListener('click', () => {
          imp.mode = b.dataset.imode;
          this.renderImport();
        });
      });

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
          if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
            this.handleImportFiles(Array.from(e.dataTransfer.files));
          }
        });
        fi.addEventListener('change', () => {
          if (fi.files && fi.files.length) this.handleImportFiles(Array.from(fi.files));
        });
      } else {
        const ta = U.$('#imp-paste', root);
        ta.addEventListener('input', () => { imp.pasteText = ta.value; });
        U.$('#imp-fill-demo', root).addEventListener('click', () => {
          imp.pasteText =
            'Unit 1\n' +
            '1. abandon /əˈbændən/ v. 放弃；抛弃\n' +
            '2. academic adj. 学术的；学院的\n' +
            '3. accomplish 完成；实现\n' +
            '4. allocate\n' +
            'Unit 2\n' +
            '5. anticipate /ænˈtɪsɪpeɪt/ v. 预期；预料\n' +
            '6. look forward to phr. 期待；盼望';
          this.renderImport();
        });
        U.$('#imp-parse-paste', root).addEventListener('click', () => this.handleImportPaste());
      }

      U.$('#imp-sample', root).addEventListener('click', () => this.loadSampleDeck());
      U.$('#imp-dl-csv', root).addEventListener('click', () => {
        const csv =
          '\uFEFFword,phonetic,pos,meaning,example,exampleCn,unit\r\n' +
          'abandon,/əˈbændən/,v.,放弃；抛弃,He had to abandon his car in the snow.,他不得不把车弃在雪地里。,Unit 1\r\n' +
          'accomplish,/əˈkʌmplɪʃ/,v.,完成；实现,We accomplished our goal ahead of time.,我们提前实现了目标。,Unit 1\r\n' +
          'allocate,/ˈæləkeɪt/,v.,分配；拨出,The government allocated funds for education.,政府为教育拨了款。,Unit 2\r\n';
        U.download('大学英语单词表模板.csv', csv, 'text/csv;charset=utf-8');
      });
      U.$('#imp-dl-txt', root).addEventListener('click', () => {
        const txt =
          'Unit 1\n' +
          '1. abandon /əˈbændən/ v. 放弃；抛弃\n' +
          '2. ability /əˈbɪləti/ n. 能力；才能\n' +
          '3. accomplish v. 完成；实现\n\n' +
          'Unit 2\n' +
          '4. allocate v. 分配；拨出\n' +
          '5. anticipate v. 预期；预料\n';
        U.download('大学英语单词表模板.txt', txt, 'text/plain;charset=utf-8');
      });

      if (imp.entries.length) {
        U.$('#imp-clear-preview', root).addEventListener('click', () => {
          imp.entries = [];
          imp.skipped = [];
          imp.dup = 0;
          imp.autofilled = 0;
          imp.filter = 'all';
          this.renderImport();
        });
        const chunkBtn = U.$('#imp-auto-chunk', root);
        if (chunkBtn) {
          chunkBtn.addEventListener('click', () => {
            imp.entries.forEach((e, i) => {
              e.unit = 'List ' + (Math.floor(i / 25) + 1);
            });
            U.toast('已按每 25 词自动分为 ' + Math.ceil(imp.entries.length / 25) + ' 组', 'ok');
            this.renderImport();
          });
        }
        const sk = U.$('#imp-show-skipped', root);
        if (sk) {
          sk.addEventListener('click', () => {
            U.modal({
              title: '未识别的跳过行（' + imp.skipped.length + ' 行）',
              body: `<p class="card-sub" style="margin-bottom:10px">以下行未能自动匹配为单词条目（通常是页眉、标题或说明文字）：</p>
                     <pre style="white-space:pre-wrap;font-size:12.5px;background:var(--bg-subtle);padding:12px;border-radius:10px;max-height:50vh;overflow:auto">${U.esc(imp.skipped.join('\n'))}</pre>`,
              actions: [{ label: '知道了', cls: 'primary' }],
            });
          });
        }
        U.$$('#imp-filter-chips .chip', root).forEach((ch) => {
          ch.addEventListener('click', () => {
            imp.filter = ch.dataset.if;
            imp.previewLimit = 80;
            this.renderImport();
          });
        });
        U.$('#imp-deck-mode', root).addEventListener('change', (e) => {
          imp.deckMode = e.target.value;
          if (imp.deckMode === 'append' && !imp.targetDeckId && decks[0]) imp.targetDeckId = decks[0].id;
          this.renderImport();
        });
        const dn = U.$('#imp-deck-name', root);
        if (dn) dn.addEventListener('input', () => { imp.deckName = dn.value; });
        const td = U.$('#imp-target-deck', root);
        if (td) td.addEventListener('change', () => { imp.targetDeckId = td.value; });

        U.$('#imp-opt-autofill', root).addEventListener('change', async (e) => {
          imp.autoFill = e.target.checked;
          if (imp.autoFill) {
            const n = await VT.parser.autofill(imp.entries);
            imp.autofilled += n;
            if (n > 0) U.toast('已自动补全 ' + n + ' 个单词的音标或释义', 'ok');
            this.renderImport();
          }
        });
        U.$('#imp-opt-skipdup', root).addEventListener('change', (e) => { imp.skipExisting = e.target.checked; });

        U.$$('.preview-table tr[data-row]', root).forEach((tr) => {
          const i = parseInt(tr.dataset.row, 10);
          U.$$('input[data-f]', tr).forEach((inp) => {
            inp.addEventListener('input', () => { imp.entries[i][inp.dataset.f] = inp.value.trim(); });
          });
        });
        U.$$('[data-del-row]', root).forEach((btn) => {
          btn.addEventListener('click', () => {
            imp.entries.splice(parseInt(btn.dataset.delRow, 10), 1);
            this.renderImport();
          });
        });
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
          imp.busyText = multi ? `正在读取 (${fi + 1}/${files.length}) ${file.name}…` : `正在读取 ${file.name}…`;
          this.renderImport();
          const res = await VT.parser.parseFile(file, {
            detectUnits: imp.detectUnits,
            unit: multi ? base : '',
            onProgress: (p, total) => {
              imp.busyText = `正在解析 ${file.name} 第 ${p} / ${total} 页…`;
              const t = U.$('.dropzone-title');
              if (t) t.textContent = imp.busyText;
            },
          });
          merged.entries.push(...(res.entries || []));
          merged.skipped.push(...(res.skipped || []));
        }
        const defaultName = multi ? `大学英语词表（${files.length} 个文件）` : files[0].name.replace(/\.[^.]+$/, '');
        await this.finishParsePreview(merged, defaultName);
      } catch (err) {
        U.toast(err && err.message ? err.message : '文件解析失败', 'err', 4500);
      } finally {
        imp.busy = false;
        imp.busyText = '';
        this.renderImport();
      }
    },

    async handleImportPaste() {
      const imp = this.imp;
      if (!imp.pasteText.trim()) return U.toast('请先粘贴单词表内容', 'warn');
      imp.busy = true;
      this.renderImport();
      try {
        const res = VT.parser.parseText(imp.pasteText, { detectUnits: imp.detectUnits });
        await this.finishParsePreview(res, '大学英语自定义词表 ' + U.dayLabel(this.today()));
      } catch (err) {
        U.toast(err && err.message ? err.message : '解析失败', 'err');
      } finally {
        imp.busy = false;
        this.renderImport();
      }
    },

    async finishParsePreview(res, defaultName) {
      const imp = this.imp;
      const d = VT.parser.dedupe(res.entries || []);
      if (!d.entries.length) {
        U.toast('未能识别到有效单词，请检查格式或参考模板', 'warn', 3500);
        return;
      }
      let autofilled = 0;
      if (imp.autoFill) autofilled = await VT.parser.autofill(d.entries);
      imp.entries = d.entries;
      imp.skipped = res.skipped || [];
      imp.dup = d.dup;
      imp.autofilled = autofilled;
      imp.filter = 'all';
      imp.previewLimit = 80;
      if (!imp.deckName || imp.deckMode === 'new') imp.deckName = defaultName;
      U.toast(`成功识别 ${d.entries.length} 个单词` + (autofilled ? `（已自动补全 ${autofilled} 词）` : ''), 'ok');
      setTimeout(() => {
        const card = U.$('#imp-preview-card');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    },

    async commitImport() {
      const imp = this.imp;
      const valid = imp.entries.filter((e) => e.word && e.word.trim());
      if (!valid.length) return U.toast('没有可导入的单词', 'warn');

      let deck;
      if (imp.deckMode === 'append' && imp.targetDeckId && this.decks.has(imp.targetDeckId)) {
        deck = this.decks.get(imp.targetDeckId);
      } else {
        const name = (imp.deckName || '').trim() || '大学英语词表 ' + U.dayLabel(this.today());
        deck = { id: U.uid(), name, createdAt: Date.now() };
        this.decks.set(deck.id, deck);
        await VT.db.put('decks', deck);
      }

      const existing = new Set();
      if (imp.skipExisting) {
        for (const c of this.cards.values()) {
          if (c.deckId === deck.id) existing.add(U.normWord(c.word));
        }
      }

      const toAdd = [];
      let skippedExist = 0;
      valid.forEach((e, i) => {
        if (imp.skipExisting && existing.has(U.normWord(e.word))) {
          skippedExist++;
          return;
        }
        const card = this.createCardObj(deck.id, e, i);
        this.cards.set(card.id, card);
        toAdd.push(card);
      });

      if (!toAdd.length) return U.toast('所有单词均已存在于目标词书中', 'info');

      await VT.db.putMany('cards', toAdd);
      this.settings.activeDeckId = deck.id;
      this.settings.activeUnit = '';
      this.browse.deckId = deck.id;
      await this.saveSettings();

      imp.entries = [];
      imp.skipped = [];
      imp.pasteText = '';
      imp.dup = 0;
      imp.autofilled = 0;
      imp.filter = 'all';

      U.toast(
        `已导入 ${toAdd.length} 词到「${deck.name}」` + (skippedExist ? `（跳过重复 ${skippedExist} 词）` : ''),
        'ok',
        3200
      );
      this.setTab('today');
    },

    /* ========================================================================
       视图 4：记忆数据与科学曲线
       ======================================================================== */
    renderStats() {
      const root = U.$('#view-stats');
      const today = this.today();
      const all = Array.from(this.cards.values());
      const learned = all.filter((c) => c.state !== 'new');
      const mastered = all.filter((c) => c.state === 'review' && (c.S || 0) >= 21);
      const reviewing = all.filter((c) => c.state === 'review' && (c.S || 0) < 21);
      const learning = all.filter((c) => c.state === 'learning' || c.state === 'relearning');
      const leeches = all.filter((c) => c.leech || (c.lapses || 0) >= 2).sort((a, b) => (b.lapses || 0) - (a.lapses || 0));

      let sumR = 0;
      let cntR = 0;
      for (const c of all) {
        if (c.S > 0 && !c.suspended) {
          sumR += this.cardRetrievability(c, today);
          cntR++;
        }
      }
      const avgR = cntR ? Math.round((sumR / cntR) * 100) : 0;
      const streak = this.getStreak();

      let totAns = 0;
      let totOk = 0;
      let totMs = 0;
      Object.values(this.daylog).forEach((l) => {
        totAns += l.answers || 0;
        totOk += l.correct || 0;
        totMs += l.ms || 0;
      });
      const overallAcc = totAns ? Math.round((totOk / totAns) * 100) : 0;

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
        history.push({
          day,
          label: i === 0 ? '今' : U.weekday(day),
          dateLabel: i === 0 ? '今天' : U.dayLabel(day),
          newCount: l.newCount || 0,
          reviews: l.reviews || 0,
          answers: l.answers || 0,
        });
      }

      const totalN = all.length || 1;
      root.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-val">${learned.length} <span style="font-size:13px;font-weight:500;color:var(--ink-3)">/ ${all.length}</span></div><div class="kpi-lbl">已学词汇进度</div></div>
          <div class="kpi-card"><div class="kpi-val" style="color:var(--c-good)">${mastered.length}</div><div class="kpi-lbl">长期掌握 (S ≥ 21天)</div></div>
          <div class="kpi-card"><div class="kpi-val" style="color:var(--accent-ink)">${cntR ? avgR + '%' : '—'}</div><div class="kpi-lbl">当前平均保持率</div></div>
          <div class="kpi-card"><div class="kpi-val" style="color:var(--c-hard)">${totAns ? overallAcc + '%' : '—'}</div><div class="kpi-lbl">历史提取正确率${totMs ? ' · ' + U.fmtDuration(totMs) : ''}</div></div>
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">近 14 天打卡热力</h3>
            <span class="streak-pill">连续 ${streak} 天</span>
          </div>
          <div class="streak-dots">
            ${history
              .map((h) => {
                const lvl = h.answers >= 60 ? 'l3' : h.answers >= 20 ? 'l2' : h.answers > 0 ? 'l1' : '';
                return `<div class="sdot-col" title="${h.dateLabel}：新学 ${h.newCount}，复习 ${h.reviews}，作答 ${h.answers} 次">
                  <div class="sdot ${lvl} ${h.day === today ? 'today' : ''}"></div>
                  <span class="sdot-lbl">${h.label}</span>
                </div>`;
              })
              .join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">词汇记忆分布</h3>
            <span class="card-sub">共 ${all.length} 词</span>
          </div>
          <div class="mastery-bar" style="height:12px">
            <div class="mb-mastered" style="width:${(mastered.length / totalN) * 100}%"></div>
            <div class="mb-review" style="width:${(reviewing.length / totalN) * 100}%"></div>
            <div class="mb-learn" style="width:${(learning.length / totalN) * 100}%"></div>
          </div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-dot" style="background:var(--c-good)"></span>长期掌握 ${mastered.length}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--c-easy)"></span>短期复习 ${reviewing.length}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--c-hard)"></span>学习巩固 ${learning.length}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--bg-hover)"></span>未学 ${all.length - learned.length}</span>
          </div>
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">未来 14 天复习负荷预测</h3>
            <span class="card-sub">FSRS-5 排期分布</span>
          </div>
          <div class="chart-wrap">${this.svgBarChart(forecast, (d) => [{ v: d.count, color: d.day === today ? 'var(--c-review)' : 'var(--accent)' }])}</div>
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">近 14 天学习足迹</h3>
            <span class="card-sub">新学 + 复习</span>
          </div>
          <div class="chart-wrap">${this.svgBarChart(history.map((h) => ({ label: h.dateLabel, newCount: h.newCount, reviews: h.reviews })), (d) => [{ v: d.reviews, color: 'var(--c-good)' }, { v: d.newCount, color: 'var(--c-new)' }])}</div>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-dot" style="background:var(--c-new)"></span>新学单词</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--c-good)"></span>间隔复习</span>
          </div>
        </div>

        <div class="card">
          <div class="card-title-row">
            <h3 class="card-title">FSRS-5 幂函数遗忘曲线</h3>
            <span class="card-sub">目标保持率 ${Math.round(this.settings.retention * 100)}%</span>
          </div>
          <div class="chart-wrap">${this.svgForgettingCurve()}</div>
          <p class="card-sub" style="margin-top:8px">每当你接近遗忘阈值（虚线）成功回忆一次，该词的记忆稳定度 S 会显著跃升，遗忘曲线越来越平缓。</p>
        </div>

        ${
          leeches.length
            ? `<div class="card">
                 <div class="card-title-row">
                   <h3 class="card-title">顽固易忘词榜（${leeches.length}）</h3>
                   <button type="button" class="btn soft sm" id="stats-drill-leeches">专项攻克</button>
                 </div>
                 <div class="word-list">
                   ${leeches
                     .slice(0, 12)
                     .map(
                       (c) => `<div class="word-row" data-cid="${U.esc(c.id)}">
                         <div class="wr-main">
                           <div class="wr-top"><span class="wr-word">${U.esc(c.word)}</span><span class="wr-phon">${U.esc(c.phonetic)}</span></div>
                           <div class="wr-meaning">${U.esc((c.pos ? c.pos + ' ' : '') + c.meaning)}</div>
                         </div>
                         <span class="pill leech">遗忘 ${c.lapses || 0} 次</span>
                       </div>`
                     )
                     .join('')}
                 </div>
               </div>`
            : ''
        }
      `;

      const drill = U.$('#stats-drill-leeches', root);
      if (drill) {
        drill.addEventListener('click', () => this.startCram(leeches.slice(0, 30).map((c) => c.id), 'mix', '顽固词专项攻克'));
      }
      U.$$('.word-row[data-cid]', root).forEach((r) => {
        r.addEventListener('click', () => this.openCardModal(r.dataset.cid, false));
      });
    },

    svgBarChart(items, seriesFn) {
      const W = 560;
      const H = 155;
      const padL = 28;
      const padR = 10;
      const padT = 16;
      const padB = 26;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const totals = items.map((d) => seriesFn(d).reduce((s, x) => s + x.v, 0));
      const maxV = Math.max(5, ...totals);
      const step = plotW / items.length;
      const bw = Math.max(10, step * 0.56);

      const gridLines = [0, 0.5, 1]
        .map((r) => {
          const y = padT + plotH * (1 - r);
          const v = Math.round(maxV * r);
          return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="${r === 0 ? '' : '3 3'}" />
                  <text x="${padL - 5}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--ink-3)">${v}</text>`;
        })
        .join('');

      const bars = items
        .map((d, i) => {
          const cx = padL + step * (i + 0.5);
          const segs = seriesFn(d);
          let yBottom = padT + plotH;
          let tot = 0;
          const rects = segs
            .map((sg) => {
              if (!sg.v) return '';
              tot += sg.v;
              const h = (sg.v / maxV) * plotH;
              yBottom -= h;
              return `<rect x="${cx - bw / 2}" y="${yBottom}" width="${bw}" height="${Math.max(2, h)}" rx="3" fill="${sg.color}" />`;
            })
            .join('');
          const lbl = i % 2 === 0 || i === items.length - 1 ? `<text x="${cx}" y="${H - 7}" text-anchor="middle" font-size="10" fill="var(--ink-3)">${U.esc(d.label)}</text>` : '';
          const topVal = tot > 0 ? `<text x="${cx}" y="${Math.max(11, yBottom - 4)}" text-anchor="middle" font-size="9.5" fill="var(--ink-2)">${tot}</text>` : '';
          return rects + topVal + lbl;
        })
        .join('');

      return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img">${gridLines}${bars}</svg>`;
    },

    svgForgettingCurve() {
      const W = 560;
      const H = 165;
      const padL = 36;
      const padR = 16;
      const padT = 14;
      const padB = 26;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const maxDays = 45;
      const curves = [
        { S: 1, color: '#DC2626', label: '初学 S=1天' },
        { S: 5, color: '#D97706', label: '第2次 S=5天' },
        { S: 18, color: '#0284C7', label: '巩固 S=18天' },
        { S: 60, color: '#059669', label: '掌握 S=60天' },
      ];
      const retY = padT + plotH * (1 - this.settings.retention);

      const grid = [0.5, 0.75, 1]
        .map((r) => {
          const y = padT + plotH * (1 - r);
          return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" />
                  <text x="${padL - 5}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--ink-3)">${Math.round(r * 100)}%</text>`;
        })
        .join('');

      const xTicks = [0, 7, 15, 30, 45]
        .map((t) => {
          const x = padL + (t / maxDays) * plotW;
          return `<text x="${x}" y="${H - 7}" text-anchor="middle" font-size="10" fill="var(--ink-3)">${t}天</text>`;
        })
        .join('');

      const lines = curves
        .map((c) => {
          const pts = [];
          for (let t = 0; t <= maxDays; t += 1) {
            const R = this.fsrs.retrievability(t, c.S);
            const x = padL + (t / maxDays) * plotW;
            const y = padT + plotH * (1 - Math.max(0.35, R));
            pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
          }
          return `<polyline fill="none" stroke="${c.color}" stroke-width="2.4" stroke-linecap="round" points="${pts.join(' ')}" />`;
        })
        .join('');

      return `
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img">
          ${grid}
          ${xTicks}
          <line x1="${padL}" y1="${retY}" x2="${W - padR}" y2="${retY}" stroke="var(--accent)" stroke-width="1.5" stroke-dasharray="5 4" />
          <text x="${W - padR - 2}" y="${retY - 4}" text-anchor="end" font-size="10" fill="var(--accent-ink)">目标 ${Math.round(this.settings.retention * 100)}%</text>
          ${lines}
        </svg>
        <div class="chart-legend">
          ${curves.map((c) => `<span class="legend-item"><span class="legend-dot" style="background:${c.color}"></span>${c.label}</span>`).join('')}
        </div>`;
    },

    /* ========================================================================
       设置、备份与科学原理解释弹窗
       ======================================================================== */
    openScienceModal() {
      U.modal({
        title: '词忆的 6 项认知科学背词机制',
        wide: true,
        body: `
          <div style="display:flex;flex-direction:column;gap:12px;font-size:13.8px;line-height:1.65;color:var(--ink-2)">
            <div><strong style="color:var(--ink-1)">1. FSRS-5 动态间隔重复（DSR 记忆模型）</strong><br/>取代老旧的固定艾宾浩斯天数表，为每个单词单独建模「难度 D」「稳定度 S」与「当前可提取率 R」，在回忆概率即将跌破目标值（默认 90%）的临界点精准安排复习——用最少次数换取最高记忆保持率。</div>
            <div><strong style="color:var(--ink-1)">2. 预测试效应（Pre-testing Effect）</strong><br/>新词首次出现时先隐藏中文，引导你尝试提取后再揭晓答案；认知心理学证明，即使先猜错，也能显著增强随后的记忆编码深度。</div>
            <div><strong style="color:var(--ink-1)">3. 扩展式间隔提取（Expanding Retrieval）</strong><br/>新词在同一学习轮次内按 3 → 6 → 10 张卡的递增间隔反复提取，题型逐级升级：<strong>英→中辨识 → 中→英形近词辨析 → 主动拼写/听写</strong>，确保真正记住而非短暂眼熟。</div>
            <div><strong style="color:var(--ink-1)">4. 工作记忆组块与交错练习</strong><br/>同时在学的新词严格控制在工作记忆容量内（默认 5 个），并与到期复习词交错穿插，避免机械刷屏造成的「流畅错觉」。</div>
            <div><strong style="color:var(--ink-1)">5. 期望难度与主动生成效应</strong><br/>随着单词稳定度 S 提高，系统逐步提高题型难度（从选择题过渡到拼写、例句挖空和纯听写），并用逐字母纠错与脚手架重练攻克拼写薄弱点。</div>
            <div><strong style="color:var(--ink-1)">6. 顽固词（Leech）识别与精细加工</strong><br/>反复遗忘的词会被自动标记为顽固词，提醒你补充词根/联想助记或进入专项攻克，打破「背了又忘」的死循环。</div>
          </div>
        `,
        actions: [{ label: '明白了', cls: 'primary' }],
      });
    },

    openSettings() {
      const s = this.settings;
      const t = s.types || {};
      U.modal({
        title: '学习参数与数据备份',
        wide: true,
        body: `
          <div class="field-row">
            <div class="field">
              <label>每日新词上限</label>
              <input type="number" class="input sm" id="st-dnew" min="1" max="200" value="${s.dailyNew}" />
            </div>
            <div class="field">
              <label>单轮复习上限</label>
              <input type="number" class="input sm" id="st-drev" min="10" max="1000" value="${s.dailyReview}" />
            </div>
          </div>

          <div class="field-row">
            <div class="field">
              <label>目标记忆保持率（<span id="st-ret-val">${Math.round(s.retention * 100)}%</span>）</label>
              <input type="range" id="st-ret" min="80" max="95" step="1" value="${Math.round(s.retention * 100)}" style="width:100%" />
              <div class="field-hint">推荐 90%；考前冲刺可调至 92%~95%</div>
            </div>
            <div class="field">
              <label>并发新词组块（3~10）</label>
              <input type="number" class="input sm" id="st-batch" min="3" max="10" value="${s.batchSize}" />
              <div class="field-hint">工作记忆最佳容量为 5 个左右</div>
            </div>
          </div>

          <div class="field-row">
            <div class="field">
              <label>备考目标名称（可选）</label>
              <input type="text" class="input sm" id="st-exname" value="${U.esc(s.examName)}" placeholder="如：大学英语期末考" />
            </div>
            <div class="field">
              <label>目标考试日期（可选）</label>
              <input type="date" class="input sm" id="st-exdate" value="${U.esc(s.examDate)}" />
            </div>
          </div>

          <div class="field-row">
            <div class="field">
              <label>发音口音</label>
              <select class="select sm" id="st-accent">
                <option value="us" ${s.accent === 'us' ? 'selected' : ''}>美式发音 (US)</option>
                <option value="uk" ${s.accent === 'uk' ? 'selected' : ''}>英式发音 (UK)</option>
              </select>
            </div>
            <div class="field">
              <label>语速</label>
              <select class="select sm" id="st-rate">
                <option value="0.75" ${s.speechRate <= 0.78 ? 'selected' : ''}>0.75x 较慢</option>
                <option value="0.9" ${s.speechRate > 0.78 && s.speechRate <= 0.95 ? 'selected' : ''}>0.9x 清晰（推荐）</option>
                <option value="1.0" ${s.speechRate > 0.95 ? 'selected' : ''}>1.0x 标准</option>
              </select>
            </div>
          </div>

          <div class="field" style="display:flex;flex-direction:column;gap:8px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
              <label class="check-row" style="margin:0"><input type="checkbox" id="st-autospeak" ${s.autoSpeak ? 'checked' : ''} /> 出现单词时自动朗读发音</label>
              <button type="button" class="btn soft sm" id="st-test-tts">测试发音</button>
            </div>
            <label class="check-row"><input type="checkbox" id="st-autoadv" ${s.autoAdvance ? 'checked' : ''} /> 选择题 / 拼写答对后自动连跳下一题（答错始终停留解析）</label>
            <label class="check-row"><input type="checkbox" id="st-sfx" ${s.soundEffects ? 'checked' : ''} /> 开启柔和答题反馈音效</label>
          </div>

          <div class="field">
            <label>启用的科学练习题型</label>
            <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px">
              <label class="check-row"><input type="checkbox" data-t="flip" ${t.flip !== false ? 'checked' : ''} /> 翻卡主动回忆</label>
              <label class="check-row"><input type="checkbox" data-t="ec" ${t.ec !== false ? 'checked' : ''} /> 英 → 中 选择</label>
              <label class="check-row"><input type="checkbox" data-t="ce" ${t.ce !== false ? 'checked' : ''} /> 中 → 英 形近辨析</label>
              <label class="check-row"><input type="checkbox" data-t="listen" ${t.listen !== false ? 'checked' : ''} /> 听音辨义</label>
              <label class="check-row"><input type="checkbox" data-t="spell" ${t.spell !== false ? 'checked' : ''} /> 看义拼写</label>
              <label class="check-row"><input type="checkbox" data-t="dictation" ${t.dictation !== false ? 'checked' : ''} /> 纯听写</label>
              <label class="check-row"><input type="checkbox" data-t="cloze" ${t.cloze !== false ? 'checked' : ''} /> 例句挖空</label>
            </div>
          </div>

          <div class="divider"></div>
          <div class="field">
            <label>跨设备迁移与备份（电脑上传 → 手机导入）</label>
            <div class="field-hint" style="margin-bottom:8px">所有词书与 FSRS 记忆数据存储在当前浏览器中；导出 JSON 文件发给手机即可一键同步完整进度。</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn sm" id="st-export-json">导出完整备份 (.json)</button>
              <button type="button" class="btn sm" id="st-import-json">恢复备份 (.json)</button>
              <input type="file" id="st-json-file" accept=".json,application/json" hidden />
              <button type="button" class="btn danger sm" id="st-reset-all">重置全部进度</button>
            </div>
          </div>
        `,
        onOpen: (m, close) => {
          const rng = U.$('#st-ret', m);
          const lbl = U.$('#st-ret-val', m);
          rng.addEventListener('input', () => { lbl.textContent = rng.value + '%'; });
          U.$('#st-test-tts', m).addEventListener('click', () => {
            VT.tts.speak('accomplish', U.$('#st-accent', m).value, parseFloat(U.$('#st-rate', m).value) || 0.9);
          });
          U.$('#st-export-json', m).addEventListener('click', () => this.exportBackupJSON());
          const jf = U.$('#st-json-file', m);
          U.$('#st-import-json', m).addEventListener('click', () => jf.click());
          jf.addEventListener('change', () => {
            if (jf.files && jf.files[0]) this.importBackupJSON(jf.files[0], close);
          });
          U.$('#st-reset-all', m).addEventListener('click', async () => {
            const ok = await U.confirm('确定重置所有单词的记忆进度吗？（已上传的词书和单词内容会保留）', { danger: true, okText: '确认重置' });
            if (!ok) return;
            const list = [];
            for (const c of this.cards.values()) {
              Object.assign(c, { state: 'new', S: 0, D: 0, ivl: 0, dueDay: null, last: null, firstSeenDay: null, reps: 0, lapses: 0, leech: false, pendingSteps: null });
              list.push(c);
            }
            this.logs = [];
            this.daylog = {};
            await Promise.all([VT.db.putMany('cards', list), VT.db.clear('logs'), this.saveDaylog()]);
            U.toast('所有记忆进度已重置', 'info');
            close();
            this.render();
          });
        },
        actions: [
          { label: '取消', cls: 'ghost' },
          {
            label: '保存设置',
            cls: 'primary',
            onClick: (m) => {
              s.dailyNew = U.clamp(parseInt(U.$('#st-dnew', m).value, 10) || 20, 1, 200);
              s.dailyReview = U.clamp(parseInt(U.$('#st-drev', m).value, 10) || 200, 10, 1000);
              s.retention = U.clamp((parseInt(U.$('#st-ret', m).value, 10) || 90) / 100, 0.75, 0.96);
              s.batchSize = U.clamp(parseInt(U.$('#st-batch', m).value, 10) || 5, 3, 10);
              s.examName = U.$('#st-exname', m).value.trim();
              s.examDate = U.$('#st-exdate', m).value.trim();
              s.accent = U.$('#st-accent', m).value;
              s.speechRate = parseFloat(U.$('#st-rate', m).value) || 0.9;
              s.autoSpeak = U.$('#st-autospeak', m).checked;
              s.autoAdvance = U.$('#st-autoadv', m).checked;
              s.soundEffects = U.$('#st-sfx', m).checked;
              const types = {};
              let anyOn = false;
              U.$$('[data-t]', m).forEach((cb) => {
                types[cb.dataset.t] = cb.checked;
                if (cb.checked) anyOn = true;
              });
              if (!anyOn) types.flip = true;
              s.types = types;
              this.saveSettings().then(() => {
                U.toast('设置已保存', 'ok', 1500);
                this.render();
              });
              return true;
            },
          },
        ],
      });
    },

    exportBackupJSON() {
      const payload = {
        app: 'vocab-trainer-leximem',
        version: 1,
        exportedAt: new Date().toISOString(),
        decks: Array.from(this.decks.values()),
        cards: Array.from(this.cards.values()),
        daylog: this.daylog,
        settings: this.settings,
      };
      const stamp = new Date().toISOString().slice(0, 10);
      U.download(`词忆备份-${stamp}.json`, JSON.stringify(payload), 'application/json;charset=utf-8');
      U.toast('已导出完整备份（' + payload.cards.length + ' 词）', 'ok');
    },

    async importBackupJSON(file, closeModal) {
      try {
        const text = VT.parser.decodeText(await file.arrayBuffer());
        const data = JSON.parse(text);
        if (!data || !Array.isArray(data.decks) || !Array.isArray(data.cards)) {
          throw new Error('不是有效的词忆备份 JSON 文件');
        }
        const ok = await U.confirm(`备份包含 ${data.decks.length} 本词书、${data.cards.length} 个单词。导入将合并/覆盖同 ID 数据，是否继续？`, {
          title: '恢复备份',
          okText: '确认恢复',
        });
        if (!ok) return;
        data.decks.forEach((d) => this.decks.set(d.id, d));
        data.cards.forEach((c) => this.cards.set(c.id, c));
        if (data.daylog && typeof data.daylog === 'object') Object.assign(this.daylog, data.daylog);
        if (data.settings && typeof data.settings === 'object') this.settings = Object.assign({}, this.settings, data.settings);
        await Promise.all([
          VT.db.putMany('decks', data.decks),
          VT.db.putMany('cards', data.cards),
          this.saveDaylog(),
          this.saveSettings(),
        ]);
        this.applyTheme(this.settings.theme, false);
        U.toast('备份恢复成功！共导入 ' + data.cards.length + ' 词', 'ok');
        if (closeModal) closeModal();
        this.render();
      } catch (err) {
        U.toast('恢复失败：' + (err && err.message ? err.message : err), 'err', 4000);
      }
    },
  };

  VT.app = app;
  document.addEventListener('DOMContentLoaded', () => app.init());
})();
