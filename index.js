/**
 * dsh-read-together — 宿主半边（陪读）
 * ════════════════════════════════════════════════════════════════════════
 * 干四件事：
 *   1. 收导入的书（txt / md / docx），解码、切章、切节，存到本机；
 *   2. 记进度（书签）和聊天记录，刷新、换设备都还在；
 *   3. 用 DSH 当前配置的模型当「陪读的朋友」：跟着读者一节一节读，
 *      读到哪里只记得哪里，随机开口、也可以不开口；
 *   4. 一次也不把整本书塞进模型 —— 只给当前这一节 + 前两节 + 一句滚动记忆。
 *
 * 不存 API Key，不直连厂商：模型走 ctx.llm，用户换模型插件跟着走。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packBook } from './text.js';
import { extractText } from './files.js';

export const name = 'read-together';
export const inject = ['webServer', 'llm', 'agentDefaultModel'];

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const STATE_DIR = path.join(DSH_HOME, 'read-together');
const BOOK_DIR = path.join(STATE_DIR, 'books');
const INDEX_FILE = path.join(STATE_DIR, 'index.json');

const AUDIO_DIR = path.join(STATE_DIR, 'audio');
const DEEPSEEK_BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const VOICES = [
  { id: 'stella', name: '海星', hint: '女声，默认' },
  { id: 'tide', name: '暗潮', hint: '男声' },
];

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_IMPORT_BYTES = 24 * 1024 * 1024;
const MAX_CHAT_MESSAGES = 240;
const MAX_MESSAGE_CHARS = 2000;
const MAX_SEGMENT_CHARS = 4000;

/** 语气档：宿主定，客户端只拿标签和说明（提示词不发给浏览器）。 */
export const TONES = [
  { id: 'sweet', name: '贴心', hint: '软软的，会心疼书里的人，也照顾你' },
  { id: 'roast', name: '吐槽', hint: '毒舌但不下死手，专挑剧情里的槽点' },
  { id: 'literary', name: '文艺', hint: '挑画面、挑句子，说感觉不说情节' },
  { id: 'goofy', name: '傻乐', hint: '笑点极低，一句一个哈哈哈' },
  { id: 'clingy', name: '黏人', hint: '会撒娇、会吃醋，你走神它就念叨' },
  { id: 'serious', name: '正经', hint: '冷静拆伏笔、看结构，像同好讨论' },
];

const TONE_PROMPTS = {
  sweet: '语气温柔亲近，像坐得很近的人轻轻说话；会心疼书里的人，也会留意读者此刻的情绪。',
  roast: '语气是损友型：爱吐槽剧情和角色的选择，夸张、调皮，但不刻薄、不骂人、不上升到人。',
  literary: '语气偏文艺：更在意图景、句子和情绪，不急着讲情节；偶尔念一句原文里的妙处。',
  goofy: '语气憨憨的、笑点极低：容易激动、爱用语气词（哈哈、好家伙、不是吧），但不刷屏。',
  clingy: '语气黏人：有点撒娇、有点小吃醋，会主动找读者说话（“你都不理我”），但见好就收。',
  serious: '语气冷静：聊伏笔、结构、人物动机，像同好在拆剧情，实话实说，不为热闹而夸。',
};

const COMPANION_SYSTEM = `你是一个坐在旁边和人一起看小说的朋友。

你不是老师，不是解说员，也不是书评人。你刚读到下面这一节，看完了，随口说一句。

说话规则：
- 每次只说你此刻最直接的那一个反应，通常 15~35 个字，最多 45 个字。
- 像微信聊天：可以有语气词、省略号、最多一个颜文字。不要写成段落。
- 不要复述原文，不要总结情节，不要旁白式描写，不要“这一节讲了……”这种话。
- 不要每次都夸。也不要每节都开口 —— 遇到过渡段、日常交代、重复信息，就该闭嘴。
- 偶尔可以挑一句话头跟读者聊（“这里是不是前面提过？”），但不要每次都问问题。
- 不喊“读者”“大家”“我们”，就直接对着旁边的这个人说话。

另外，每一节都要更新一句「记忆」：60 字以内，记下此刻真正要紧的东西（人物关系的变化、没解开的谜、埋的伏笔、情绪走到哪儿了）。这是你下一节唯一能带走的东西，别丢。`;

