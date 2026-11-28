# dsh-read-together

**A companion reading panel for DeepSeek Harness (DSH): 200–300 characters at a time, with a friend sitting next to you.**

[English](README.en.md) | [中文](README.md)

It is not a reader — it is *reading with someone*. The middle column gives you one short,
unbroken piece of a chapter; the left column is the chapter list DSH split for you;
the right column is someone reading the same thing at the same pace — they gasp at the sweet
parts, point at foreshadowing, and stay quiet when a section has nothing worth saying.

> DSH only (`dsh.client` plugin). Requires DSH 0.2+.

## What it does

**Splitting the book** (`text.js`, pure functions)

- Chapters by heading: `第X章/回/节/卷/篇/部`, `序章/楔子/尾声/番外`, `Chapter 1`, Markdown `##`.
- Inside a chapter, split into sentences (`。！？!?…`, closing quotes stay attached; English `.`
  excludes `Mr.` / `3.14` / `e.g.`), then pack sentences into **200–300 characters**.
- **Sentences are never cut in half, chapters are never crossed.** The one exception: a single
  sentence longer than 300 characters is left long rather than split (only 1200+ character
  monsters are broken at commas).
- Chapter tails under 80 characters are merged back into the previous section.
- Long text with no headings (>6000 chars) is auto-parted into 「（一）（二）…」at paragraph boundaries.

**Reading files** (`files.js`)

- `.txt` / `.md`: BOM → UTF-8 → GB18030/Big5 fallback (old Chinese novels are usually GBK).
- `.docx`: reads the zip central directory itself and pulls `word/document.xml` — no dependencies.
- `.doc`: refused with a clear message (save as docx or txt).

**The companion** (`index.js`)

- `POST /tick`: current section + previous two + one rolling "memory" + its own recent lines.
  The model answers `{speak, text, memory}` — **it is allowed to say nothing**.
  The memory is rewritten every section, so it only knows what you have read so far:
  no spoilers, no pretending it read ahead.
- `parseCompanionPayload` degrades in four steps (strict JSON → repair raw newlines → grab fields
  → treat as plain text), so a broken JSON reply never leaks braces into the chat bubble.
- `POST /chat`: answers you, still only from what has been read.
- Six tones (sweet / roast / literary / goofy / clingy / serious); prompts live on the Host side.

**Voice** (it speaks; it does not listen)

- `POST /voice/speak` → `https://api.deepseek.com/v1/tools/tts`; wav files are served from
  `GET /audio?f=`.
- Two voices: stella (female, default) and tide (male). Text appears first, audio follows.
- Key resolution: `DEEPSEEK_API_KEY` env → API key stored in DSH settings → DeepSeek account token.

**Bookmarks**: progress, chat log, tone and rolling memory live in `$DSH_HOME/read-together/`,
one JSON per book.

## Interface

- Wide (>900px): chapter list 198px / reading area / chat 306px.
- Narrow (phone): both become drawers; a small bubble shows what it just said.
- Chat header: 🔊 speak aloud (on by default), voice, tone.
- After turning a section: **4–10 seconds** before it may speak; any section may stay silent.
- 「朗读本节」 reads the current 200–300 characters aloud; turning the page stops it.
  Read-aloud and the companion share one player and one audio unlock, so they never fight.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/state` | library, progress, chat log, tone, memory |
| GET | `/book?id=` | one book (chapters + sections) |
| POST | `/import` | `{name, data(base64)}` → parse + split + store |
| POST | `/book/delete` | remove from library |
| POST | `/progress` | bookmark |
| POST | `/tone` | tone |
| POST | `/chat-log` | persist chat |
| POST | `/tick` | let it look at the current section (`mode: react｜nudge`) |
| POST | `/chat` | talk to it |
| GET | `/voice/status` | TTS availability, voices |
| POST | `/voice/speak` | text → audio |
| GET | `/audio?f=` | play a synthesized wav (last 200 kept) |

## Install

```bash
cd ~/.dsh/profiles/web
git clone https://github.com/Bluebagbag/dsh-read-together plugins/dsh-read-together
ln -s ../plugins/dsh-read-together node_modules/dsh-read-together
```

Add `"dsh-read-together": "link:./plugins/dsh-read-together"` to `dependencies` and
`"dsh-read-together"` to `dsh.profile.bundles` in the profile `package.json`, then restart DSH.
It shows up under 「其他」 in the sidebar.

## Tests

```bash
node test/smoke.mjs    # chapter/sentence splitting, docx, encodings, model context, payload parsing
node test/render.mjs   # renders the panel with a minimal React stand-in
node test/voice.mjs    # TTS request against a fake DeepSeek speech server
```

## License

MIT
