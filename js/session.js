/* ============================================================================
   学习会话引擎（纯逻辑，不含 DOM）
   ----------------------------------------------------------------------------
   新词流程（编码 → 多次间隔提取 → 交给 FSRS 长期调度）：
     ① 预测试 intro：先只看单词，尝试回忆后自评（不认识/有印象/认识/太熟）
        —— 预测试效应：先尝试提取再看答案，即使答错也能增强随后的编码
     ② 会话内扩展式间隔提取（learning steps）：题型由易到难
        英→中 识别 → 中→英 辨析（形近词干扰）→ 拼写 主动回忆（生成效应）
        每步间隔 3 / 6 / 10 张卡片（扩展式提取，Landauer & Bjork）
     ③ 全部步骤通过后「毕业」，由 FSRS 依据记忆稳定性安排下一次复习
   同时在学的新词不超过「分组大小」（默认 5 个，符合工作记忆容量），
   新词与复习词交错出现（交错练习），复习词按到期先后排序。
   ============================================================================ */
(function () {
  'use strict';
  const VT = (window.VT = window.VT || {});
  const U = VT.util;

  const GAPS = [8, 14, 22, 32];
  const FAIL_GAP = 6;
  // 五维梯度巩固：初认编码 → 英译中辨识 → 听音直连 → 中译英形近辨析 → 主动拼写生成
  const LEARN_STEPS = {
    1: ['ec', 'listen', 'ce', 'spell'], // 不认识：首次 + 4 轮跨模态间隔提取 = 共 5 轮
    2: ['ec', 'ce', 'spell'],           // 模糊：首次 + 3 轮跨模态间隔提取 = 共 4 轮
    3: ['ce', 'spell'],                 // 认识：首次 + 2 轮防伪熟校验 = 共 3 轮
    4: [],                              // 太熟了：直接按长期复习排期
  };
  const RELEARN_STEPS = ['ec', 'ce', 'spell']; // 复习遗忘：3 步间隔重学

  const TYPE_LABEL = {
    intro: '新词', flip: '回忆', ec: '英 → 中', ce: '中 → 英', listen: '听音辨义',
    spell: '拼写', dictation: '听写', cloze: '例句填空',
  };

  /* ---------------- 例句挖空 ---------------- */
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function clozeInfo(card) {
    const ex = card.example || '';
    const w = (card.word || '').split('/')[0].replace(/\(.*?\)/g, '').trim();
    if (!ex || !w || w.length < 2) return null;
    const lw = w.toLowerCase();
    let alts = [escRe(w)];
    if (!/\s/.test(w)) {
      if (lw.length > 3 && /e$/.test(lw)) alts.push(escRe(w.slice(0, -1)) + "(?:ed|ing|es|er|est|ly|ion|ions)");
      if (lw.length > 3 && /y$/.test(lw)) alts.push(escRe(w.slice(0, -1)) + 'i(?:es|ed|er|est|ly)');
      alts.push(escRe(w) + '(?:s|es|ed|d|ing|er|est|ly|' + escRe(w.slice(-1)) + 'ed|' + escRe(w.slice(-1)) + 'ing)');
    } else {
      // 短语：把 sb./sth./one's 等变成可匹配任意词
      const parts = w.split(/\s+/).map((p) => (/^(sb\.?|sth\.?|one's|oneself|sb's|doing)$/i.test(p) ? "[A-Za-z'’]+" : escRe(p)));
      parts[0] = parts[0] + '(?:s|es|ed|d|ing)?';
      alts = [parts.join('\\s+')];
    }
    const re = new RegExp('(^|[^A-Za-z])(' + alts.join('|') + ')(?![A-Za-z])', 'i');
    const m = re.exec(ex);
    if (!m) return null;
    const start = m.index + m[1].length;
    const form = m[2];
    if (form.length > w.length + 5) return null;
    return { before: ex.slice(0, start), answer: form, after: ex.slice(start + form.length), base: w };
  }

  /* ---------------- 拼写判定 ---------------- */
  function spellTargets(word) {
    const w = String(word || '').trim();
    const set = new Set();
    w.split(/\s*\/\s*(?=[A-Za-z])/).forEach((alt) => {
      const full = alt.replace(/[()]/g, '');
      const without = alt.replace(/\([^)]*\)/g, ' ');
      [full, without].forEach((x) => { const n = U.normWord(x).replace(/[.。]+$/, ''); if (n) set.add(n); });
    });
    if (!set.size) set.add(U.normWord(w));
    return Array.from(set);
  }
  function checkSpelling(input, word, extraForms) {
    const typed = U.normWord(input).replace(/[.。]+$/, '');
    if (!typed) return { verdict: 'empty', dist: 99, target: word };
    let targets = spellTargets(word);
    if (extraForms) targets = targets.concat(extraForms.map((f) => U.normWord(f)));
    let best = { dist: 99, target: targets[0] };
    for (const t of targets) {
      const d = U.levenshtein(typed, t);
      if (d < best.dist) best = { dist: d, target: t };
    }
    const len = best.target.length;
    const verdict = best.dist === 0 ? 'correct' : best.dist === 1 && len >= 5 ? 'almost' : 'wrong';
    return { verdict, dist: best.dist, target: best.target, typed };
  }

  /* ---------------- 干扰项：形近词 + 同词性词 ---------------- */
  function similarity(a, b) {
    a = a.toLowerCase(); b = b.toLowerCase();
    const d = U.levenshtein(a, b);
    let s = 1 - d / Math.max(a.length, b.length);
    if (a[0] === b[0]) s += 0.15;
    if (a.slice(0, 3) === b.slice(0, 3)) s += 0.15;
    if (a.slice(-3) === b.slice(-3)) s += 0.1;
    s -= Math.abs(a.length - b.length) * 0.02;
    return s;
  }
  function meaningOverlap(m1, m2) {
    const clean = (s) => String(s || '').replace(/\*\*/g, '');
    const a = clean(m1).split(/[；;，,、\s]+/).map((x) => x.replace(/[的地得]$/, '')).filter((x) => x.length >= 2);
    const b = new Set(clean(m2).split(/[；;，,、\s]+/).map((x) => x.replace(/[的地得]$/, '')).filter((x) => x.length >= 2));
    return a.some((x) => b.has(x));
  }
  function firstPos(p) { const m = /^[a-z]+/i.exec(String(p || '').trim()); return m ? m[0].toLowerCase().replace(/^vt|^vi/, 'v') : ''; }

  /**
   * 生成 4 个选项
   * @param mode 'meaning' 选中文释义 / 'word' 选英文单词
   */
  function buildOptions(card, pool, mode) {
    const key = U.normWord(card.word);
    const seen = new Set([key]);
    const cand = [];
    for (const c of pool) {
      const k = U.normWord(c.word);
      if (seen.has(k) || !c.meaning) continue;
      if (c.meaning === card.meaning || meaningOverlap(c.meaning, card.meaning)) continue;
      seen.add(k);
      cand.push(c);
    }
    if (cand.length < 3) return null;
    let picks = [];
    if (mode === 'word') {
      // 中→英：优先形近词（最考验辨析能力）
      const scored = cand.map((c) => ({ c, s: similarity(card.word, c.word) + Math.random() * 0.12 })).sort((x, y) => y.s - x.s);
      const top = scored.slice(0, 8).map((x) => x.c);
      picks = U.shuffle(top).slice(0, 2);
      const rest = cand.filter((c) => !picks.includes(c));
      picks.push(...U.shuffle(rest).slice(0, 3 - picks.length));
    } else {
      // 英→中：1 个形近词的释义 + 同词性词的释义
      const scored = cand.map((c) => ({ c, s: similarity(card.word, c.word) })).sort((x, y) => y.s - x.s);
      picks.push(U.pick(scored.slice(0, 5)).c);
      const fp = firstPos(card.pos);
      const samePos = U.shuffle(cand.filter((c) => !picks.includes(c) && fp && firstPos(c.pos) === fp));
      picks.push(...samePos.slice(0, 2));
      if (picks.length < 3) picks.push(...U.shuffle(cand.filter((c) => !picks.includes(c))).slice(0, 3 - picks.length));
    }
    const opts = U.shuffle([card].concat(picks.slice(0, 3)));
    return opts.map((c) => ({ id: c.id, correct: c === card, word: c.word, meaning: c.meaning, pos: c.pos }));
  }

  /* ================================================================
     Session
     ================================================================ */
  function Session(app, opts) {
    this.app = app;
    this.mode = opts.mode || 'study';
    this.cramType = opts.cramType || 'mix';
    this.counter = 0;
    this.active = opts.active || [];
    this.reviewQ = opts.reviewIds || [];
    this.secondaryQ = opts.secondaryIds || [];
    this.newQ = opts.newIds || [];
    this.cramQ = opts.cramIds || [];
    // 记录初始队列长度，实现全程均匀比例交错（复习词与新词从头到尾丝滑穿插）
    this.initReviewTotal = this.reviewQ.length + this.secondaryQ.length;
    this.initNewTotal = this.newQ.length;
    this.poppedReviews = 0;
    this.poppedNews = 0;
    this.sinceNew = 0;
    this.current = null;
    this.lastId = null;
    this.completed = 0;
    this.undoStack = [];
    this.stats = { answers: 0, correct: 0, newCount: 0, reviewCount: 0, lapses: 0, ms: 0, startedAt: Date.now(), mistakes: [], leeches: [] };
  }

  Session.prototype.remainingCards = function () {
    return this.newQ.length + this.reviewQ.length + this.secondaryQ.length + this.cramQ.length + this.active.length;
  };
  Session.prototype.progress = function () {
    const r = this.remainingCards();
    return this.completed + r ? this.completed / (this.completed + r) : 1;
  };
  Session.prototype.counts = function () {
    return {
      new: this.newQ.length,
      learn: this.active.length,
      review: this.reviewQ.length + this.secondaryQ.length + this.cramQ.length,
    };
  };

  Session.prototype._feasible = function (t, card, forced) {
    const st = this.app.settings.types || {};
    const pool = this.app.optionPoolSize();
    const tts = VT.tts.ok;
    const on = (k) => forced || st[k] !== false;
    switch (t) {
      case 'flip': return forced || st.flip !== false;
      case 'ec': case 'ce': return on(t) && pool >= 4;
      case 'listen': return on('listen') && tts && pool >= 4;
      case 'dictation': return on('dictation') && tts;
      case 'spell': return on('spell');
      case 'cloze': return on('cloze') && !!clozeInfo(card);
      default: return false;
    }
  };

  Session.prototype._chooseType = function (kind, card, step) {
    const ok = (t) => this._feasible(t, card, false);
    if (kind === 'intro') return 'intro';
    if (kind === 'cram') {
      if (this.cramType !== 'mix') {
        if (this._feasible(this.cramType, card, true)) return this.cramType;
        return ['spell', 'ce', 'ec', 'flip'].find((t) => this._feasible(t, card, true)) || 'flip';
      }
      return U.pick(['ec', 'ce', 'spell', 'listen', 'dictation', 'cloze', 'flip'].filter(ok)) || 'flip';
    }
    if (kind === 'learn' || kind === 'relearn') {
      const chain = {
        ec: ['ec', 'ce', 'flip'],
        listen: ['listen', 'ec', 'ce', 'flip'],
        ce: ['ce', 'ec', 'listen', 'flip'],
        spell: ['spell', 'cloze', 'dictation', 'ce', 'ec', 'flip'],
      }[step] || ['flip'];
      return chain.find(ok) || 'flip';
    }
    if (kind === 'secondary') {
      // 科学二次学习：采用更高提取难度的主动回忆题型（先回忆 / 中→英形近辨析 / 听音 / 拼写）
      const S = card.S || 0;
      let pool = S < 3 ? ['flip', 'ce', 'ec', 'listen'] : S < 15 ? ['flip', 'ce', 'spell', 'listen'] : ['flip', 'spell', 'dictation', 'ce'];
      pool = pool.filter(ok);
      if (pool.length) return U.pick(pool);
      return ['flip', 'ce', 'spell', 'ec'].find(ok) || 'flip';
    }
    // 复习：依据记忆稳定性逐级提高提取难度（期望难度）
    const S = card.S || 0;
    let pool = S < 4 ? ['flip', 'flip', 'ec', 'listen'] : S < 21 ? ['flip', 'ce', 'listen', 'cloze', 'spell'] : ['flip', 'spell', 'cloze', 'dictation'];
    pool = pool.filter(ok);
    if (pool.length) return U.pick(pool);
    return ['flip', 'ec', 'ce', 'spell'].find(ok) || 'flip';
  };

  Session.prototype._make = function (kind, cardId, step, ref) {
    const card = this.app.cards.get(cardId);
    if (!card) { this._drop(cardId); return this.next(); }
    const qtype = this._chooseType(kind, card, step);
    this.current = { kind, cardId, step: step || null, qtype, shownAt: Date.now() };
    return this.current;
  };

  Session.prototype._drop = function (cardId) {
    this.active = this.active.filter((a) => a.cardId !== cardId);
    this.reviewQ = this.reviewQ.filter((x) => x !== cardId);
    this.secondaryQ = this.secondaryQ.filter((x) => x !== cardId);
    this.newQ = this.newQ.filter((x) => x !== cardId);
    this.cramQ = this.cramQ.filter((x) => x !== cardId);
  };

  Session.prototype.next = function () {
    const c = this.counter;
    const others = this.remainingCards() > 1;
    let due = null;
    for (const a of this.active) if (a.dueAt <= c && (!due || a.dueAt < due.dueAt)) due = a;
    if (due && due.cardId === this.lastId && others) { due.dueAt = c + 1; due = null; }
    if (due) return this._make(due.kind, due.cardId, due.steps[0], due);

    if (this.mode === 'cram') {
      if (this.cramQ.length) {
        let id = this.cramQ[0];
        if (id === this.lastId && this.cramQ.length > 1) { this.cramQ.push(this.cramQ.shift()); id = this.cramQ[0]; }
        return this._make('cram', id, null);
      }
    } else if (this.mode === 'secondary') {
      if (this.reviewQ.length) return this._make('review', this.reviewQ[0], null);
      if (this.secondaryQ.length) {
        let id = this.secondaryQ[0];
        if (id === this.lastId && this.secondaryQ.length > 1) { this.secondaryQ.push(this.secondaryQ.shift()); id = this.secondaryQ[0]; }
        return this._make('secondary', id, null);
      }
    } else {
      const learningNew = this.active.filter((a) => a.kind === 'learn').length;
      const batch = Math.max(6, this.app.settings.batchSize || 16);
      const canNew = this.newQ.length > 0 && learningNew < batch;
      const hasReview = this.reviewQ.length > 0 || this.secondaryQ.length > 0;
      const nextReviewItem = () => {
        if (this.reviewQ.length) {
          let id = this.reviewQ[0];
          if (id === this.lastId && this.reviewQ.length > 1) { this.reviewQ.push(this.reviewQ.shift()); id = this.reviewQ[0]; }
          return this._make('review', id, null);
        }
        let id = this.secondaryQ[0];
        if (id === this.lastId && this.secondaryQ.length > 1) { this.secondaryQ.push(this.secondaryQ.shift()); id = this.secondaryQ[0]; }
        return this._make('secondary', id, null);
      };
      if (canNew && hasReview) {
        // 等比交错算法：确保复习词与新词在整个学习过程中均匀穿插，不扎堆也不分离
        const revFrac = this.initReviewTotal ? this.poppedReviews / this.initReviewTotal : 1;
        const newFrac = this.initNewTotal ? this.poppedNews / this.initNewTotal : 1;
        if (revFrac <= newFrac) return nextReviewItem();
        return this._make('intro', this.newQ[0], null);
      }
      if (hasReview) return nextReviewItem();
      if (canNew) return this._make('intro', this.newQ[0], null);
    }
    if (this.active.length) {
      let best = null;
      for (const a of this.active) {
        if (a.cardId === this.lastId && this.active.length > 1) continue;
        if (!best || a.dueAt < best.dueAt) best = a;
      }
      return this._make(best.kind, best.cardId, best.steps[0], best);
    }
    this.current = null;
    return null;
  };

  /** 预览四个评分对应的间隔（用于翻卡自评按钮） */
  Session.prototype.preview = function () {
    const it = this.current;
    if (!it) return null;
    const card = this.app.cards.get(it.cardId);
    const fs = this.app.fsrs;
    const today = this.app.today();
    const out = {};
    for (const G of [1, 2, 3, 4]) {
      if (it.kind === 'review') {
        if (G === 1) { out[G] = '重学'; continue; }
        const el = today - U.dayIndex(card.last || Date.now(), this.app.settings.dayStart);
        const m = fs.next(card, G, el);
        out[G] = U.fmtIvl(fs.interval(m.S));
      } else if (it.kind === 'cram') out[G] = '';
      else out[G] = G === 1 ? '再来' : '';
    }
    return out;
  };

  Session.prototype._snapshot = function (card) {
    const today = this.app.today();
    return {
      card: JSON.parse(JSON.stringify(card)),
      state: JSON.stringify({
        counter: this.counter, active: this.active, reviewQ: this.reviewQ, secondaryQ: this.secondaryQ, newQ: this.newQ, cramQ: this.cramQ,
        initReviewTotal: this.initReviewTotal, initNewTotal: this.initNewTotal, poppedReviews: this.poppedReviews, poppedNews: this.poppedNews,
        sinceNew: this.sinceNew, lastId: this.lastId, completed: this.completed, stats: this.stats, current: this.current,
      }),
      day: today,
      daylog: JSON.stringify(this.app.daylog[today] || null),
      logPromise: null,
    };
  };

  Session.prototype.canUndo = function () { return this.undoStack.length > 0; };

  Session.prototype.undo = function () {
    const snap = this.undoStack.pop();
    if (!snap) return null;
    const st = JSON.parse(snap.state);
    Object.assign(this, st);
    this.app.cards.set(snap.card.id, snap.card);
    this.app.saveCard(snap.card);
    const dl = JSON.parse(snap.daylog);
    if (dl) this.app.daylog[snap.day] = dl; else delete this.app.daylog[snap.day];
    this.app.saveDaylog();
    if (snap.logPromise) snap.logPromise.then((id) => { if (id != null) this.app.deleteLog(id); });
    if (this.current) this.current.shownAt = Date.now();
    return this.current;
  };

  Session.prototype._graduate = function (card, today) {
    const fs = this.app.fsrs;
    let ivl = fs.interval(card.S);
    if (ivl >= 3) {
      const d = Math.max(1, Math.round(ivl * 0.05));
      ivl = Math.max(1, Math.min(fs.maxInterval, ivl + Math.round((Math.random() * 2 - 1) * d))); // 间隔抖动，避免复习扎堆
    }
    card.state = 'review';
    card.pendingSteps = null;
    card.ivl = ivl;
    card.dueDay = today + ivl;
    this.completed++;
    return ivl;
  };

  /**
   * 提交答案
   * @param {{rating:1|2|3|4, ms:number, correct?:boolean}} res
   * @returns {{card, interval?:number, graduated:boolean, leech:boolean, again:boolean}}
   */
  Session.prototype.answer = function (res) {
    const it = this.current;
    if (!it) return null;
    const card = this.app.cards.get(it.cardId);
    if (!card) { this._drop(it.cardId); return null; }
    const snap = this._snapshot(card);
    const now = Date.now();
    const today = this.app.today();
    const fs = this.app.fsrs;
    const G = Math.max(1, Math.min(4, res.rating | 0));
    const ms = Math.min(Math.max(0, res.ms || 0), 120000);
    const out = { card, graduated: false, leech: false, again: G === 1, interval: null };
    const st = this.stats;
    st.answers++;
    st.ms += ms;
    if (G > 1) st.correct++;
    else if (!st.mistakes.includes(card.id)) st.mistakes.push(card.id);
    const before = { S: card.S, D: card.D };
    let elapsed = 0;
    this.app.bumpDay({ answers: 1, ms, correct: G > 1 ? 1 : 0 });

    if (this.mode === 'cram') {
      this.cramQ = this.cramQ.filter((x) => x !== card.id);
      const a = this.active.find((x) => x.cardId === card.id);
      if (G === 1) {
        if (a) a.dueAt = this.counter + FAIL_GAP;
        else this.active.push({ cardId: card.id, kind: 'cram', steps: [it.qtype], dueAt: this.counter + FAIL_GAP, done: 0, fails: 1, extra: 0 });
      } else {
        if (a) this.active = this.active.filter((x) => x !== a);
        this.completed++;
      }
      card.cramCount = (card.cramCount || 0) + 1;
    } else if (it.kind === 'secondary') {
      // 科学二次学习：答错进入 3 步重学，模糊追加 1 轮间隔巩固，认识平滑强化稳定度
      this.secondaryQ = this.secondaryQ.filter((x) => x !== card.id);
      this.poppedReviews++;
      elapsed = Math.max(0, today - U.dayIndex(card.last || now, this.app.settings.dayStart));
      const m = fs.next(card, G, elapsed);
      card.S = m.S; card.D = m.D; card.last = now; card.reps = (card.reps || 0) + 1;
      st.reviewCount++;
      this.app.bumpDay({ reviews: 1, ok: G > 1 ? 1 : 0 });
      if (G === 1) {
        card.lapses = (card.lapses || 0) + 1;
        st.lapses++;
        card.state = 'relearning';
        const steps = RELEARN_STEPS.slice();
        card.pendingSteps = steps.slice();
        card.dueDay = today;
        this.active.push({ cardId: card.id, kind: 'relearn', steps, dueAt: this.counter + FAIL_GAP, done: 0, fails: 0, extra: 0 });
        const th = this.app.settings.leechThreshold || 5;
        if (card.lapses >= th && !card.leech) { card.leech = true; out.leech = true; st.leeches.push(card.id); }
      } else if (G === 2) {
        // 模糊的已学词不草率放过：8 词后追加 1 轮中→英或拼写巩固
        const step = it.qtype === 'ce' ? 'spell' : 'ce';
        card.state = 'relearning';
        card.pendingSteps = [step];
        card.dueDay = today;
        this.active.push({ cardId: card.id, kind: 'relearn', steps: [step], dueAt: this.counter + GAPS[0], done: 0, fails: 0, extra: 0 });
      } else {
        if (card.state === 'review') {
          const ivl = fs.interval(card.S);
          card.ivl = ivl;
          card.dueDay = Math.max(card.dueDay || today + 1, today + Math.min(ivl, elapsed === 0 ? Math.max(1, card.ivl || 1) : ivl));
          out.interval = card.dueDay - today;
        }
        this.completed++;
        out.graduated = true;
      }
    } else if (it.kind === 'intro') {
      this.newQ = this.newQ.filter((x) => x !== card.id);
      this.poppedNews++;
      this.sinceNew = 0;
      const m = fs.init(G);
      card.S = m.S; card.D = m.D; card.last = now; card.reps = 1; card.lapses = 0;
      card.firstSeenDay = today;
      st.newCount++;
      this.app.bumpDay({ newCount: 1 });
      const steps = LEARN_STEPS[G].slice();
      if (!steps.length) { out.interval = this._graduate(card, today); out.graduated = true; }
      else {
        card.state = 'learning';
        card.pendingSteps = steps.slice();
        card.dueDay = today;
        this.active.push({ cardId: card.id, kind: 'learn', steps, dueAt: this.counter + GAPS[0], done: 0, fails: 0, extra: 0 });
      }
    } else if (it.kind === 'review') {
      this.reviewQ = this.reviewQ.filter((x) => x !== card.id);
      this.poppedReviews++;
      this.sinceNew++;
      elapsed = Math.max(0, today - U.dayIndex(card.last || now, this.app.settings.dayStart));
      const m = fs.next(card, G, elapsed);
      card.S = m.S; card.D = m.D; card.last = now; card.reps = (card.reps || 0) + 1;
      st.reviewCount++;
      this.app.bumpDay({ reviews: 1, ok: G > 1 ? 1 : 0 });
      if (G === 1) {
        card.lapses = (card.lapses || 0) + 1;
        st.lapses++;
        card.state = 'relearning';
        const steps = RELEARN_STEPS.slice();
        card.pendingSteps = steps.slice();
        card.dueDay = today;
        this.active.push({ cardId: card.id, kind: 'relearn', steps, dueAt: this.counter + FAIL_GAP, done: 0, fails: 0, extra: 0 });
        const th = this.app.settings.leechThreshold || 5;
        if (card.lapses >= th && !card.leech) { card.leech = true; out.leech = true; st.leeches.push(card.id); }
      } else if (G === 2) {
        // 复习时感觉模糊：本轮 8 词后再追加 1 轮主动提取巩固，彻底扎牢再毕业
        const step = it.qtype === 'ce' ? 'spell' : 'ce';
        card.state = 'relearning';
        card.pendingSteps = [step];
        card.dueDay = today;
        this.active.push({ cardId: card.id, kind: 'relearn', steps: [step], dueAt: this.counter + GAPS[0], done: 0, fails: 0, extra: 0 });
      } else { out.interval = this._graduate(card, today); out.graduated = true; }
    } else {
      // learn / relearn 会话内步骤
      const a = this.active.find((x) => x.cardId === card.id);
      elapsed = Math.max(0, today - U.dayIndex(card.last || now, this.app.settings.dayStart));
      const m = fs.next(card, G, elapsed);
      card.S = m.S; card.D = m.D; card.last = now; card.reps = (card.reps || 0) + 1;
      if (a) {
        if (G >= 2) { a.steps.shift(); a.done++; }
        else {
          a.fails++;
          // 拼写失败：插回一步「中→英辨析」做脚手架，再挑战拼写
          if (a.extra < 2 && a.steps[0] === 'spell' && a.steps.indexOf('ce') < 0) { a.steps.unshift('ce'); a.extra++; }
        }
        if (!a.steps.length) {
          this.active = this.active.filter((x) => x !== a);
          out.interval = this._graduate(card, today);
          out.graduated = true;
        } else {
          a.dueAt = this.counter + (G >= 2 ? GAPS[Math.min(a.done, GAPS.length - 1)] : FAIL_GAP);
          card.pendingSteps = a.steps.slice();
        }
      } else {
        out.interval = this._graduate(card, today);
        out.graduated = true;
      }
    }

    this.lastId = card.id;
    this.counter++;
    this.undoStack.push(snap);
    if (this.undoStack.length > 30) this.undoStack.shift();
    this.app.saveCard(card);
    if (this.mode !== 'cram') {
      snap.logPromise = this.app.addLog({
        cardId: card.id, ts: now, day: today, kind: it.kind, qtype: it.qtype, rating: G, ms,
        elapsed, sBefore: before.S || 0, dBefore: before.D || 0, s: card.S, d: card.D,
      });
    }
    this.current = null;
    return out;
  };

  VT.Session = Session;
  VT.quiz = { clozeInfo, checkSpelling, spellTargets, buildOptions, similarity, TYPE_LABEL, LEARN_STEPS, GAPS };
})();
