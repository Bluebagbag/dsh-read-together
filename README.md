# dsh-read-together · 陪读

中文 | [English](README.en.md)

**给 DeepSeek Harness (DSH) 的一个陪读面板：一次读 200~300 字，旁边坐一个会跟着你读、会说话也会闭嘴的朋友。**

不是阅读器，是**有人一起读**。中间给你一节刚好不累的字数，左边是按章分好的目录，
右边那个人跟着你看同样的内容——看甜了会嗷一声，看出伏笔会提醒你，觉得这节没意思就安静陪着。

> 只在 DeepSeek Harness 里跑（`dsh.client` 插件）。需要 DSH 0.2 及以上。

## 它长什么样

![陪读面板：《六爻》，左边章节目录，中间一节 202 字，右边陪读正在说话](docs/screenshots/panel.jpg)

| 书架 + 自动切好的目录 | 右边那个人，语气可以换 |
| --- | --- |
| ![章节与陪读](docs/screenshots/chapters-and-chat.jpg) | ![语气六档](docs/screenshots/tone-menu.jpg) |

截图里读的是 priest 的《六爻》（113 章 / 2394 节），右边那几条都是它自己看了一节之后说的话，
每条前面那个小喇叭是它的语音，点一下能重听。

## 装上

插件走 profile 的 bundle 机制，不用改 DSH 本体：

```bash
cd ~/.dsh/profiles/web
git clone https://github.com/Bluebagbag/dsh-read-together plugins/dsh-read-together
```

然后在 profile 的 `package.json` 里加两处：

```jsonc
{
  "dependencies": { "dsh-read-together": "link:./plugins/dsh-read-together" },
  "dsh": { "profile": { "bundles": [ /* … */ "dsh-read-together" ] } }
}
```

`node_modules` 里软链一下（或者跑一次 `pnpm install`）：

```bash
ln -s ../plugins/dsh-read-together node_modules/dsh-read-together
```

重启 DSH，左侧栏「其他」里就会出现「陪读」。

## 它做了什么

**切书**（`text.js`，纯函数，可单测）

- 先按标题切章：`第X章/回/节/卷/篇/部`、`序章/楔子/尾声/番外`、`Chapter 1`、Markdown `##`。
- 每章内部先切句（`。！？!?…`，右引号跟着走；英文 `.` 排除 Mr. / 3.14 / e.g.），
  再把句子攒成 **200~300 字** 一节。
- **句子不从中间断，章节不跨节**。唯一例外：单独一句就超过 300 字——那让它长着，
  也不劈开（超过 1200 字的极端句子才在逗号处折）。
- 章尾不足 80 字的碎片并回上一节。
- 没有章节标题的长文（>6000 字）按段落自动切成「（一）（二）…」。

**读文件**（`files.js`）

- `.txt` / `.md`：BOM → UTF-8 → GB18030/Big5 兜底（老中文小说常是 GBK）。
- `.docx`：自己读 zip 中央目录，取 `word/document.xml` 再剥标签（不引第三方库）。
- `.doc`：明确拒绝，请另存为 docx/txt。

**陪读**（`index.js`）

- `POST /tick`：给出当前这一节 + 前两节 + 一句「滚动记忆」+ 最近说过的话，
  模型输出 `{speak, text, memory}` —— **它可以决定不说话**。
  解析走 `parseCompanionPayload`：严格 JSON → 修裸换行 → 抠字段 → 当人话，四步退，
  坏掉的 JSON 也不会原样印到气泡里。每节都把记忆重写一遍，
  所以它只记得「读到这儿为止」的事，不会剧透，也不会假装读过后面。
- `POST /chat`：你说话时它回话，同样只看得到已经读到的内容。
- 语气六档（贴心 / 吐槽 / 文艺 / 傻乐 / 黏人 / 正经），提示词在宿主侧，不下发浏览器。

**语音**（只做「它说」，不做「你录」）

- `POST /voice/speak` → `https://api.deepseek.com/v1/tools/tts`（wav 落盘，`GET /audio?f=` 播放）
- 声音两档：海星（stella，女声）/ 暗潮（tide，男声）；文字先出、声音随后挂上去，不让人干等。
- 钥匙的来源依次是：`DEEPSEEK_API_KEY` 环境变量 → 设置里存的 API Key → DeepSeek 账号登录令牌。
- 录音/ASR 那条路整条删掉了：这个 WebView 不放行 `getUserMedia`，留着也是摆设。

**书签**：进度、聊天记录、语气、滚动记忆都存在 `$DSH_HOME/read-together/`，
一本书一个 JSON，刷新、隔天回来都接着上次那节。

## 界面

- 宽屏（>900px）：左目录 198px / 中间阅读区 / 右对话 306px。
- 窄屏（手机）：目录和对话变抽屉（右下角冒小气泡说它刚说了什么）。
- 右侧对话区右上角：🔊 读出来（**默认开着**）、声音（海星 / 暗潮）、语气（贴心/吐槽/文艺/傻乐/黏人/正经）。
- 换节之后等 **4~10 秒** 才可能开口；每节都有可能选择沉默。
- 🔊 开着时它说的话会**直接读出来**（先出字，声音一两秒后跟上；气泡里也能点一下重听）。
  浏览器要求先有一次点击才允许自动播放，所以页面被点过之后才会出声——这是浏览器的规矩，不是插件偷懒。
- 正文下面还有「朗读本节」：把当前这 200~300 字整段念出来，翻页会自动停。
  朗读和陪读说话共用一个播放器，不会两条声音打架；播放器在点击那一刻就解锁，
  所以异步取回来的音频也放得出来（不然浏览器会当成自动播放拦掉）。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/state` | 书架、进度、聊天记录、语气、记忆 |
| GET | `/book?id=` | 整本书（章节 + 全部分节） |
| POST | `/import` | `{name, data(base64)}` → 解析 + 切分 + 入库 |
| POST | `/book/delete` | 移出书架 |
| POST | `/progress` | 书签 |
| POST | `/tone` | 语气 |
| POST | `/chat-log` | 聊天记录落盘 |
| POST | `/tick` | 让它看一眼当前这节（`mode: react｜nudge`） |
| POST | `/chat` | 对话 |
| GET | `/voice/status` | 语音能力（有没有钥匙、有哪些声音） |
| POST | `/voice/speak` | 文字 → 语音 |
| GET | `/audio?f=` | 播放合成好的 wav（只留最近 200 个） |
| GET | `/debug/graph` | 自检：客户端 bundle 有没有进装配图 |

## 测试

```bash
node test/smoke.mjs    # 切章切节、句子边界、docx、编码、模型上下文
node test/render.mjs   # 用最小 React 替身把面板跑起来，检查书架/目录/正文/对话真的画出来
```

## 卸载

profile 的 `package.json` 去掉依赖与 bundles 里的 `dsh-read-together`，
`cordis.patch.yml` 去掉对应 insert，再删 `node_modules/dsh-read-together` 软链即可。
`dsh-sidebar-other` 的 `MEMBERS` 里那行 `read-together` 也顺手删掉。
