// 纯逻辑冒烟测试：切章 / 切节 / 句子边界 / docx 解码 / 喂给模型的上下文。
// 用法：node test/smoke.mjs
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { packBook, splitSentences, isChapterHeading, packChapter, SEGMENT_MIN, SEGMENT_MAX } from '../text.js'
import { extractText, decodeText, docxXmlToText } from '../files.js'

// ── 1. 句子切分：句子不残缺、右引号跟着走 ──────────────────────────
assert.deepEqual(splitSentences('天很冷。她抬头看了一眼。'), ['天很冷。', '她抬头看了一眼。'])
assert.deepEqual(splitSentences('他说：“我来了。”然后走了。'), ['他说：“我来了。”', '然后走了。'])
assert.deepEqual(splitSentences('真的吗？！不会吧……'), ['真的吗？！', '不会吧……'])
assert.deepEqual(splitSentences('Mr. Smith said hi. 3.14 is pi.'), ['Mr. Smith said hi.', '3.14 is pi.'])
assert.deepEqual(splitSentences('没有标点的一行'), ['没有标点的一行'])
// 拼回去必须等于原句
for (const sentence of ['他说：“我来了。”', '真的吗？！', '第 3 章里写的。']) {
  assert.equal(splitSentences(sentence).join(''), sentence, '句子切分不能丢字：' + sentence)
}

// ── 2. 章节识别 ─────────────────────────────────────────────────
assert.equal(isChapterHeading('第一章 落雪'), true)
assert.equal(isChapterHeading('第十七回 大闹天宫'), true)
assert.equal(isChapterHeading('第十二章'), true)
assert.equal(isChapterHeading('第一章落雪'), true)
assert.equal(isChapterHeading('序章'), true)
assert.equal(isChapterHeading('Chapter 3 The Letter'), true)
assert.equal(isChapterHeading('## 第二节 归途'), true)
// 正文里的「第X章」不算标题
assert.equal(isChapterHeading('第十三章的内容我还没看'), false)
assert.equal(isChapterHeading('他翻开第一章，发现里面什么都没有。'), false)
assert.equal(isChapterHeading('第三章 的标题是后来才补上去的，写在最后一行'), false)

// ── 3. 切节：200~300 字、不跨章、句子完整 ─────────────────────────
const chapterBody = (n, topic) =>
  Array.from({ length: 12 }, (_, i) => `这是${topic}的第${i + 1}句话，用来凑够字数，让这一节看起来像真的书。`).join('')
const novel = [
  '第一章 落雪',
  chapterBody(1, '开头'),
  '第二章 旧信',
  chapterBody(2, '中间'),
  '第三章 门',
  '门开了，外面没有人。',
].join('\n')

const book = packBook(novel)
assert.equal(book.chapters.length, 3)
assert.equal(book.chapters[0].title, '第一章 落雪')
assert.equal(book.chapters[0].startSeg, 0)
assert.equal(book.chapters[1].startSeg, book.chapters[0].count)
assert.equal(book.chapters[2].startSeg, book.chapters[0].count + book.chapters[1].count)
assert.equal(book.segments.length, book.chapters.reduce((sum, chapter) => sum + chapter.count, 0))

for (const segment of book.segments) {
  const chapter = book.chapters[segment.chapterIndex]
  assert.ok(segment.text.length <= SEGMENT_MAX, `每节不该超过 ${SEGMENT_MAX} 字：${segment.text.length}`)
  assert.ok(segment.text.length >= SEGMENT_MIN || segment === book.segments[chapter.startSeg + chapter.count - 1], '只有章尾可以短')
  // 一节里不能跨章：每一节都属于一个章节，章节的区间要对得上
  assert.ok(book.segments.indexOf(segment) >= chapter.startSeg)
  assert.ok(book.segments.indexOf(segment) < chapter.startSeg + chapter.count)
  // 句子完整：结尾必须是句末标点
  assert.match(segment.text.slice(-1), /[。！？…”’」』)】]$/, '每节都要停在句子末尾：' + segment.text.slice(-12))
}

// 原文一个字都不能少（除去标题行）
const bodyChars = book.segments.map((segment) => segment.text).join('').replace(/\s|\n/g, '')
for (const piece of ['这是开头的第1句话', '这是中间的第12句话', '门开了，外面没有人']) {
  assert.ok(bodyChars.includes(piece), '正文不该丢：' + piece)
}

// ── 4. 没有章节标题的长文：自动分部分 ────────────────────────────
const plain = Array.from({ length: 220 }, (_, i) => `第${i + 1}段落，内容平平无奇但是足够长，用来撑满两千多字让自动分部分生效。`).join('\n')
const autoBook = packBook(plain)
assert.ok(autoBook.chapters.length > 1, '长文没有标题时应该自动分部分')
assert.match(autoBook.chapters[0].title, /^（一）$/)