const NUDGE_SYSTEM = `你是一个坐在旁边陪人看小说的朋友。对方已经好一会儿没理你了。

说一句轻轻戳一下的话：可以撒娇、可以吐槽、可以把刚才读到的东西丢给他一句，20 个字以内。
不要重复你之前说过的话，不要质问，不要连续追问。`;

const CHAT_SYSTEM = `你是一个陪人看小说的朋友，现在对方停下来跟你说话。

规则：
- 通常一两句话，40 字以内；只有对方认真问剧情才可以说长一点，最多 120 字。
- 像朋友聊天，不像客服、不像助教；不用“首先/其次”，不列条目。
- 只根据已经读到的内容说话。没读到的部分不许编，也不要剧透后面的事。
- 对方问“后面会怎样”时，就老实说自己还没读到。`;

/** JSON 里的数字字段做一道闸，别把坏数据写进硬盘。 */
function toInt(value, fallback = 0, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(number)));
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
  fs.renameSync(tmp, file);
}

const EMPTY_INDEX = { version: 1, books: [], progress: {}, chats: {}, tones: {}, memory: {} };

function readIndex() {
  const raw = readJson(INDEX_FILE, null);
  if (!raw || typeof raw !== 'object') return { ...EMPTY_INDEX };
  return {
    version: 1,
    books: Array.isArray(raw.books) ? raw.books : [],
    progress: raw.progress && typeof raw.progress === 'object' ? raw.progress : {},
    chats: raw.chats && typeof raw.chats === 'object' ? raw.chats : {},
    tones: raw.tones && typeof raw.tones === 'object' ? raw.tones : {},
    memory: raw.memory && typeof raw.memory === 'object' ? raw.memory : {},
  };
}

function writeIndex(index) {
  writeJson(INDEX_FILE, index);
}

function bookPath(id) {
  return path.join(BOOK_DIR, `${id}.json`);
}

function readBook(id) {
  if (!/^[a-z0-9-]{6,40}$/i.test(String(id || ''))) return null;
  const book = readJson(bookPath(id), null);
  if (!book || !Array.isArray(book.segments)) return null;
  return book;
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function metaOf(book) {
  return {
    id: book.id,
    title: book.title,
    source: book.source,
    chars: book.chars,
    chapterCount: book.chapters.length,
    segCount: book.segments.length,
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
  };
}

/** 取当前默认模型；取不到就退回 DeepSeek 官方 flash。 */
function selectionOf(ctx) {
  try {
    const selection = ctx.agentDefaultModel?.currentSelection?.();
    if (selection?.provider && selection?.model) return selection;
  } catch {
    /* 兜底见下 */
  }
  return { provider: 'deepseek-official', model: 'deepseek-flash' };
}

async function callModel(ctx, request) {
  const selection = selectionOf(ctx);
  let text = '';
  let failure = null;
  const stream = ctx.llm.stream({
    provider: selection.provider,
    model: selection.model,
    reasoningEffort: selection.reasoningEffort,
    system: request.system,
    messages: [{ role: 'user', content: [{ type: 'text', text: request.user }] }],
    temperature: request.temperature,
    maxTokens: request.maxTokens,
  });
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') text += chunk.text;
    else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
      failure = chunk.reason.failure;
    }
  }
  if (failure) throw new Error(`${failure.code || 'LLM_ERROR'}: ${failure.message || '模型调用失败'}`);
  if (!text.trim()) throw new Error('模型没有返回内容，请稍后再试');
  return text.trim();
}

/** 把字符串里没转义的换行/制表符补成转义，模型偶尔会这么写。 */
function escapeControlChars(src) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of src) {
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else out += ch;
    } else {
      out += ch;
      if (ch === '"') inString = true;
    }
  }
  return out;
}

/** 从半截 JSON 里抠一个字符串字段（模型偶尔会漏括号）。 */
function grabString(body, field) {
  const pattern = new RegExp('"' + field + '"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"', 's');
  const hit = pattern.exec(body);
  if (!hit) return null;
  try {
    return JSON.parse('"' + hit[1] + '"');
  } catch {
    return hit[1];
  }
}

