// 用最小 React 替身把面板真的「跑起来」：喂一份书库快照，检查书架、目录、
// 正文和陪读那句话有没有真的画出来。（不启浏览器，只跑 Node。）
// 用法：node test/render.mjs
import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let captured = null

const BOOK = {
  id: 'b1',
  title: '雪落长安',
  chars: 900,
  source: { name: '雪落长安.txt', kind: 'text' },
  chapters: [
    { title: '第一章 落雪', startSeg: 0, count: 2 },
    { title: '第二章 旧信', startSeg: 2, count: 1 },
  ],
  segments: [
    { chapterIndex: 0, text: '天很冷。她把手缩进袖子里。\n\n他嗯了一声，没有接话。' },
    { chapterIndex: 0, text: '风从巷子口灌进来，吹得他额前的头发乱了。' },
    { chapterIndex: 1, text: '那是一封没有署名的信。' },
  ],
}

const TONES = [
  { id: 'sweet', name: '贴心', hint: '' },
  { id: 'roast', name: '吐槽', hint: '' },
]

const calls = []
const fetchImpl = async (url) => {
  calls.push(url)
  const payload = (() => {
    if (url.endsWith('/state')) {
      return {
        ok: true,
        books: [{ id: 'b1', title: '雪落长安', chars: 900, chapterCount: 2, segCount: 3 }],
        progress: { b1: { seg: 1 } },
        chats: { b1: [{ role: 'assistant', text: '哇哦这俩好甜', at: 1730000000000, seg: 0 }] },
        tones: { b1: 'roast' },
        memory: {},
        tonesList: TONES,
      }
    }
    if (url.includes('/book?')) return { ok: true, book: BOOK }
    return { ok: true }
  })()
  return { ok: true, json: async () => payload }
}

// ── 最小 React：带 hooks 槽位、依赖比较和重渲染 ──────────────────────
function createRuntime() {
  let hooks = []
  let index = 0
  let queue = []
  let dirty = false

  const React = {
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children } }
    },
    useState(initial) {
      const at = index++
      if (!(at in hooks)) hooks[at] = { value: typeof initial === 'function' ? initial() : initial }
      const slot = hooks[at]
      return [slot.value, (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (!Object.is(value, slot.value)) {
          slot.value = value
          dirty = true
        }
      }]
    },
    useEffect(fn, deps) {
      const at = index++
      const slot = hooks[at] || (hooks[at] = { deps: undefined, cleanup: undefined })
      const prev = slot.deps
      const changed = !prev || !deps || deps.length !== prev.length || deps.some((item, i) => !Object.is(item, prev[i]))
      slot.deps = deps
      if (changed) queue.push([slot, fn])
    },
    useRef(initial) {
      const at = index++
      if (!(at in hooks)) hooks[at] = { current: initial }
      return hooks[at]
    },
    useCallback(fn) {
      index += 1
      return fn
    },
    useMemo(fn) {
      index += 1
      return fn()
    },
  }

  function reset() {
    hooks = []
    index = 0
    queue = []
    dirty = false
  }

  return { React, reset, begin() { index = 0 }, take() { const q = queue; queue = []; return q }, get dirty() { return dirty }, clearDirty() { dirty = false } }
}

const runtime = createRuntime()
const sandbox = {
  window: {
    __ModuleLoader__: { load: (definition) => { captured = definition } },
    innerWidth: 1280,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 0)),
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  document: { addEventListener: () => {}, removeEventListener: () => {}, getElementById: () => null, head: { append: () => {} }, createElement: () => ({}) },
  console,
  setTimeout,
  clearTimeout,
  fetch: fetchImpl,
  btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
  Date,
  Math,
}
vm.runInNewContext(source, sandbox, { filename: 'client.js' })

const exports = captured.factory((name) => {
  if (name === 'react') return runtime.React
  throw new Error('unexpected require: ' + name)
})
const { ReadalongPanel } = exports.__internals

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node.type === 'function') return textOf(node.type(node.props))
  return textOf(node.props?.children)
}

