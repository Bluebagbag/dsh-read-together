/**
 * dsh-read-together — 文本切分（纯函数，宿主与测试共用）
 * ════════════════════════════════════════════════════════════════════════
 * 目标：
 *   1. 先按章节标题切开（第X章 / 序章 / Chapter 1 / Markdown 标题）；
 *   2. 每章内部按句子切，再把句子攒成 200~300 字的「一节」；
 *   3. 句子绝不从中间切断；章节边界绝不跨越。
 *
 * 只有一种例外会超过 300 字：单独一句就比 300 字还长（网络小说里偶尔有）。
 * 与其把句子劈成两半，不如让这一节长一点 —— 阅读体验比字数指标重要。
 */

export const SEGMENT_MIN = 200
export const SEGMENT_MAX = 300;
/** 单句超过这个长度才在逗号处强制折断（不然一节会变成几千字）。 */
const HARD_SENTENCE_LIMIT = 1200;

const CJK_END = new Set(['。', '！', '？', '…', '‼', '⁉', '．']);
const ASCII_END = new Set(['!', '?', '.']);
const CLOSERS = new Set(['”', '’', '」', '』', '）', ')', '】', '》', '〉', ']', '］', '"', "'", '”']);
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'etc', 'e.g', 'i.e', 'no', 'fig']);

/** 统一换行、去控制字符、压掉多余空行。 */
export function normalizeText(input) {
  let text = String(input ?? '');
  text = text.replace(/\r\n?/g, '\n');
  text = text.replace(/\u00a0/g, ' ');
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  text = text.replace(/\t/g, '  ');
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \u3000]+$/g, ''))
    .join('\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function isCjkTerminator(ch) {
  return CJK_END.has(ch);
}

/**
 * 判断这一行的行尾是不是真的句末。
 * 英文的 "." 要排除 Mr. / 3.14 / e.g. 这类情况。
 */
function endsSentenceAt(text, index) {
  const ch = text[index];
  if (isCjkTerminator(ch)) return true;
  if (!ASCII_END.has(ch)) return false;
  const next = text[index + 1];
  if (next !== undefined && !/\s/.test(next)) {
    // "..." 后面直接接字的情况（中文全角省略号不走这里）
    if (!CLOSERS.has(next)) return false;
  }
  if (ch === '.') {
    const prev = text[index - 1] || '';
    if (/[0-9]/.test(prev)) return false;
    let start = index - 1;
    while (start >= 0 && /[A-Za-z.]/.test(text[start])) start -= 1;
    const word = text.slice(start + 1, index).toLowerCase();
    if (ABBREVIATIONS.has(word)) return false;
    // 后面紧跟小写字母，多半是网址 / 缩写
    let after = index + 1;
    while (after < text.length && /\s/.test(text[after])) after += 1;
    if (/[a-z]/.test(text[after] || '')) return false;
  }
  return true;
}

/**
 * 把一段（不含换行）切成句子。返回的每句都保留原标点。
 * @param {string} paragraph
 * @returns {string[]}
 */
