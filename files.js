/**
 * dsh-read-together — 文件解码
 * ════════════════════════════════════════════════════════════════════════
 * 支持：
 *   · .txt / .md / 无后缀 —— 自动认编码（UTF-8 / UTF-16 / GB18030）；
 *   · .docx —— 就是个 zip，自己读中央目录，取出 word/document.xml 再剥标签；
 *   · .doc（Word 97 二进制）—— 读不了，给一句明确的话让用户另存为 .docx。
 *
 * 不引第三方库：容器里装 npm 包要看网络，而这两件事都不是非它不可。
 */

import zlib from 'node:zlib';

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

/** 读 zip 的中央目录，返回 { name -> Buffer }（只解我们关心的那几个）。 */
export function readZip(buffer) {
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new Error('不是有效的 docx（找不到 zip 目录）');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = new Map();

  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== SIG_CEN) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    if (localOffset + 30 <= buffer.length && buffer.readUInt32LE(localOffset) === SIG_LOC) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const raw = buffer.subarray(start, start + compressedSize);
      if (compressedSize > 0) {
        try {
          files.set(name, method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw));
        } catch {
          /* 单个文件坏了不影响别的 */
        }
      }
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

function findEocd(buffer) {
  const min = Math.max(0, buffer.length - 0xffff - 22);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/** docx 的 word/document.xml → 纯文本（段落之间换行）。 */
export function docxXmlToText(xml) {
  let body = String(xml);
  body = body.replace(/<w:instrText[^>]*>[\s\S]*?<\/w:instrText>/g, '');
  body = body.replace(/<w:delText[^>]*>[\s\S]*?<\/w:delText>/g, '');
  body = body.replace(/<w:tab\b[^>]*\/>/g, '\t');
  body = body.replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');
  body = body.replace(/<\/w:p>/g, '\n');
  body = body.replace(/<\/w:tc>/g, '\t');
  body = body.replace(/<[^>]+>/g, '');
  body = decodeEntities(body);
  return body
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n');
}

/** docx 里有些内容在脚注 / 页眉里，我们不取；正文只认 document.xml。 */
export function docxToText(buffer) {
  const files = readZip(buffer);
  const xml = files.get('word/document.xml');
  if (!xml) throw new Error('这个 docx 里没有正文（word/document.xml）');
  return docxXmlToText(xml.toString('utf8'));
}

/**
 * 纯文本解码：BOM 优先，其次 UTF-8，最后按 GB18030 兜底（老中文 txt 常是这个）。
 */
export function decodeText(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.toString('utf8', 3);
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    for (const encoding of ['gb18030', 'big5']) {
      try {
        return new TextDecoder(encoding).decode(buffer);
      } catch {
        /* 环境不支持这个编码就换下一个 */
      }
    }
    return buffer.toString('utf8');
  }
}

/** 后缀猜测类型。 */
export function kindOf(name, buffer) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.doc')) return 'doc';
  if (lower.endsWith('.epub')) return 'epub';
  if (buffer && buffer.length > 4 && buffer.readUInt32LE(0) === SIG_LOC) return 'docx';
  return 'text';
}

/**
 * 入口：名字 + 二进制 → { text, kind }
 * @param {string} name
 * @param {Buffer} buffer
 */
export function extractText(name, buffer) {
  const kind = kindOf(name, buffer);
  if (kind === 'doc') {
    throw new Error('老版 .doc 读不了，用 Word 另存为 .docx 或 .txt 再导入');
  }
  if (kind === 'epub') {
    throw new Error('暂不支持 .epub，先转成 .txt 或 .docx');
  }
  if (kind === 'docx') {
    return { kind, text: docxToText(buffer) };
  }
  return { kind, text: decodeText(buffer) };
}