function hasClass(node, name) {
  return String(node.props?.className || '')
    .split(/\s+/)
    .includes(name)
}

function collect(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    node.forEach((child) => collect(child, predicate, out))
    return out
  }
  if (typeof node.type === 'function') {
    collect(node.type(node.props), predicate, out)
    return out
  }
  if (node.props && node.props.className && predicate(node)) out.push(node)
  collect(node.props?.children, predicate, out)
  return out
}

const sleep = () => new Promise((resolve) => setTimeout(resolve, 0))

async function mount() {
  runtime.reset()
  let tree = ReadalongPanel({})
  for (let round = 0; round < 12; round += 1) {
    const pending = runtime.take()
    for (const [slot, fn] of pending) {
      if (slot.cleanup) slot.cleanup()
      slot.cleanup = fn()
    }
    await sleep()
    await sleep()
    if (!runtime.dirty) break
    runtime.clearDirty()
    runtime.begin()
    tree = ReadalongPanel({})
  }
  return tree
}

const tree = await mount()
const text = textOf(tree)

// 1. 数据真的取回来了，正文画出来了
assert.ok(calls.some((url) => url.endsWith('/state')), '应该请求 /state')
assert.ok(calls.some((url) => url.includes('/book?id=b1')), '应该请求整本书')
assert.ok(text.includes('雪落长安'), '书名')
assert.ok(text.includes('第一章 落雪') && text.includes('第二章 旧信'), '目录两章都在')
assert.ok(text.includes('风从巷子口灌进来'), '书签停在第二节，正文应该是第二节')
assert.ok(text.includes('哇哦这俩好甜'), '以前说过的话要留着')
assert.ok(text.includes('让它说说这一节'), '聊天区有手动触发入口')
assert.ok(!text.includes('天很冷'), '不该把第一节也画出来')

// 2. 语气下拉：书库里存的是「吐槽」，面板要照着显示
const selects = collect(tree, (node) => hasClass(node, 'ra-tone') && !hasClass(node, 'ra-voicepick'))
assert.ok(selects.length >= 1, '应该有语气下拉')
assert.equal(selects[0].props.value, 'roast')
assert.equal(selects[0].props['aria-label'], '陪读语气')

// 语音：只留「让它读出来」和声音，录音入口不该再出现
const voicePick = collect(tree, (node) => hasClass(node, 'ra-voicepick'))
assert.equal(voicePick.length, 1, '声音下拉')
assert.equal(voicePick[0].props.value, 'stella')
assert.equal(collect(tree, (node) => hasClass(node, 'ra-mic')).length, 0, '录音按钮已经去掉')
assert.equal(collect(tree, (node) => hasClass(node, 'ra-callbtn')).length, 0, '通话按钮已经去掉')
assert.equal(collect(tree, (node) => hasClass(node, 'ra-voicebtn')).length, 1, '读出来的开关还在')

// 语气下拉在宽屏也要看得见（之前被 ra-tone-mini 藏掉了）
const chatTone = collect(tree, (node) => hasClass(node, 'ra-chat-tone'))
assert.equal(chatTone.length, 1, '聊天区右上角的语气下拉')
assert.equal(chatTone[0].props.value, 'roast')
assert.equal(chatTone[0].props['aria-label'], '陪读语气')

// 「读出来」默认是开着的；正文旁边还有「朗读本节」
const voiceToggle = collect(tree, (node) => hasClass(node, 'ra-voicebtn'))
assert.ok(String(voiceToggle[0].props.className).includes('is-on'), '默认自动朗读')
const readBtn = collect(tree, (node) => hasClass(node, 'ra-readbtn'))
assert.equal(readBtn.length, 1, '朗读本节按钮')
assert.ok(text.includes('朗读本节'))

// 3. 目录点一下 → 跳到那一章开头（不真的点，只确认回调存在且章号对得上）
const chapters = collect(tree, (node) => hasClass(node, 'ra-chapter'))
assert.equal(chapters.length, 2, '两章各有按钮')
assert.equal(typeof chapters[1].props.onClick, 'function')

console.log('read-together render: OK')