export function splitSentences(paragraph) {
  const text = String(paragraph || '');
  const out = [];
  let buf = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    buf += ch;
    if (!endsSentenceAt(text, i)) continue;

    // 收掉紧跟的句末标点（……？ ！！）和右引号、右括号
    let j = i;
    for (;;) {
      const next = text[j + 1];
      if (next === undefined) break;
      if (isCjkTerminator(next) || ASCII_END.has(next)) {
        buf += next;
        j += 1;
        continue;
      }
      if (CLOSERS.has(next)) {
        buf += next;
        j += 1;
        continue;
      }
      break;
    }
    i = j;

    // 英文句号后面必须还有内容；中文可以不看后文直接断
    const sentence = buf.trim();
    if (sentence) out.push(sentence);
    buf = '';
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

/** 超长句（>HARD_SENTENCE_LIMIT）在逗号级别折开，尽量不硬切。 */
function splitLongSentence(sentence) {
  if (sentence.length <= HARD_SENTENCE_LIMIT) return [sentence];
  const parts = [];
  let rest = sentence;
  while (rest.length > HARD_SENTENCE_LIMIT) {
    const window = rest.slice(0, 700);
    let cut = -1;
    for (let i = window.length - 1; i >= 300; i -= 1) {
      if ('，、；：,;'.includes(window[i])) {
        cut = i + 1;
        break;
      }
    }
    if (cut < 0) cut = 600;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts;
}

/**
 * 一章的正文 → 若干节。
 * @param {string} body 章节正文（可含换行）
 * @returns {string[]}
 */
export function packChapter(body) {
  const paragraphs = String(body || '')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const segments = [];
  let buf = '';

  const close = () => {
    const text = buf.trim();
    if (text) segments.push(text);
    buf = '';
  };

  for (const paragraph of paragraphs) {
    const sentences = splitSentences(paragraph).flatMap(splitLongSentence);
    for (const sentence of sentences) {
      const gap = buf ? '\n\n' : '';
      // 加进去会超过上限，就先收掉这一节（除非这节还是空的）
      if (buf && buf.length + sentence.length + 2 > SEGMENT_MAX) close();
      buf += (buf ? gap : '') + sentence;
      if (buf.length >= SEGMENT_MIN) close();
    }
  }
  close();

  // 章尾太短的一段（<80 字）并回前一节，免得读者点一下只看到半行字。
  if (segments.length >= 2) {
    const last = segments[segments.length - 1];
    const prev = segments[segments.length - 2];
    if (last.length < 80 && prev.length + last.length + 2 <= SEGMENT_MAX + 20) {
      segments.splice(segments.length - 2, 2, prev + '\n\n' + last);
    }
  }
  return segments;
}

const HEADING_STOP = new Set(['的', '是', '在', '里', '就', '也', '都', '和', '与', '有', '没', '我', '你', '他', '她', '它', '这', '那', '又', '才', '还', '把', '被']);

/**
 * 这一行像不像章节标题。
 * @param {string} line 已 trim 的一行
 */
export function isChapterHeading(line) {
  const text = String(line || '').trim();
  if (!text || text.length > 48) return false;
  if (/[。！？!?；;，,]$/.test(text)) return false;

  if (/^#{1,4}\s+\S/.test(text)) return true;
  if (/^chapter\s+[0-9ivxlcdm]+/i.test(text)) return true;
  if (/^(序章|序言|自序|原序|楔子|引子|前言|后记|尾声|终章|结语|番外)(\s|$|[:：、.．\-—])/.test(text)) return true;
  if (/^(序章|序言|自序|原序|楔子|引子|前言|后记|尾声|终章|结语)$/.test(text)) return true;

  const matched = text.match(/^第\s*[0-9零〇一二三四五六七八九十百千万两]{1,10}\s*[章节回卷篇部集幕]/);
  if (!matched) return false;
  const after = text.slice(matched[0].length).replace(/^[\s:：、.．\-—·]+/, '');
  if (!after) return true;
  // 标题部分不能是半句话；也不能以「的、是、在……」这种正文用字开头
  if (/[，。！？；,.;!?]/.test(after)) return false;
  if (HEADING_STOP.has(after[0])) return false;
  if (after.length > 30) return false;
  // 没有空格的「第一章落雪」要短，免得把一句话认成标题
  if (text.length > 20 && !/^第\s*[0-9零〇一二三四五六七八九十百千万两]{1,10}\s*[章节回卷篇部集幕]\s/.test(text)) return false;
  return true;
}

/**
 * 全篇 → 章节列表。
 * @param {string} text 已 normalize 的全文
 * @returns {{title: string, body: string}[]}
 */
export function splitChapters(text) {
  const lines = String(text || '').split('\n');
  const chapters = [];
  let title = '';
  let body = [];
  let sawHeading = false;

  const flush = () => {
    const content = body.join('\n').trim();
    if (!content && !title) return;
    chapters.push({ title: title || (sawHeading ? '无题' : '正文'), body: content });
    body = [];
  };

  for (const line of lines) {
    if (isChapterHeading(line)) {
      flush();
      title = line.trim().replace(/^#{1,4}\s*/, '');
      sawHeading = true;
    } else {
      body.push(line);
    }
  }
  flush();

  return chapters.filter((chapter) => chapter.body);
}

const PART_LABELS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

/**
 * 没有章节标题的长文：按段落切成「（一）（二）…」，让目录不至于空着。
 */
function autoPart(body, target = 2600) {
  const paragraphs = body.split(/\n+/).filter(Boolean);
  const parts = [];
  let buf = [];
  let size = 0;
  for (const paragraph of paragraphs) {
    buf.push(paragraph);
    size += paragraph.length;
    if (size >= target) {
      parts.push(buf.join('\n\n'));
      buf = [];
      size = 0;
    }
  }
  if (buf.length) parts.push(buf.join('\n\n'));
  return parts.map((text, index) => ({
    title: `（${PART_LABELS[index] || index + 1}）`,
    body: text,
  }));
}

/**
 * 全文 → { title, chapters, segments, charCount }
 * chapters[i] = { title, startSeg, count }
 * segments   = [{ chapterIndex, text }]
 */
export function packBook(raw, options = {}) {
  const text = normalizeText(raw);
  let chapters = splitChapters(text);
  if (chapters.length === 0) chapters = [{ title: '正文', body: text }];
  if (chapters.length === 1 && text.length > 6000) {
    chapters = autoPart(chapters[0].body);
  }

  const segments = [];
  const toc = [];
  for (const chapter of chapters) {
    const start = segments.length;
    for (const piece of packChapter(chapter.body)) {
      segments.push({ chapterIndex: toc.length, text: piece });
    }
    const count = segments.length - start;
    if (count === 0) continue;
    toc.push({ title: chapter.title, startSeg: start, count });
  }

  return {
    title: String(options.title || '').trim(),
    chars: text.length,
    chapters: toc,
    segments,
  };
}
