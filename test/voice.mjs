// 对着一个假的 DeepSeek 语音服务，验一次「文字 → 音频 → 能播的地址」这条路。
// 用法：node test/voice.mjs
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const received = []
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    if (req.url === '/v1/tools/tts') {
      const json = JSON.parse(body.toString('utf8'))
      received.push({ json, auth: req.headers.authorization, type: req.headers['content-type'] })
      const bytes = 16000 * 0.5 * 2
      const wav = Buffer.alloc(44 + bytes)
      wav.write('RIFF', 0, 'ascii')
      wav.writeUInt32LE(36 + bytes, 4)
      wav.write('WAVEfmt ', 8, 'ascii')
      wav.writeUInt32LE(16, 16)
      wav.writeUInt16LE(1, 20)
      wav.writeUInt16LE(1, 22)
      wav.writeUInt32LE(16000, 24)
      wav.writeUInt32LE(32000, 28)
      wav.writeUInt16LE(2, 32)
      wav.writeUInt16LE(16, 34)
      wav.write('data', 36, 'ascii')
      wav.writeUInt32LE(bytes, 40)
      res.writeHead(200, { 'content-type': 'audio/wav' })
      return res.end(wav)
    }
    res.writeHead(404)
    res.end()
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${port}`
process.env.DEEPSEEK_API_KEY = 'sk-test-key'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'read-together-'))
process.env.DSH_HOME = home

const mod = await import('../index.js?voice-test')
const { resolveVoiceKey, synthesizeSpeech, VOICES } = mod.__internals

const key = await resolveVoiceKey({ get: () => undefined })
assert.equal(key.key, 'sk-test-key', '环境变量里的钥匙要能用')

const audio = await synthesizeSpeech({ get: () => undefined }, '这俩好甜', 'tide')
assert.match(audio.url, /^\/dsh-read-together\/api\/audio\?f=[a-z0-9-]+\.wav$/)
assert.equal(audio.ms, 500, '0.5 秒的音频要算出 500ms')
const saved = path.join(home, 'read-together', 'audio', audio.url.split('f=')[1])
assert.ok(fs.existsSync(saved), '合成的音频要落盘')
assert.equal(received[0].json.voice_id, 'tide')
assert.equal(received[0].json.format, 'wav')
assert.equal(received[0].json.filter_markdown, true)
assert.equal(received[0].auth, 'Bearer sk-test-key')

// 没有钥匙的时候要说人话，不要抛一堆 stack
delete process.env.DEEPSEEK_API_KEY
const empty = await resolveVoiceKey({ get: () => undefined })
assert.equal(empty.key, '')
await assert.rejects(() => synthesizeSpeech({ get: () => undefined }, '喂'), /钥匙/)

assert.equal(VOICES.length, 2)
server.close()
fs.rmSync(home, { recursive: true, force: true })
console.log('read-together tts: OK')