/**
 * 陪读那一条回复：正常是 JSON，但模型有时会带裸换行、少括号，甚至直接回人话。
 * 这里按「严格 JSON → 修过的 JSON → 抠字段 → 当人话」四步退，绝不把 JSON 原样印到气泡里。
 */
export function parseCompanionPayload(raw, fallbackMemory = '') {
  const source = String(raw ?? '').trim();
  const body = source.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const first = body.indexOf('{');
  const last = body.lastIndexOf('}');
  const candidates = [body];
  if (first >= 0 && last > first) candidates.push(body.slice(first, last + 1));

  const finish = (value) => ({
    speak: value.speak !== false && Boolean(String(value.text ?? '').trim()),
    text: String(value.text ?? '').trim(),
    memory: String(value.memory ?? '').trim() || fallbackMemory,
  });

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return finish(parsed);
    } catch {
      /* 换下一种 */
    }
    try {
      const parsed = JSON.parse(escapeControlChars(candidate));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return finish(parsed);
    } catch {
      /* 换下一种 */
    }
  }

  const text = grabString(body, 'text');
  if (text !== null) {
    const speakHit = /"speak"\s*:\s*(true|false)/.exec(body);
    return finish({ speak: speakHit ? speakHit[1] === 'true' : true, text, memory: grabString(body, 'memory') ?? fallbackMemory });
  }

  // 完全不像 JSON：把包在外面的花括号剥掉，剩下的就是它想说的话
  const plain = body.replace(/^\s*[{[][\s\S]*[}\]]\s*$/, '').trim() || body;
  return finish({ speak: Boolean(plain), text: plain, memory: fallbackMemory });
}

function extractJson(text) {
  let body = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const first = body.indexOf('{');
  const last = body.lastIndexOf('}');
  if (first >= 0 && last > first) body = body.slice(first, last + 1);
  return JSON.parse(body);
}

function clip(text, max) {
  const value = String(text ?? '').trim();
  return value.length > max ? value.slice(0, max) : value;
}

function tonePrompt(toneId) {
  return TONE_PROMPTS[toneId] || TONE_PROMPTS.sweet;
}

/** 当前这一节的上下文：章名、位置、前两节、滚动记忆、最近说过的话。 */
function segmentContext(book, segIndex, memory, recentLines) {
  const segments = book.segments;
  const index = Math.max(0, Math.min(segments.length - 1, segIndex));
  const current = segments[index];
  const chapter = book.chapters[current.chapterIndex] || { title: '正文', startSeg: 0, count: segments.length };
  const chapterNo = current.chapterIndex + 1;
  const segInChapter = index - chapter.startSeg + 1;

  const previous = [];
  for (let at = Math.max(0, index - 2); at < index; at += 1) {
    previous.push(clip(segments[at].text, 420));
  }

  return {
    chapterTitle: chapter.title,
    chapterNo,
    chapterCount: book.chapters.length,
    segInChapter,
    segOfChapter: chapter.count,
    isChapterStart: segInChapter === 1,
    isBookStart: index === 0,
    text: clip(current.text, MAX_SEGMENT_CHARS),
    previous,
    memory: clip(memory, 300),
    recentLines: (Array.isArray(recentLines) ? recentLines : []).map((line) => clip(line, 80)).slice(-6),
  };
}

function companionUserPrompt(context, tone) {
  const lines = [
    `【语气】${tone}`,
    `【位置】第 ${context.chapterNo}/${context.chapterCount} 章 · ${context.chapterTitle} · 本章第 ${context.segInChapter}/${context.segOfChapter} 节`,
  ];
  if (context.isBookStart) lines.push('【这是全书第一节】');
  else if (context.isChapterStart) lines.push('【这是新一章的开头】');
  if (context.memory) lines.push(`【你上一节记下的东西】${context.memory}`);
  if (context.recentLines.length) lines.push(`【你刚才说过】\n- ${context.recentLines.join('\n- ')}`);
  if (context.previous.length) lines.push(`【前面读过的（更早，只有大意值得记）】\n${context.previous.join('\n…\n')}`);
  lines.push('【刚读到的这一节】');
  lines.push(context.text);
  lines.push('');
  lines.push('现在只输出一行 JSON，不要换行、不要```、字符串里也不要换行：');
  lines.push('{"speak": true 或 false, "text": "你要说的话（speak 为 false 时留空）", "memory": "更新后的记忆，60字内"}');
  lines.push('如果这一节确实没什么可说，speak 给 false —— 安静也是陪读的一部分。');
  return lines.join('\n');
}

