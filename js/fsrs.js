/* ============================================================================
   FSRS-5 间隔重复调度器（Free Spaced Repetition Scheduler）
   ----------------------------------------------------------------------------
   三分量记忆模型（DSR）：
     D  Difficulty     难度 1~10
     S  Stability      稳定性：记忆保持率从 100% 降到 90% 所需的天数
     R  Retrievability 可提取性：此刻能回忆起来的概率
   遗忘曲线（幂函数）：R(t,S) = (1 + FACTOR·t/S)^DECAY，DECAY=-0.5，FACTOR=19/81
   下次间隔：在 R 恰好跌到「目标保持率」时安排复习（默认 90%）。
   默认参数来自 FSRS-5 在数亿条真实复习记录上的拟合结果（open-spaced-repetition）。
   ============================================================================ */
(function () {
  'use strict';
  const VT = (window.VT = window.VT || {});

  const DEFAULT_W = [
    0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
    1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
  ];
  const DECAY = -0.5;
  const FACTOR = 19 / 81; // 0.9^(1/DECAY) - 1
  const Rating = { Again: 1, Hard: 2, Good: 3, Easy: 4 };
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  function FSRS(opts) { this.setOptions(opts || {}); }

  FSRS.prototype.setOptions = function (o) {
    this.w = Array.isArray(o.w) && o.w.length === 19 && o.w.every((x) => isFinite(x)) ? o.w.map(Number) : DEFAULT_W.slice();
    this.retention = clamp(Number(o.retention) || 0.9, 0.7, 0.98);
    this.maxInterval = Math.max(1, Math.round(Number(o.maxInterval) || 365));
  };

  /** 经过 t 天后的回忆概率 */
  FSRS.prototype.retrievability = function (t, S) {
    if (!(S > 0)) return 0;
    return Math.pow(1 + (FACTOR * Math.max(0, t)) / S, DECAY);
  };

  FSRS.prototype.initStability = function (G) { return Math.max(this.w[G - 1], 0.1); };
  FSRS.prototype.initDifficulty = function (G) { return clamp(this.w[4] - Math.exp(this.w[5] * (G - 1)) + 1, 1, 10); };

  FSRS.prototype.nextDifficulty = function (D, G) {
    const w = this.w;
    const delta = -w[6] * (G - 3);
    const dp = D + (delta * (10 - D)) / 9; // 线性阻尼：越难越难再变难
    const target = this.initDifficulty(Rating.Easy);
    return clamp(w[7] * target + (1 - w[7]) * dp, 1, 10); // 均值回归，避免「难度地狱」
  };

  /** 成功回忆后的稳定性：R 越低（越接近遗忘时复习）增长越大 —— 期望难度效应 */
  FSRS.prototype.recallStability = function (D, S, R, G) {
    const w = this.w;
    const hard = G === Rating.Hard ? w[15] : 1;
    const easy = G === Rating.Easy ? w[16] : 1;
    return S * (1 + Math.exp(w[8]) * (11 - D) * Math.pow(S, -w[9]) * (Math.exp(w[10] * (1 - R)) - 1) * hard * easy);
  };

  /** 遗忘后的稳定性 */
  FSRS.prototype.forgetStability = function (D, S, R) {
    const w = this.w;
    const sf = w[11] * Math.pow(D, -w[12]) * (Math.pow(S + 1, w[13]) - 1) * Math.exp(w[14] * (1 - R));
    return Math.min(sf, S / Math.exp(w[17] * w[18]));
  };

  /** 同一天内的短时复习（FSRS-5 短期记忆项） */
  FSRS.prototype.shortTermStability = function (S, G) {
    return S * Math.exp(this.w[17] * (G - 3 + this.w[18]));
  };

  FSRS.prototype.init = function (G) {
    return { S: this.initStability(G), D: this.initDifficulty(G) };
  };

  /**
   * 计算一次复习后的新记忆状态
   * @param {{S:number,D:number}} mem 当前记忆
   * @param {number} G 评分 1-4
   * @param {number} elapsedDays 距上次复习的学习日天数（整数）
   */
  FSRS.prototype.next = function (mem, G, elapsedDays) {
    if (!(mem && mem.S > 0 && mem.D > 0)) {
      const m = this.init(G);
      return { S: m.S, D: m.D, R: 1 };
    }
    let S;
    let R = 1;
    if (elapsedDays <= 0) {
      S = this.shortTermStability(mem.S, G);
    } else {
      R = this.retrievability(elapsedDays, mem.S);
      S = G === Rating.Again ? this.forgetStability(mem.D, mem.S, R) : this.recallStability(mem.D, mem.S, R, G);
    }
    const D = this.nextDifficulty(mem.D, G);
    return { S: clamp(S, 0.01, 36500), D, R };
  };

  /** 根据稳定性计算下次复习间隔（天） */
  FSRS.prototype.interval = function (S) {
    const ivl = (S / FACTOR) * (Math.pow(this.retention, 1 / DECAY) - 1);
    return clamp(Math.round(ivl), 1, this.maxInterval);
  };

  FSRS.DEFAULT_W = DEFAULT_W;
  FSRS.Rating = Rating;
  VT.FSRS = FSRS;
})();
