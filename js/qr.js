/* ============================================================================
   离线纯 JS 二维码生成器（ISO/IEC 18004 标准，Byte 模式，纠错等级 L，支持 V1–V22）
   零外部依赖，直接输出清晰纯黑白 SVG，完美适配手机/微信原生扫码
   ============================================================================ */
(function () {
  'use strict';
  const VT = (window.VT = window.VT || {});

  // GF(256) 对数与反对数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1];
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return rem;
  }

  // EC Level L 块参数表（Version 1..22）：[totalCodewords, ecPerBlock, numBlocks]
  // 每版本总码字、每块纠错码字数、总块数（短块在前、长块多1字节在后，严格符合 ISO/IEC 18004 表9）
  const EC_L = [
    null,
    [26, 7, 1],     // V1
    [44, 10, 1],    // V2
    [70, 15, 1],    // V3
    [100, 20, 1],   // V4
    [134, 26, 1],   // V5
    [172, 18, 2],   // V6
    [196, 20, 2],   // V7
    [242, 24, 2],   // V8
    [292, 30, 2],   // V9
    [346, 18, 4],   // V10
    [404, 20, 4],   // V11
    [466, 24, 4],   // V12
    [532, 26, 4],   // V13
    [581, 30, 4],   // V14
    [655, 22, 6],   // V15
    [733, 24, 6],   // V16
    [815, 28, 6],   // V17
    [901, 30, 6],   // V18
    [991, 28, 7],   // V19
    [1085, 28, 8],  // V20
    [1156, 28, 8],  // V21
    [1258, 28, 9],  // V22
  ];

  // 对齐图形中心坐标表（Version 1..22）
  const ALIGN = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70],
    [6, 26, 50, 74],
    [6, 30, 54, 78],
    [6, 30, 56, 82],
    [6, 30, 58, 86],
    [6, 34, 62, 90],
    [6, 28, 50, 72, 94],
    [6, 26, 50, 74, 98],
  ];

  function dataCapacityBytes(ver) {
    const [total, ecPer, blocks] = EC_L[ver];
    return total - ecPer * blocks;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v < EC_L.length; v++) {
      const capBits = dataCapacityBytes(v) * 8;
      const ccBits = v < 10 ? 8 : 16;
      const needed = 4 + ccBits + byteLen * 8;
      if (needed <= capBits) return v;
    }
    return -1;
  }

  function buildCodewords(bytes, ver) {
    const [total, ecPer, numBlocks] = EC_L[ver];
    const dataCap = total - ecPer * numBlocks;
    const ccBits = ver < 10 ? 8 : 16;

    // 1. 组装比特流：模式 0100 (Byte) + 长度 + 数据 + 终止符 + 字节对齐 + 交替补齐
    const bits = [];
    const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(bytes.length, ccBits);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
    const maxBits = dataCap * 8;
    const term = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCW = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataCW.push(b);
    }
    const pads = [0xec, 0x11];
    let pi = 0;
    while (dataCW.length < dataCap) dataCW.push(pads[pi++ & 1]);

    // 2. 按 ISO 块划分计算 RS 纠错码并交错
    const shortDataLen = Math.floor(dataCap / numBlocks);
    const numLong = dataCap % numBlocks;
    const numShort = numBlocks - numLong;
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < numBlocks; b++) {
      const len = shortDataLen + (b >= numShort ? 1 : 0);
      const blk = dataCW.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPer));
    }

    const out = [];
    const maxDataLen = shortDataLen + (numLong > 0 ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < numBlocks; b++) if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < ecPer; i++) {
      for (let b = 0; b < numBlocks; b++) out.push(ecBlocks[b][i]);
    }
    return out;
  }

  function encodeMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    const ver = pickVersion(bytes.length);
    if (ver < 0) return null;

    const size = ver * 4 + 17;
    const mod = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setF = (r, c, dark) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      mod[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    };

    // 定位图形（3 个角）+ 分隔符
    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          setF(r, c, dist !== 2 && dist !== 4);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // 对齐图形
    const al = ALIGN[ver];
    for (let i = 0; i < al.length; i++) {
      for (let j = 0; j < al.length; j++) {
        const r0 = al[i], c0 = al[j];
        if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setF(r0 + dr, c0 + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    // 定时线
    for (let i = 8; i < size - 8; i++) {
      if (!isFunc[6][i]) setF(6, i, i % 2 === 0);
      if (!isFunc[i][6]) setF(i, 6, i % 2 === 0);
    }

    // 暗模块与格式保留区
    setF(size - 8, 8, 1);
    for (let i = 0; i <= 8; i++) {
      if (!isFunc[8][i]) setF(8, i, 0);
      if (!isFunc[i][8]) setF(i, 8, 0);
    }
    for (let i = size - 8; i < size; i++) {
      if (!isFunc[8][i]) setF(8, i, 0);
      if (!isFunc[i][8]) setF(i, 8, 0);
    }

    // Version >= 7 版本信息（BCH 18-bit）
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
      const bits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const dark = (bits >> i) & 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setF(a, b, dark);
        setF(b, a, dark);
      }
    }

    // 写入数据与纠错码比特（蛇形右到左）
    const cw = buildCodewords(bytes, ver);
    let bitIdx = 0;
    const totalBits = cw.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      // 规范：最右侧双列 (size-1, size-2) 向上，依次交替
      const colPairIdx = (right > 6 ? size - 1 - right : size - 2 - right) >> 1;
      const goUp = (colPairIdx & 1) === 0;
      for (let step = 0; step < size; step++) {
        const r = goUp ? size - 1 - step : step;
        for (let k = 0; k < 2; k++) {
          const c = right - k;
          if (!isFunc[r][c]) {
            let dark = 0;
            if (bitIdx < totalBits) {
              dark = (cw[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            mod[r][c] = dark;
          }
        }
      }
    }

    // 选择最优掩码（0..7）并写入 15-bit 格式信息（EC L = 01）
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r, c) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    const writeFormat = (grid, mask) => {
      const data = (0b01 << 3) | mask; // EC Level L = 01
      let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
      const bits = ((data << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) grid[i][8] = (bits >> i) & 1;
      grid[7][8] = (bits >> 6) & 1;
      grid[8][8] = (bits >> 7) & 1;
      grid[8][7] = (bits >> 8) & 1;
      for (let i = 9; i < 15; i++) grid[8][14 - i] = (bits >> i) & 1;
      for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = (bits >> i) & 1;
      for (let i = 8; i < 15; i++) grid[size - 15 + i][8] = (bits >> i) & 1;
      grid[size - 8][8] = 1;
    };

    const penalty = (grid) => {
      let score = 0;
      // 规则 1：同行/列连续 5+ 同色
      for (let r = 0; r < size; r++) {
        let runR = 1, runC = 1;
        for (let i = 1; i < size; i++) {
          if (grid[r][i] === grid[r][i - 1]) { runR++; if (runR === 5) score += 3; else if (runR > 5) score++; } else runR = 1;
          if (grid[i][r] === grid[i - 1][r]) { runC++; if (runC === 5) score += 3; else if (runC > 5) score++; } else runC = 1;
        }
      }
      // 规则 2：2x2 同色块
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = grid[r][c];
          if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
        }
      }
      // 规则 4：暗模块比例偏离 50%
      let darks = 0;
      for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (grid[r][c]) darks++;
      score += Math.floor(Math.abs(darks * 20 - size * size * 10) / (size * size)) * 10;
      return score;
    };

    let bestGrid = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const fn = maskFn[m];
      const g = mod.map((row, r) => {
        const copy = new Uint8Array(row);
        for (let c = 0; c < size; c++) if (!isFunc[r][c] && fn(r, c)) copy[c] ^= 1;
        return copy;
      });
      writeFormat(g, m);
      const sc = penalty(g);
      if (sc < bestScore) { bestScore = sc; bestGrid = g; }
    }
    return { size, grid: bestGrid, version: ver };
  }

  function toSVG(text, px) {
    const res = encodeMatrix(text);
    if (!res) return null;
    const { size, grid } = res;
    const quiet = 4;
    const dim = size + quiet * 2;
    const parts = [];
    for (let r = 0; r < size; r++) {
      let c = 0;
      while (c < size) {
        if (!grid[r][c]) { c++; continue; }
        let start = c;
        while (c < size && grid[r][c]) c++;
        parts.push(`M${start + quiet},${r + quiet}h${c - start}v1h-${c - start}z`);
      }
    }
    const sz = px || 220;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${sz}" height="${sz}" shape-rendering="crispEdges" role="img" aria-label="同步二维码"><rect width="${dim}" height="${dim}" fill="#FFFFFF"/><path d="${parts.join('')}" fill="#0A0A0A"/></svg>`;
  }

  VT.qr = { encodeMatrix, toSVG, maxBytes: 1000 };
})();