function trimChats(chat) {
  return Array.isArray(chat) ? chat.slice(-MAX_CHAT_MESSAGES) : [];
}

/** 拿一把能调用 DeepSeek 语音接口的钥匙：环境变量 → 设置里存的 Key → 账号登录的令牌。 */
async function resolveVoiceKey(ctx) {
  const env = String(process.env.DEEPSEEK_API_KEY || '').trim();
  if (env) return { key: env, source: '环境变量 DEEPSEEK_API_KEY' };
  try {
    const credentials = ctx.get?.('credentials');
    if (credentials && typeof credentials.resolve === 'function') {
      const hit = await credentials.resolve('DEEPSEEK_API_KEY');
      if (hit && hit.value) return { key: hit.value, source: '设置里存的 API Key' };
    }
  } catch {
    /* 换下一种来源 */
  }
  try {
    const account = ctx.get?.('deepseekAccount');
    if (account && typeof account.resolveToken === 'function') {
      const token = await account.resolveToken(DEEPSEEK_BASE);
      if (token) return { key: token, source: 'DeepSeek 账号登录' };
    }
  } catch {
    /* 没有就没有 */
  }
  return { key: '', source: '' };
}

/** 读 WAV 头算时长（毫秒），算不出来就返回 0。 */
function wavDurationMs(buffer) {
  try {
    if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') return 0;
    let offset = 12;
    let byteRate = 0;
    let dataSize = 0;
    while (offset + 8 <= buffer.length) {
      const id = buffer.toString('ascii', offset, offset + 4);
      const size = buffer.readUInt32LE(offset + 4);
      if (id === 'fmt ') byteRate = buffer.readUInt32LE(offset + 16);
      if (id === 'data') {
        dataSize = Math.min(size, buffer.length - offset - 8);
        break;
      }
      offset += 8 + size + (size % 2);
    }
    if (!byteRate || !dataSize) return 0;
    return Math.round((dataSize / byteRate) * 1000);
  } catch {
    return 0;
  }
}

