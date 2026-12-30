/* ============================================================================
   词表解析器：把各种格式的「大学英语单词表」解析成 {word, phonetic, pos, meaning, example, ...}
   支持：TXT / CSV / TSV / Markdown / Excel(.xlsx) / Word(.docx) / PDF(文字版) / 直接粘贴
   常见行格式（均可自动识别）：
     abandon /əˈbændən/ v. 放弃；抛弃
     1. abandon [ə'bændən] vt. 放弃
     abandon v.放弃，抛弃
     abandon  放弃
     abandon|/əˈbændən/|v.|放弃
     abandon,放弃            （CSV / Excel 列，支持表头：单词/音标/词性/释义/例句/单元）
     Unit 1                  （单元标题，自动作为后续单词的单元标签）
   ============================================================================ */
(function () {
  'use strict';
  const VT = (window.VT = window.VT || {});
  const U = VT.util;

  const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
  const MEANING_START_RE = /[\u3400-\u9fff\uf900-\ufaff\uff08\u3010\u300a\uff1a\uff0c\u2026]/; // 中文或 （【《：，…
  const ATOM = '(?:n|vt|vi|v|adj|adv|ad|a|prep|conj|pron|num|art|interj|int|aux|abbr|pl|det|phr|phrase|modal)';
  const POS_FULL_RE = new RegExp('^[(（\\[]?' + ATOM + '\\.(?:\\s*[/&,，、]?\\s*' + ATOM + '\\.)*[)）\\]]?$', 'i');
  const POS_LEAD_RE = new RegExp('^\\s*((?:' + ATOM + '\\.\\s*[/&,，、]?\\s*)+)', 'i');
  const UNIT_RE = /^\s*(?:(?:unit|lesson|module|chapter|part|list|book|section|day|week|text)\s*(?:\d+[A-Za-z]?|[IVXivx]+|one|two|three|four|five|six|seven|eight|nine|ten|[一二三四五六七八九十]+)(?![A-Za-z])|第\s*[\d一二三四五六七八九十百]+\s*(?:单元|课|章|讲|部分|周|天|组|篇))/i;
  const WORD_OK_RE = /^[A-Za-z(][A-Za-z\s'’\-.()\/…,&!?]*$/;
  const PHON_RE = /(\/[^\/\u3400-\u9fff]{1,60}\/|\[[^\]\u3400-\u9fff]{1,60}\]|［[^］]{1,60}］)/g;
  const IPA_HINT = /[əæʃʒθðŋɪʊʌɔɑɜːˈˌ':ɒɛʤʧ]/;
  const SENT_RE = /([A-Z][A-Za-z'’,;:\-]*(?:\s+[A-Za-z0-9'’,;:\-"“”()]+){3,}[.!?](?:["”])?)/;
  const GAP = '\u2003\u2003'; // PDF 大间距标记（用于拆分双栏词表）

  function cleanWord(w) {
    return String(w || '')
      .replace(/[\s\-–—:：=,，;；|*★☆]+$/, '')
      .replace(/^[\s\-–—:：=*★☆]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function cleanMeaning(m) {
    return String(m || '')
      .replace(/^[\s\-–—:：=,，;；|]+/, '')
      .replace(/\s+/g, ' ')
      .replace(/[\s;；,，]+$/, '')
      .trim();
  }
  function isWordLike(w) {
    if (!w || w.length > 60 || !/[A-Za-z]/.test(w)) return false;
    if (!WORD_OK_RE.test(w)) return false;
    return w.split(/\s+/).length <= 8;
  }
  function isSentence(s) {
    const t = s.trim();
    return /^[A-Z"“]/.test(t) && t.split(/\s+/).length >= 4 && /[.!?]["”]?$/.test(t) && !CJK_RE.test(t);
  }
  function splitPosFromMeaning(m) {
    const mm = String(m || '').match(POS_LEAD_RE);
    if (mm && mm[1].trim()) return { pos: mm[1].replace(/\s+/g, '').replace(/[,，、]$/, ''), meaning: m.slice(mm[0].length).trim() };
    return { pos: '', meaning: m };
  }
  function pullExample(meaning) {
    const m = meaning.match(SENT_RE);
    if (!m) return { meaning, example: '', exampleCn: '' };
    const idx = meaning.indexOf(m[1]);
    const before = meaning.slice(0, idx);
    const after = meaning.slice(idx + m[1].length).trim();
    if (!CJK_RE.test(before)) return { meaning, example: '', exampleCn: '' };
    return {
      meaning: cleanMeaning(before.replace(/(?:例句?|eg|e\.g\.|如)[:：]?\s*$/i, '')),
      example: m[1].trim(),
      exampleCn: CJK_RE.test(after) ? cleanMeaning(after) : '',
    };
  }

  /** 解析一行自由格式文本 */
  function parseFreeLine(raw) {
    let line = String(raw || '').replace(/[\u00a0\u3000\t]/g, ' ').trim();
    line = line.replace(/^[★☆▲△※#*]+\s*/, '');
    line = line.replace(/^\(?\d{1,5}\s*[.、)）:：]?\s*(?=[A-Za-z(])/, '');
    line = line.replace(/^[•·▪●○◆\-–]\s*(?=[A-Za-z])/, '');
    if (!/^[A-Za-z(]/.test(line)) return null;

    // 1) 音标
    let phonetic = '';
    PHON_RE.lastIndex = 0;
    let pm;
    const firstCJK = line.search(MEANING_START_RE);
    while ((pm = PHON_RE.exec(line))) {
      if (firstCJK >= 0 && pm.index > firstCJK) break;
      const inner = pm[1].slice(1, -1).trim();
      if (!inner || POS_FULL_RE.test(inner + (inner.endsWith('.') ? '' : '.')) && /\./.test(inner)) continue;
      if (/\./.test(inner) && !IPA_HINT.test(inner)) continue;
      if (inner.split(/\s+/).length > 6) continue;
      phonetic = pm[1].replace(/^［/, '[').replace(/］$/, ']');
      line = (line.slice(0, pm.index) + ' ' + line.slice(pm.index + pm[1].length)).replace(/\s+/g, ' ').trim();
      break;
    }

    // 2) 英文头部 / 中文释义
    const ci = line.search(MEANING_START_RE);
    let head = ci >= 0 ? line.slice(0, ci) : line;
    let tail = ci >= 0 ? line.slice(ci) : '';

    // 3) 头部切出单词与词性
    const tokens = head.trim().split(/\s+/).filter(Boolean);
    let k = tokens.findIndex((t, i) => i > 0 && POS_FULL_RE.test(t));
    let pos = '';
    let extra = '';
    let wordTokens = tokens;
    if (k > 0) {
      wordTokens = tokens.slice(0, k);
      let j = k;
      const posParts = [];
      while (j < tokens.length && (POS_FULL_RE.test(tokens[j]) || /^[/&,，、]$/.test(tokens[j]))) { posParts.push(tokens[j]); j++; }
      pos = posParts.join('').replace(/[()（）\[\]]/g, '');
      extra = tokens.slice(j).join(' ');
    } else {
      // 处理 "abandon v.放弃" 中被切到 tail 前的 "v." 已经在 tokens 中；或 "word - meaning(en)"
      const dashIdx = tokens.findIndex((t) => /^[-–—=:：]$/.test(t));
      if (dashIdx > 0) { wordTokens = tokens.slice(0, dashIdx); extra = tokens.slice(dashIdx + 1).join(' '); }
    }
    const word = cleanWord(wordTokens.join(' '));
    if (!isWordLike(word)) return null;

    let meaning = cleanMeaning((extra ? extra + ' ' : '') + tail);
    if (!pos) {
      const sp = splitPosFromMeaning(meaning);
      if (sp.pos) { pos = sp.pos; meaning = cleanMeaning(sp.meaning); }
    }
    const ex = pullExample(meaning);
    return { word, phonetic, pos, meaning: ex.meaning, example: ex.example, exampleCn: ex.exampleCn };
  }

  /* ---------------- CSV / 列格式 ---------------- */
  function parseCSV(text, delim) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"' && cell === '') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  const HEADER_MAP = [
    ['word', /^(word|words|单词|英文|英语|词汇|词语|vocabulary|vocab|term|english|headword|词条)$/i],
    ['phonetic', /^(phonetic|phonetics|ipa|音标|发音|pronunciation|美音|英音)$/i],
    ['pos', /^(pos|词性|part of speech|class)$/i],
    ['meaning', /^(meaning|meanings|释义|中文|中文释义|词义|解释|翻译|translation|definition|chinese|意思|含义|汉语)$/i],
    ['example', /^(example|examples|例句|sentence|英文例句)$/i],
    ['exampleCn', /^(例句翻译|例句释义|例句中文|example translation|中文例句)$/i],
    ['unit', /^(unit|单元|课|课文|lesson|章节|chapter|list|分组)$/i],
    ['note', /^(note|notes|备注|助记|记忆|联想|mnemonic|词根|词根词缀)$/i],
  ];
  function detectHeader(row) {
    const map = {};
    let hits = 0;
    row.forEach((c, i) => {
      const v = String(c || '').trim();
      for (const [f, re] of HEADER_MAP) if (re.test(v) && map[f] == null) { map[f] = i; hits++; break; }
    });
    return hits >= 2 || (hits >= 1 && map.word != null) ? map : null;
  }
  function inferColumns(rows) {
    const sample = rows.slice(0, 60);
    const ncol = Math.max(...sample.map((r) => r.length));
    const st = [];
    for (let c = 0; c < ncol; c++) {
      let n = 0, word = 0, phon = 0, pos = 0, cjk = 0, sent = 0, num = 0;
      for (const r of sample) {
        const v = String(r[c] || '').trim();
        if (!v) continue;
        n++;
        if (/^\d+[.)]?$/.test(v)) num++;
        else if (/^[\/\[［].*[\/\]］]$/.test(v)) phon++;
        else if (POS_FULL_RE.test(v)) pos++;
        else if (CJK_RE.test(v)) cjk++;
        else if (isSentence(v)) sent++;
        else if (isWordLike(v)) word++;
      }
      n = n || 1;
      st.push({ word: word / n, phon: phon / n, pos: pos / n, cjk: cjk / n, sent: sent / n, num: num / n });
    }
    const map = {};
    const take = (field, key, th) => {
      for (let c = 0; c < st.length; c++) {
        if (Object.values(map).includes(c)) continue;
        if (st[c][key] >= th) { map[field] = c; return; }
      }
    };
    take('word', 'word', 0.5);
    take('phonetic', 'phon', 0.4);
    take('pos', 'pos', 0.4);
    take('meaning', 'cjk', 0.4);
    take('example', 'sent', 0.4);
    if (map.example != null) take('exampleCn', 'cjk', 0.4);
    return map.word != null ? map : null;
  }
  function rowToEntry(r, map) {
    const g = (f) => (map[f] != null ? String(r[map[f]] == null ? '' : r[map[f]]).trim() : '');
    let word = g('word');
    let phonetic = g('phonetic');
    let pos = g('pos');
    let meaning = g('meaning');
    if (!isWordLike(cleanWord(word))) {
      const fl = parseFreeLine(r.filter((x) => String(x || '').trim()).join(' '));
      if (!fl) return null;
      return Object.assign(fl, { unit: g('unit'), note: g('note') });
    }
    word = cleanWord(word);
    if (!phonetic) {
      const m = word.match(/\s*(\/[^\/]+\/|\[[^\]]+\])\s*/);
      if (m && IPA_HINT.test(m[1])) { phonetic = m[1]; word = cleanWord(word.replace(m[0], ' ')); }
    }
    if (!pos) { const sp = splitPosFromMeaning(meaning); pos = sp.pos; meaning = sp.meaning; }
    if (phonetic && !/^[\/\[]/.test(phonetic)) phonetic = '/' + phonetic + '/';
    return {
      word, phonetic, pos: pos.replace(/\s+/g, ''), meaning: cleanMeaning(meaning),
      example: g('example'), exampleCn: g('exampleCn'), unit: g('unit'), note: g('note'),
    };
  }

  /* ---------------- 主入口：解析文本 ---------------- */
  function parseRows(rows, opts, result, ctx) {
    rows = rows.filter((r) => r.some((c) => String(c || '').trim()));
    if (!rows.length) return;
    let map = detectHeader(rows[0]);
    let start = 0;
    if (map) start = 1;
    else map = inferColumns(rows);
    for (let i = start; i < rows.length; i++) {
      const r = rows[i];
      const joined = r.map((c) => String(c || '').trim()).filter(Boolean).join(' ');
      if (opts.detectUnits !== false && UNIT_RE.test(joined) && joined.length < 60 &&
          r.filter((c) => String(c || '').trim()).length <= 2 && !parseFreeLineStrict(joined)) {
        ctx.unit = joined.trim();
        continue;
      }
      const e = map ? rowToEntry(r, map) : parseFreeLine(joined);
      if (e) pushEntry(e, result, ctx);
      else attachContinuation(joined, result, ctx);
    }
  }
  /** 单元标题与 "unit n. 单元" 这样的单词区分 */
  function parseFreeLineStrict(s) {
    const e = parseFreeLine(s);
    return e && e.pos ? e : null;
  }
  function pushEntry(e, result, ctx) {
    if (!e.unit && ctx.unit) e.unit = ctx.unit;
    result.entries.push(e);
    ctx.last = e;
  }
  function attachContinuation(line, result, ctx) {
    const t = String(line || '').trim();
    if (!t) return;
    const last = ctx.last;
    if (last && CJK_RE.test(t) && !/^[A-Za-z]/.test(t)) {
      if (!last.meaning) {
        const sp = splitPosFromMeaning(t);
        if (sp.pos && !last.pos) last.pos = sp.pos;
        last.meaning = cleanMeaning(sp.pos ? sp.meaning : t);
      } else if (last.example && !last.exampleCn) last.exampleCn = cleanMeaning(t);
      else last.meaning = cleanMeaning(last.meaning + '；' + t);
      return;
    }
    if (last && isSentence(t) && !last.example) { last.example = t; return; }
    if (/[A-Za-z]/.test(t) && t.length > 1 && !/^\d+$/.test(t) && !/^(page|第)\s*\d+/i.test(t)) result.skipped.push(t);
  }

  function parseText(text, opts) {
    opts = opts || {};
    const result = { entries: [], skipped: [] };
    const ctx = { unit: opts.unit || '', last: null };
    let lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');

    // PDF 双栏：一行中用大间距分开的多个「英文 + 中文」片段拆成多行
    lines = lines.flatMap((l) => {
      if (l.indexOf(GAP) < 0) return [l];
      const segs = l.split(/\u2003{2,}/).map((s) => s.trim()).filter(Boolean);
      const multi = segs.length > 1 && segs.filter((s) => /^[\d.\s]*[A-Za-z]/.test(s) && CJK_RE.test(s)).length >= 2;
      return multi ? segs : [segs.join(' ')];
    });

    const nonEmpty = lines.filter((l) => l.trim());
    const ext = (opts.ext || '').toLowerCase();
    const tabLines = nonEmpty.filter((l) => l.indexOf('\t') >= 0).length;
    const pipeLines = nonEmpty.filter((l) => (l.match(/\|/g) || []).length >= 1 && !/^\s*\|?\s*:?-{3,}/.test(l)).length;
    let delim = null;
    if (ext === 'csv') delim = ',';
    else if (ext === 'tsv' || (nonEmpty.length && tabLines / nonEmpty.length >= 0.5)) delim = '\t';
    else if (nonEmpty.length && pipeLines / nonEmpty.length >= 0.6) delim = '|';
    else if (nonEmpty.length >= 2) {
      // 有 CSV 表头（如 word,meaning）
      const first = nonEmpty[0].split(',');
      if (first.length >= 2 && detectHeader(first)) delim = ',';
    }

    if (delim) {
      let rows;
      if (delim === ',') rows = parseCSV(lines.join('\n'), ',');
      else rows = lines.map((l) => {
        let cells = l.split(delim);
        if (delim === '|') { // Markdown 表格
          if (/^\s*\|?\s*:?-{3,}/.test(l)) return [];
          if (/^\s*\|/.test(l)) cells = cells.slice(1);
          if (/\|\s*$/.test(l)) cells = cells.slice(0, -1);
        }
        return cells.map((c) => c.trim());
      });
      // 逐段处理：单列行（单元标题等）与多列行混合
      const block = [];
      const flush = () => { if (block.length) { parseRows(block.splice(0), opts, result, ctx); } };
      for (const r of rows) {
        const filled = r.filter((c) => String(c || '').trim());
        if (filled.length <= 1) {
          flush();
          const s = (filled[0] || '').trim();
          if (!s) continue;
          if (opts.detectUnits !== false && UNIT_RE.test(s) && s.length < 60 && !parseFreeLineStrict(s)) { ctx.unit = s; continue; }
          const e = parseFreeLine(s);
          if (e) pushEntry(e, result, ctx); else attachContinuation(s, result, ctx);
        } else block.push(r);
      }
      flush();
    } else {
      for (const raw of lines) {
        const s = raw.replace(/\t/g, ' ').trim();
        if (!s) continue;
        if (opts.detectUnits !== false && UNIT_RE.test(s) && s.length < 60 && !parseFreeLineStrict(s)) { ctx.unit = s.replace(/\s+/g, ' '); continue; }
        if (/^\s*\|?\s*:?-{3,}/.test(s)) continue;
        const e = parseFreeLine(s);
        if (e) pushEntry(e, result, ctx);
        else attachContinuation(s, result, ctx);
      }
    }
    return result;
  }

  /** 去重 + 统计 */
  function dedupe(entries) {
    const seen = new Map();
    const out = [];
    let dup = 0;
    for (const e of entries) {
      const k = U.normWord(e.word);
      if (seen.has(k)) {
        const prev = seen.get(k);
        if (e.meaning && prev.meaning.indexOf(e.meaning) < 0) prev.meaning = prev.meaning ? prev.meaning + '；' + e.meaning : e.meaning;
        if (!prev.phonetic && e.phonetic) prev.phonetic = e.phonetic;
        if (!prev.pos && e.pos) prev.pos = e.pos;
        if (!prev.example && e.example) { prev.example = e.example; prev.exampleCn = e.exampleCn; }
        dup++;
        continue;
      }
      seen.set(k, e);
      out.push(e);
    }
    return { entries: out, dup };
  }

  /* ---------------- 内置词典（自动补全缺失的释义 / 音标） ---------------- */
  let dictMap = null;
  async function loadDict() {
    if (dictMap) return dictMap;
    if (!window.VT_DICT_RAW) await U.loadScript('./js/data/dict-cet.js');
    dictMap = new Map();
    String(window.VT_DICT_RAW || '').split(/\r?\n/).forEach((l) => {
      const p = l.split('|');
      if (p.length >= 4 && p[0].trim()) {
        const k = U.normWord(p[0]);
        if (!dictMap.has(k)) dictMap.set(k, { phonetic: p[1].trim(), pos: p[2].trim(), meaning: p[3].trim() });
      }
    });
    return dictMap;
  }
  async function autofill(entries) {
    const need = entries.filter((e) => !e.meaning || !e.phonetic);
    if (!need.length) return 0;
    const map = await loadDict();
    let n = 0;
    for (const e of need) {
      const d = map.get(U.normWord(e.word));
      if (!d) continue;
      let used = false;
      if (!e.meaning) { e.meaning = d.meaning; used = true; if (!e.pos) e.pos = d.pos; }
      if (!e.phonetic && d.phonetic) { e.phonetic = d.phonetic; used = true; }
      if (used) { e.autofilled = true; n++; }
    }
    return n;
  }

  /* ---------------- 文件读取 ---------------- */
  function decodeText(buf) {
    const b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf).replace(/^\uFEFF/, '');
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buf).replace(/^\uFEFF/, '');
    let t = new TextDecoder('utf-8').decode(buf);
    const bad = (s) => (s.match(/\uFFFD/g) || []).length;
    if (bad(t) > 0) {
      try {
        const g = new TextDecoder('gb18030').decode(buf);
        if (bad(g) < bad(t)) t = g;
      } catch (e) { /* 不支持 gb18030 时保持 utf-8 */ }
    }
    return t.replace(/^\uFEFF/, '');
  }

  const byTag = (el, tag) => Array.from(el.getElementsByTagNameNS('*', tag));
  function colIndex(ref) {
    const m = /^([A-Z]+)/.exec(ref || '');
    if (!m) return -1;
    let n = 0;
    for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }

  async function readXlsx(file) {
    await U.loadScript('./vendor/jszip.min.js');
    const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
    const xp = new DOMParser();
    const load = async (p) => { const f = zip.file(p); return f ? xp.parseFromString(await f.async('string'), 'application/xml') : null; };
    const ss = await load('xl/sharedStrings.xml');
    const shared = ss ? byTag(ss, 'si').map((si) => byTag(si, 't').filter((t) => !t.closest || !hasAncestor(t, 'rPh')).map((t) => t.textContent).join('')) : [];
    const wb = await load('xl/workbook.xml');
    const rels = await load('xl/_rels/workbook.xml.rels');
    const relMap = {};
    if (rels) byTag(rels, 'Relationship').forEach((r) => { relMap[r.getAttribute('Id')] = r.getAttribute('Target'); });
    let sheets = [];
    if (wb) {
      sheets = byTag(wb, 'sheet').map((s) => {
        const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        let target = relMap[rid] || '';
        target = target.replace(/^\/?xl\//, '').replace(/^\//, '');
        return { name: s.getAttribute('name'), path: target ? 'xl/' + target : '' };
      });
    }
    if (!sheets.length || sheets.some((s) => !s.path || !zip.file(s.path))) {
      sheets = Object.keys(zip.files).filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p))
        .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10))
        .map((p, i) => ({ name: 'Sheet' + (i + 1), path: p }));
    }
    const out = [];
    for (const sh of sheets) {
      const doc = await load(sh.path);
      if (!doc) continue;
      const rows = [];
      byTag(doc, 'row').forEach((rowEl) => {
        const row = [];
        byTag(rowEl, 'c').forEach((c, idx) => {
          const t = c.getAttribute('t');
          let ci = colIndex(c.getAttribute('r'));
          if (ci < 0) ci = idx;
          let v = '';
          if (t === 's') { const vEl = byTag(c, 'v')[0]; v = vEl ? shared[parseInt(vEl.textContent, 10)] || '' : ''; }
          else if (t === 'inlineStr') v = byTag(c, 't').map((x) => x.textContent).join('');
          else { const vEl = byTag(c, 'v')[0]; v = vEl ? vEl.textContent : ''; }
          row[ci] = v;
        });
        for (let i = 0; i < row.length; i++) if (row[i] == null) row[i] = '';
        rows.push(row);
      });
      if (rows.some((r) => r.some((c) => String(c).trim()))) out.push({ name: sh.name, rows });
    }
    return out;
  }
  function hasAncestor(el, local) {
    let p = el.parentNode;
    while (p && p.nodeType === 1) { if (p.localName === local) return true; p = p.parentNode; }
    return false;
  }

  async function readDocx(file) {
    await U.loadScript('./vendor/jszip.min.js');
    const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
    const f = zip.file('word/document.xml');
    if (!f) throw new Error('不是有效的 .docx 文件');
    const doc = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
    const body = byTag(doc, 'body')[0];
    const lines = [];
    const paraText = (p) => {
      let s = '';
      const walk = (n) => {
        for (const c of Array.from(n.childNodes)) {
          if (c.nodeType !== 1) continue;
          if (c.localName === 't') s += c.textContent;
          else if (c.localName === 'tab') s += ' ';
          else if (c.localName === 'br' || c.localName === 'cr') s += '\n';
          else walk(c);
        }
      };
      walk(p);
      return s;
    };
    const visit = (el) => {
      for (const c of Array.from(el.children)) {
        if (c.localName === 'p') paraText(c).split('\n').forEach((l) => lines.push(l));
        else if (c.localName === 'tbl') {
          byTag(c, 'tr').forEach((tr) => {
            const cells = Array.from(tr.children).filter((x) => x.localName === 'tc')
              .map((tc) => byTag(tc, 'p').map(paraText).join(' ').replace(/\s+/g, ' ').trim());
            lines.push(cells.join('\t'));
          });
        } else if (c.localName === 'sdt' || c.localName === 'sdtContent' || c.localName === 'customXml') visit(c);
      }
    };
    if (body) visit(body);
    return lines.join('\n');
  }

  async function readPdf(file, onProgress) {
    await U.loadScript('./vendor/pdf.min.js');
    const lib = window.pdfjsLib;
    if (!lib) throw new Error('PDF 解析组件加载失败');
    lib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.js';
    const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const out = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      if (onProgress) onProgress(p, pdf.numPages);
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const items = tc.items.filter((it) => it.str != null && it.transform).map((it) => ({
        s: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0, h: Math.abs(it.transform[3]) || it.height || 10,
      }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        if (!it.s.trim() && !it.w) continue;
        const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, Math.min(l.h, it.h) * 0.45));
        if (line) line.items.push(it);
        else lines.push({ y: it.y, h: it.h, items: [it] });
      }
      lines.sort((a, b) => b.y - a.y);
      for (const l of lines) {
        l.items.sort((a, b) => a.x - b.x);
        let s = '';
        let prevEnd = null;
        for (const it of l.items) {
          if (prevEnd != null) {
            const gap = it.x - prevEnd;
            const cw = Math.max(2, it.h * 0.5);
            if (gap > cw * 5) s += GAP;
            else if (gap > cw * 0.25 && !/\s$/.test(s) && !/^\s/.test(it.s)) s += ' ';
          }
          s += it.s;
          prevEnd = it.x + it.w;
        }
        out.push(s);
      }
    }
    return out.join('\n');
  }

  /** 读取文件 → 解析结果 */
  async function parseFile(file, opts) {
    opts = opts || {};
    const name = file.name || '';
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (ext === 'xls' || ext === 'doc') throw new Error('暂不支持旧版 .' + ext + '，请在 Office/WPS 中「另存为」.' + ext + 'x 或 CSV 后再导入');
    if (ext === 'xlsx') {
      const sheets = await readXlsx(file);
      const result = { entries: [], skipped: [] };
      const multi = sheets.length > 1;
      for (const sh of sheets) {
        const ctx = { unit: multi ? sh.name : '', last: null };
        const res = { entries: [], skipped: [] };
        // 复用 parseText 的分块逻辑：转为 TSV
        const tsv = sh.rows.map((r) => r.map((c) => String(c == null ? '' : c).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
        const r = parseText(tsv, Object.assign({}, opts, { ext: 'tsv', unit: ctx.unit }));
        res.entries = r.entries; res.skipped = r.skipped;
        result.entries.push(...res.entries);
        result.skipped.push(...res.skipped);
      }
      return result;
    }
    let text;
    if (ext === 'docx') text = await readDocx(file);
    else if (ext === 'pdf') {
      text = await readPdf(file, opts.onProgress);
      if (!text.replace(/\s/g, '')) throw new Error('这个 PDF 似乎是扫描图片，没有可提取的文字。请使用文字版 PDF，或把词表复制成文本粘贴导入');
    } else text = decodeText(await file.arrayBuffer());
    return parseText(text, Object.assign({}, opts, { ext }));
  }

  VT.parser = { parseText, parseFile, parseFreeLine, dedupe, autofill, loadDict, decodeText, _parseCSV: parseCSV };
})();