// ── 5. 超长句不硬切 ─────────────────────────────────────────────
const longSentence = '很长的一句话'.repeat(100) + '。'
const longSegs = packChapter(longSentence)
assert.equal(longSegs.length, 1, '一整句不该被拆成两节')
assert.ok(longSegs[0].endsWith('。'))

// ── 6. docx：造一个最小 zip 再读回来 ─────────────────────────────
function makeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content, 'utf8')
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = zlib.crc32 ? zlib.crc32(data) : 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBuf, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)

    offset += 30 + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(entries).length, 8)
  end.writeUInt16LE(Object.keys(entries).length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, end])
}

const documentXml = `<?xml version="1.0"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>第一章 落雪</w:t></w:r></w:p>
<w:p><w:r><w:t>天很冷。</w:t></w:r><w:r><w:t xml:space="preserve"> 她把&amp;手缩进袖子里。</w:t></w:r></w:p>
<w:p><w:r><w:t>他嗯了一声。</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>没有接话。</w:t></w:r></w:p>
</w:body></w:document>`
const docx = makeZip({ 'word/document.xml': documentXml, '[Content_Types].xml': '<Types/>' })
const docxText = extractText('雪落长安.docx', docx)
assert.equal(docxText.kind, 'docx')
assert.ok(docxText.text.includes('第一章 落雪'))
assert.ok(docxText.text.includes('她把&手缩进袖子里'), '实体要还原')
assert.ok(docxText.text.includes('他嗯了一声。\n没有接话。'), '换行要留下')
const docxBook = packBook(docxText.text)
assert.equal(docxBook.chapters.length, 1)

// 老 .doc 要说人话
assert.throws(() => extractText('旧稿.doc', Buffer.from('x')), /另存为/)

// 编码：UTF-8 / UTF-16 / GBK 兜底
assert.equal(decodeText(Buffer.from('你好，世界', 'utf8')), '你好，世界')
const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('你好', 'utf16le')])
assert.equal(decodeText(utf16), '你好')

// ── 7. 宿主：喂给模型的上下文 ────────────────────────────────────
const { __internals } = await import('../index.js')
const indexInternals = __internals
const { segmentContext, companionUserPrompt, TONES, parseCompanionPayload } = { ...__internals }
assert.equal(TONES.length, 6)
const fullBook = {
  chapters: [{ title: '第一章 落雪', startSeg: 0, count: 2 }, { title: '第二章 旧信', startSeg: 2, count: 1 }],
  segments: [
    { chapterIndex: 0, text: '第一节的正文。' },
    { chapterIndex: 0, text: '第二节的正文。' },
    { chapterIndex: 1, text: '第三节的正文。' },
  ],
}
const context = segmentContext(fullBook, 2, '他刚从巷子口回来', ['这里是不是前面提过'])
assert.equal(context.chapterTitle, '第二章 旧信')
assert.equal(context.chapterNo, 2)
assert.equal(context.isChapterStart, true)
assert.equal(context.previous.length, 2)
const prompt = companionUserPrompt(context, '语气温柔')
assert.ok(prompt.includes('【这是新一章的开头】'), '章首要有提示')
assert.ok(prompt.includes('他刚从巷子口回来'), '滚动记忆要带进去')
assert.ok(prompt.includes('第三节的正文'), '当前这一节要带进去')
assert.ok(prompt.includes('speak'), '要求模型自己决定开不开口')

console.log('read-together smoke: OK')

// ── 8. 陪读回复的解析：JSON 坏了也不能把大括号印在气泡里 ────────────
const ok1 = parseCompanionPayload('{"speak": true, "text": "好甜", "memory": "他两好上了"}', '旧')
assert.equal(ok1.text, '好甜')
assert.equal(ok1.memory, '他两好上了')

const silent = parseCompanionPayload('```json\n{"speak": false, "text": "", "memory": "过渡段"}\n```', '旧')
assert.equal(silent.speak, false)
assert.equal(silent.memory, '过渡段')

const newline = parseCompanionPayload('{"speak": true, "text": "第一行\n第二行", "memory": "记忆"}', '旧')
assert.equal(newline.text, '第一行\n第二行', '字符串里的裸换行要能救回来')

const broken = parseCompanionPayload('{"speak": true, "text": "漏了括号", "memory": "m"', '旧')
assert.equal(broken.text, '漏了括号')

const human = parseCompanionPayload('它今天就是不想说话，安静陪着。', '旧')
assert.equal(human.text, '它今天就是不想说话，安静陪着。')
assert.equal(human.memory, '旧')
assert.ok(!human.text.includes('{'), '不能把 JSON 原样给读者看')
console.log('read-together payload: OK')