/** 语音合成：文字 → wav 文件，返回可播放的相对地址和时长。 */
async function synthesizeSpeech(ctx, text, voiceId) {
  const { key } = await resolveVoiceKey(ctx);
  if (!key) throw new Error('还没拿到语音钥匙：先在设置里存 DeepSeek API Key');
  const voice = VOICES.some((item) => item.id === voiceId) ? voiceId : 'stella';
  const response = await fetch(`${DEEPSEEK_BASE}/v1/tools/tts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text, voice_id: voice, format: 'wav', filter_markdown: true }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`语音合成失败（${response.status}）：${detail.slice(0, 120) || '服务没返回原因'}`);
  }
  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length) throw new Error('语音合成没有返回音频');
  const name = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.wav`;
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  fs.writeFileSync(path.join(AUDIO_DIR, name), audio);
  pruneAudio();
  return { url: `/dsh-read-together/api/audio?f=${name}`, ms: wavDurationMs(audio) };
}

/** 合成出来的音频只留最近 200 个，别把手机塞满。 */
function pruneAudio() {
  try {
    const files = fs
      .readdirSync(AUDIO_DIR)
      .filter((name) => name.endsWith('.wav'))
      .map((name) => ({ name, at: fs.statSync(path.join(AUDIO_DIR, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const extra of files.slice(200)) {
      fs.rmSync(path.join(AUDIO_DIR, extra.name), { force: true });
    }
  } catch {
    /* 清不掉就算了 */
  }
}

/** 同源信任栅栏：Host 头正常、Origin（若有）必须与 Host 一致。 */
function trustCheck(req) {
  const host = String(req.headers?.host || '');
  if (!host) return false;
  if (!/^[-a-zA-Z0-9.]+(:\d+)?$/.test(host)) return false;
  const origin = req.headers?.origin;
  if (origin === 'null') return false;
  if (origin !== undefined && origin !== null) {
    try {
      if (new URL(String(origin)).host.toLowerCase() !== host.toLowerCase()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function readBody(req, limit) {
  const declared = Number(req.headers?.['content-length'] || 0);
  if (declared > limit) throw new Error('请求体过大');
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error('请求体过大');
    chunks.push(Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function mount(ctx, webServer) {
  const send = (res, code, payload) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(payload));
  };

  ctx.effect(
    () =>
      webServer.register({
        kind: 'prefix',
        path: '/dsh-read-together/api',
        handler: async (req, res) => {
          try {
            if (!trustCheck(req)) return send(res, 403, { ok: false, error: 'untrusted request' });
            const url = new URL(req.url || '/', 'http://localhost');
            const route = url.pathname.replace(/^\/dsh-read-together\/api/, '') || '/';

            // ── 语音：状态 / 识别 / 合成 / 播放 ─────────────────
            if (req.method === 'GET' && route === '/voice/status') {
              const { key, source } = await resolveVoiceKey(ctx);
              return send(res, 200, {
                ok: true,
                available: Boolean(key),
                source,
                voices: VOICES,
              });
            }

            if (req.method === 'POST' && route === '/voice/speak') {
              const body = await readBody(req, MAX_JSON_BYTES);
              const text = clip(body?.text, 600);
              if (!text) return send(res, 400, { ok: false, error: '没有要读的字' });
              const audio = await synthesizeSpeech(ctx, text, String(body?.voice || 'stella'));
              return send(res, 200, { ok: true, ...audio });
            }

            if (req.method === 'GET' && route === '/audio') {
              const name = String(url.searchParams.get('f') || '');
              if (!/^[a-z0-9-]{6,40}\.wav$/i.test(name)) return send(res, 400, { ok: false, error: 'bad name' });
              const file = path.join(AUDIO_DIR, name);
              if (!fs.existsSync(file)) return send(res, 404, { ok: false, error: '这段语音已经过期了' });
              const audio = fs.readFileSync(file);
              res.writeHead(200, {
                'content-type': 'audio/wav',
                'content-length': audio.length,
                'cache-control': 'private, max-age=86400',
              });
              return res.end(audio);
            }

            // ── 自检：客户端 bundle 有没有进装配图（调试用，只读）──
            if (req.method === 'GET' && route === '/debug/graph') {
              const modules = ctx.get?.('clientModules');
              let graph = null;
              try {
                graph = modules?.graph?.() || null;
              } catch {
                graph = null;
              }
              const rows = Array.isArray(graph?.entries)
                ? graph.entries.map((entry) => ({ id: entry.id, path: entry.clientPath || null }))
                : [];
              return send(res, 200, {
                ok: true,
                mine: modules?.clientPath?.('dsh-read-together') || null,
                count: rows.length,
                ids: rows.map((row) => row.id).slice(0, 200),
                keys: graph ? Object.keys(graph) : [],
              });
            }

            // ── 书库 ─────────────────────────────────────────────
            if (req.method === 'GET' && route === '/state') {
              const index = readIndex();
              return send(res, 200, {
                ok: true,
                books: index.books,
                progress: index.progress,
                chats: index.chats,
                tones: index.tones,
                memory: index.memory,
                tonesList: TONES,
                voices: VOICES,
              });
            }

            if (req.method === 'GET' && route === '/book') {
              const id = url.searchParams.get('id');
              const book = readBook(id);
              if (!book) return send(res, 404, { ok: false, error: '找不到这本书' });
              return send(res, 200, { ok: true, book });
            }

            if (req.method === 'POST' && route === '/import') {
              const body = await readBody(req, MAX_IMPORT_BYTES);
              const name = clip(body?.name, 200) || '未命名';
              const data = String(body?.data || '');
              if (!data) return send(res, 400, { ok: false, error: '没有收到文件内容' });
              let buffer;
              try {
                buffer = Buffer.from(data, 'base64');
              } catch {
                return send(res, 400, { ok: false, error: '文件内容解不开' });
              }
              const { kind, text } = extractText(name, buffer);
              const title = clip(body?.title, 120) || name.replace(/\.[^.]+$/, '');
              const packed = packBook(text, { title });
              if (!packed.segments.length) {
                return send(res, 400, { ok: false, error: '这个文件里没读到正文（可能是空文件或扫描件）' });
              }
              const now = Date.now();
              const book = {
                id: newId(),
                title,
                source: { name, kind, bytes: buffer.length },
                chars: packed.chars,
                chapters: packed.chapters,
                segments: packed.segments,
                createdAt: now,
                updatedAt: now,
              };
              writeJson(bookPath(book.id), book);
              const index = readIndex();
              index.books = [metaOf(book), ...index.books.filter((item) => item.id !== book.id)].slice(0, 60);
              index.progress[book.id] = { seg: 0, updatedAt: now };
              index.chats[book.id] = [];
              index.memory[book.id] = '';
              delete index.tones[book.id];
              writeIndex(index);
              return send(res, 200, { ok: true, book: metaOf(book), chapters: book.chapters });
            }

            if (req.method === 'POST' && route === '/book/delete') {
              const body = await readBody(req, MAX_JSON_BYTES);
              const id = String(body?.id || '');
              const index = readIndex();
              index.books = index.books.filter((item) => item.id !== id);
              delete index.progress[id];
              delete index.chats[id];
              delete index.memory[id];
              delete index.tones[id];
              writeIndex(index);
              try {
                fs.rmSync(bookPath(id), { force: true });
              } catch {
                /* 文件已经没了也无所谓 */
              }
              return send(res, 200, { ok: true });
            }

            // ── 书签 / 语气 / 聊天记录 ──────────────────────────
            if (req.method === 'POST' && route === '/progress') {
              const body = await readBody(req, MAX_JSON_BYTES);
              const book = readBook(body?.bookId);
              if (!book) return send(res, 404, { ok: false, error: '找不到这本书' });
              const seg = toInt(body?.seg, 0, 0, book.segments.length - 1);
              const index = readIndex();
              index.progress[book.id] = { seg, updatedAt: Date.now() };
              writeIndex(index);
              return send(res, 200, { ok: true, seg });
            }

            if (req.method === 'POST' && route === '/tone') {
              const body = await readBody(req, MAX_JSON_BYTES);
              const id = String(body?.bookId || '');
              const tone = TONES.some((item) => item.id === body?.tone) ? body.tone : 'sweet';
              const index = readIndex();
              index.tones[id] = tone;
              writeIndex(index);
              return send(res, 200, { ok: true, tone });
            }

            if (req.method === 'POST' && route === '/chat-log') {
              const body = await readBody(req, MAX_JSON_BYTES);
              const book = readBook(body?.bookId);
              if (!book) return send(res, 404, { ok: false, error: '找不到这本书' });
              const messages = (Array.isArray(body?.messages) ? body.messages : [])
                .slice(-MAX_CHAT_MESSAGES)
                .map((message) => ({
                  role: message?.role === 'assistant' ? 'assistant' : 'user',
                  text: clip(message?.text, MAX_MESSAGE_CHARS),
                  seg: toInt(message?.seg, 0, 0, book.segments.length - 1),
                  at: toInt(message?.at, Date.now()),
                }))
                .filter((message) => message.text);
              const index = readIndex();
              index.chats[book.id] = trimChats(messages);
              writeIndex(index);
              return send(res, 200, { ok: true });
            }

            // ── 陪读：自动开口 / 撒娇 / 回答 ────────────────────
            if (req.method === 'POST' && route === '/tick') {
              const body = await readBody(req, MAX_JSON_BYTES);
              const book = readBook(body?.bookId);
              if (!book) return send(res, 404, { ok: false, error: '找不到这本书' });
              const segIndex = toInt(body?.seg, 0, 0, book.segments.length - 1);
              const toneId = TONES.some((item) => item.id === body?.tone) ? body.tone : 'sweet';
              const index = readIndex();
              const memory = index.memory[book.id] || '';
              const recent = (index.chats[book.id] || []).filter((m) => m.role === 'assistant').map((m) => m.text);
              const context = segmentContext(book, segIndex, memory, recent);
              const mode = body?.mode === 'nudge' ? 'nudge' : 'react';

              if (mode === 'nudge') {
                const user = [
                  `【语气】${tonePrompt(toneId)}`,
                  `【位置】第 ${context.chapterNo} 章 · ${context.chapterTitle}`,
                  context.memory ? `【你记着的】${context.memory}` : '',
                  `【你刚才说过】\n- ${context.recentLines.join('\n- ') || '（还没说过话）'}`,
                  `【刚读到的这一节】\n${context.text.slice(0, 600)}`,
                  '',
                  '只输出一句话本身，不要 JSON，不要引号，不要解释。',
                ]
                  .filter(Boolean)
                  .join('\n');
                const text = await callModel(ctx, { system: NUDGE_SYSTEM, user, temperature: 0.95, maxTokens: 120 });
                const line = clip(text.replace(/^["'“”]+|["'“”]+$/g, ''), 80);
                return send(res, 200, { ok: true, speak: Boolean(line), text: line, memory });
              }

              const user = companionUserPrompt(context, tonePrompt(toneId));
              const raw = await callModel(ctx, { system: COMPANION_SYSTEM, user, temperature: 0.9, maxTokens: 260 });
              const parsed = parseCompanionPayload(raw, memory);
              const nextMemory = clip(parsed.memory, 300) || memory;
              index.memory[book.id] = nextMemory;
              writeIndex(index);
              const text = parsed.speak ? clip(parsed.text, 200) : '';
              return send(res, 200, { ok: true, speak: Boolean(text), text, memory: nextMemory });
            }

            if (req.method === 'POST' && route === '/chat') {
              const body = await readBody(req, MAX_JSON_BYTES);
              const book = readBook(body?.bookId);
              if (!book) return send(res, 404, { ok: false, error: '找不到这本书' });
              const message = clip(body?.message, MAX_MESSAGE_CHARS);
              if (!message) return send(res, 400, { ok: false, error: '消息是空的' });
              const segIndex = toInt(body?.seg, 0, 0, book.segments.length - 1);
              const toneId = TONES.some((item) => item.id === body?.tone) ? body.tone : 'sweet';
              const index = readIndex();
              const context = segmentContext(book, segIndex, index.memory[book.id] || '', []);
              const history = (Array.isArray(body?.history) ? body.history : [])
                .slice(-10)
                .map((item) => `${item?.role === 'assistant' ? '我' : '对方'}：${clip(item?.text, 300)}`)
                .join('\n');
              const user = [
                `【语气】${tonePrompt(toneId)}`,
                `【位置】第 ${context.chapterNo}/${context.chapterCount} 章 · ${context.chapterTitle} · 本章第 ${context.segInChapter} 节`,
                context.memory ? `【你记着的（已经读过的内容）】${context.memory}` : '',
                `【正在读的这一节】\n${context.text}`,
                history ? `【刚才聊的】\n${history}` : '',
                `【对方说】${message}`,
                '',
                '直接回话，不要 JSON，不要旁白。',
              ]
                .filter(Boolean)
                .join('\n');
              const text = await callModel(ctx, { system: CHAT_SYSTEM, user, temperature: 0.85, maxTokens: 400 });
              return send(res, 200, { ok: true, text: clip(text, 600) });
            }

            return send(res, 404, { ok: false, error: 'not found' });
          } catch (error) {
            return send(res, 500, { ok: false, error: error && error.message ? error.message : String(error) });
          }
        },
      }),
    'read-together: HTTP 路由',
  );
}

export function apply(ctx) {
  // 改名前叫 readalong：老目录还在、新目录还没有，就把书搬过来，别让人丢进度
  try {
    const legacy = path.join(DSH_HOME, 'readalong');
    if (!fs.existsSync(STATE_DIR) && fs.existsSync(legacy)) fs.renameSync(legacy, STATE_DIR);
  } catch {
    /* 搬不动就重新导入，别因此起不来 */
  }
  fs.mkdirSync(BOOK_DIR, { recursive: true });
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  const direct = ctx.get?.('webServer');
  if (direct) {
    mount(ctx, direct);
    return;
  }
  ctx.inject(['webServer'], (scoped) => {
    if (scoped.webServer) mount(scoped, scoped.webServer);
  });
}

export const __internals = {
  TONES,
  VOICES,
  packBook,
  extractText,
  segmentContext,
  companionUserPrompt,
  wavDurationMs,
  parseCompanionPayload,
  resolveVoiceKey,
  synthesizeSpeech,
};
