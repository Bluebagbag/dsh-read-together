/**
 * dsh-read-together — 客户端半边（陪读）
 * ════════════════════════════════════════════════════════════════════════
 * 左侧：自动切好的大章节目录（点一下跳到那一章开头）
 * 中间：阅读区，一次只给 200~300 字，句子和章节都不从中间切
 * 右侧：陪读的朋友 —— 跟着你一节一节读，10~30 秒后才开口，
 *       不一定每节都说话，你半天不理它，它偶尔会撒个娇。
 *
 * 窄屏（手机）时目录和对话变成抽屉，说话会在右下角冒个小气泡。
 */

window.__ModuleLoader__.load({
  id: 'dsh-read-together',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;

    const API = '/dsh-read-together/api';
    const PANEL_ID = 'read-together';
    const LS_KEY = 'dsh-read-together:last-book';
    const LS_VOICE = 'dsh-read-together:voice:v1';
    const MAX_RECORD_MS = 60000;
    const NARROW_WIDTH = 900;

    /** 随机开口的等待区间：4~10 秒。 */
    const SPEAK_MIN_MS = 4000;
    const SPEAK_MAX_MS = 10000;
    /** 有些节本来就没话说，本地先省掉一部分模型调用。 */
    const SILENT_CHANCE = 0.28;

    const FALLBACK_TONES = [
      { id: 'sweet', name: '贴心', hint: '软软的，会心疼书里的人' },
      { id: 'roast', name: '吐槽', hint: '毒舌但不下死手' },
      { id: 'literary', name: '文艺', hint: '挑画面、挑句子' },
      { id: 'goofy', name: '傻乐', hint: '笑点极低，一句一个哈哈哈' },
      { id: 'clingy', name: '黏人', hint: '会撒娇，也会吃醋' },
      { id: 'serious', name: '正经', hint: '拆伏笔，聊结构' },
    ];

    // ── 1. 小工具 ────────────────────────────────────────────────

    async function postJson(path, body) {
      const response = await fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) {
        const error = new Error(data.error || 'HTTP ' + response.status);
        error.status = response.status;
        throw error;
      }
      return data;
    }

    async function getJson(path) {
      const response = await fetch(API + path);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) throw new Error(data.error || 'HTTP ' + response.status);
      return data;
    }

    function toBase64(buffer) {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let at = 0; at < bytes.length; at += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(at, at + chunk));
      }
      return btoa(binary);
    }

    /** 一小段静音 wav：在用户的点击里先播一下，后面的自动播放才不会被拦。 */
    let silentUrl = '';
    function silentWavUrl() {
      if (silentUrl) return silentUrl;
      const length = 400;
      const buffer = new ArrayBuffer(44 + length);
      const view = new DataView(buffer);
      const text = (offset, value) => {
        for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
      };
      text(0, 'RIFF');
      view.setUint32(4, 36 + length, true);
      text(8, 'WAVE');
      text(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, 8000, true);
      view.setUint32(28, 8000, true);
      view.setUint16(32, 1, true);
      view.setUint16(34, 8, true);
      text(36, 'data');
      view.setUint32(40, length, true);
      for (let i = 0; i < length; i += 1) view.setUint8(44 + i, 128);
      silentUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
      return silentUrl;
    }

    function secondsLabel(ms) {
      const total = Math.max(1, Math.round((ms || 0) / 1000));
      return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    }

    function formatChars(count) {
      const value = Number(count) || 0;
      if (value >= 10000) return (value / 10000).toFixed(1) + ' 万字';
      return value + ' 字';
    }

    function formatTime(at) {
      const date = new Date(Number(at) || Date.now());
      const pad = (number) => String(number).padStart(2, '0');
      return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    function paragraphsOf(text) {
      return String(text || '')
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean);
    }

    function safeRead(key) {
      try {
        return window.localStorage?.getItem(key) ?? null;
      } catch {
        return null;
      }
    }

    function safeWrite(key, value) {
      try {
        window.localStorage?.setItem(key, value);
      } catch {
        /* 隐私模式下写不进去，不影响阅读 */
      }
    }

    // ── 2. 图标 ─────────────────────────────────────────────────

    function ReadIcon({ size = 16 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15.5H6.5A2.5 2.5 0 0 0 4 21z' }),
        h('path', { d: 'M8 7.5h7M8 11h5' }),
      );
    }

    function SparkIcon({ size = 15 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M12 3.5v3M12 17.5v3M4.5 12h3M16.5 12h3M6.7 6.7l2.1 2.1M15.2 15.2l2.1 2.1M17.3 6.7l-2.1 2.1M8.8 15.2l-2.1 2.1' }),
      );
    }

    // ── 3. 面板 ─────────────────────────────────────────────────

    function ReadalongPanel() {
      const [lib, setLib] = React.useState(null);
      const [book, setBook] = React.useState(null);
      const [seg, setSeg] = React.useState(0);
      const [tone, setTone] = React.useState('sweet');
      const [messages, setMessages] = React.useState([]);
      const [busy, setBusy] = React.useState(false);
      const [thinking, setThinking] = React.useState(false);
      const [error, setError] = React.useState('');
      const [draft, setDraft] = React.useState('');
      const [drawer, setDrawer] = React.useState(''); // '' | 'toc' | 'chat'
      const [peek, setPeek] = React.useState('');
      const [voiceStatus, setVoiceStatus] = React.useState(null);
      const [voiceReply, setVoiceReply] = React.useState(true);
      const [voiceId, setVoiceId] = React.useState('stella');
      const [readingAloud, setReadingAloud] = React.useState(false);
      const [narrow, setNarrow] = React.useState(
        typeof window !== 'undefined' ? (window.innerWidth || 1200) <= NARROW_WIDTH : true,
      );

      const tickTimer = React.useRef(0);
      const saveTimer = React.useRef(0);
      const chatTimer = React.useRef(0);
      const peekTimer = React.useRef(0);
      const lastActivity = React.useRef(Date.now());
      const lastNudge = React.useRef(0);
      const chatList = React.useRef(null);
      const readBox = React.useRef(null);
      const audioEl = React.useRef(null);
      const voiceFails = React.useRef(0);
      const voiceReadyRef = React.useRef(true);
      const stateRef = React.useRef({});
      const mounted = React.useRef(true);

      stateRef.current = { book, seg, tone, busy, thinking, messages };

      const tones = (lib && lib.tonesList) || FALLBACK_TONES;
      const segments = (book && book.segments) || [];
      const total = segments.length;
      const current = segments[Math.min(seg, Math.max(0, total - 1))] || null;
      const chapterIndex = current ? current.chapterIndex : 0;
      const chapter = (book && book.chapters && book.chapters[chapterIndex]) || null;
      const segOfChapter = chapter ? seg - chapter.startSeg + 1 : 0;

      const flashError = (text) => {
        setError(String(text || '出错了'));
        window.setTimeout(() => {
          if (mounted.current) setError('');
        }, 9000);
      };

      // ── 数据 ──
      const refreshLibrary = async () => {
        const data = await getJson('/state');
        if (!mounted.current) return null;
        setLib(data);
        return data;
      };

      const openBook = async (id, snapshot) => {
        const data = await getJson('/book?id=' + encodeURIComponent(id));
        if (!mounted.current) return;
        const loaded = data.book || null;
        const source = snapshot || lib || {};
        const saved = (source.progress && source.progress[id] && source.progress[id].seg) || 0;
        setBook(loaded);
        setSeg(Math.max(0, Math.min(Number(saved) || 0, (loaded.segments.length || 1) - 1)));
        setMessages(((source.chats && source.chats[id]) || []).slice(-240));
        setTone((source.tones && source.tones[id]) || 'sweet');
        setPeek('');
        setDrawer('');
        safeWrite(LS_KEY, id);
        if (readBox.current) readBox.current.scrollTop = 0;
      };

      React.useEffect(() => {
        mounted.current = true;
        try {
          const saved = JSON.parse(safeRead(LS_VOICE) || 'null');
          if (saved && typeof saved === 'object') {
            setVoiceReply(saved.reply !== false);
            if (saved.voice === 'stella' || saved.voice === 'tide') setVoiceId(saved.voice);
          }
        } catch {
          /* 旧数据坏了就按默认来 */
        }
        (async () => {
          try {
            getJson('/voice/status')
              .then((status) => {
                if (mounted.current && status) {
                  setVoiceStatus(status);
                  voiceReadyRef.current = status.available !== false;
                }
              })
              .catch(() => {});
            const data = await refreshLibrary();
            if (!data) return;
            const remembered = safeRead(LS_KEY);
            const first = data.books.find((item) => item.id === remembered) || data.books[0];
            if (first) await openBook(first.id, data);
          } catch (e) {
            flashError(e.message);
          }
        })();
        return () => {
          mounted.current = false;
          window.clearTimeout(tickTimer.current);
          window.clearTimeout(saveTimer.current);
          window.clearTimeout(chatTimer.current);
          window.clearTimeout(peekTimer.current);
          try {
            if (audioEl.current) audioEl.current.pause();
          } catch {
            /* 已经停了 */
          }
        };
      }, []);

      React.useEffect(() => {
        safeWrite(LS_VOICE, JSON.stringify({ reply: voiceReply, voice: voiceId }));
      }, [voiceReply, voiceId]);

      React.useEffect(() => {
        if (!voiceReply) return undefined;
        const unlock = () => armAudio();
        document.addEventListener('pointerdown', unlock, { once: true });
        document.addEventListener('click', unlock, { once: true });
        return () => {
          document.removeEventListener('pointerdown', unlock);
          document.removeEventListener('click', unlock);
        };
      }, [voiceReply]);

      React.useEffect(() => {
        const onResize = () => setNarrow((window.innerWidth || 1200) <= NARROW_WIDTH);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
      }, []);

      // 进度（书签）
      React.useEffect(() => {
        if (!book) return;
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
          postJson('/progress', { bookId: book.id, seg }).catch(() => {});
        }, 500);
      }, [book && book.id, seg]);

      // 聊天记录存盘（隔一会儿写一次，别每打一个字就发请求）
      React.useEffect(() => {
        if (!book || !messages.length) return;
        window.clearTimeout(chatTimer.current);
        chatTimer.current = window.setTimeout(() => {
          postJson('/chat-log', { bookId: book.id, messages }).catch(() => {});
        }, 900);
      }, [messages, book && book.id]);

      // 自动滚到底
      React.useEffect(() => {
        const box = chatList.current;
        if (box) box.scrollTop = box.scrollHeight;
      }, [messages, thinking]);

      // ── 让陪读说话 ──
      /** 追加一条消息，返回它的 id（语音合成回来时要用 id 找到它）。 */
      const addMessage = (message) => {
        const id = `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        setMessages((list) => [...list, { ...message, id }].slice(-240));
        return id;
      };

      const patchMessage = (id, patch) => {
        setMessages((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));
      };

      /** 在用户点过的地方先放一段静音，把自动播放的闸打开。 */
      const armAudio = () => {
        try {
          const audio = audioEl.current || (audioEl.current = new window.Audio());
          audio.src = silentWavUrl();
          const played = audio.play();
          if (played && typeof played.catch === 'function') played.catch(() => {});
        } catch {
          /* 解不了锁就等用户自己点语音条 */
        }
      };

      /** 全程就这一个播放器：它说话、念正文都走它，省得两条声音打架。 */
      const audioPlayer = () => {
        if (!audioEl.current) audioEl.current = new window.Audio();
        return audioEl.current;
      };

      const stopAudio = () => {
        try {
          audioPlayer().pause();
        } catch {
          /* 已经停了 */
        }
      };

      const playAudio = (url, onEnd) => {
        if (!url) return;
        try {
          const audio = audioPlayer();
          audio.onended = () => {
            if (onEnd) onEnd();
          };
          audio.onerror = () => {
            if (onEnd) onEnd();
          };
          audio.src = url;
          audio.currentTime = 0;
          const played = audio.play();
          if (played && typeof played.catch === 'function') played.catch(() => {
            if (onEnd) onEnd();
          });
        } catch {
          /* 播不出来就算了，气泡还在，点一下还能听 */
        }
      };

      /** 把一条回复念出来：先显示文字，声音到了再挂上去（不让人干等）。 */
      const speakFor = async (id, text, autoPlay) => {
        if (!voiceReplyRef.current || !text) return;
        if (!voiceReadyRef.current || voiceFails.current >= 2) {
          patchMessage(id, { pendingAudio: false });
          return;
        }
        try {
          const data = await postJson('/voice/speak', { text, voice: voiceIdRef.current });
          if (!mounted.current || !data.url) return;
          patchMessage(id, { audio: { url: data.url, ms: data.ms }, pendingAudio: false });
          if (autoPlay) {
            if (readingAloud) setReadingAloud(false);
            playAudio(data.url);
          }
        } catch (e) {
          voiceFails.current += 1;
          if (mounted.current) {
            patchMessage(id, { pendingAudio: false });
            if (voiceFails.current === 1) flashError(e.message);
          }
        }
      };

      const requestTick = async (mode) => {
        const snapshot = stateRef.current;
        if (!snapshot.book || snapshot.busy) return;
        if (mode === 'react' && Math.random() < SILENT_CHANCE) return;
        setBusy(true);
        setThinking(true);
        try {
          const data = await postJson('/tick', {
            bookId: snapshot.book.id,
            seg: snapshot.seg,
            tone: snapshot.tone,
            mode: mode || 'react',
          });
          if (!mounted.current) return;
          if (data.speak && data.text) {
            const id = addMessage({ role: 'assistant', text: data.text, at: Date.now(), seg: snapshot.seg });
            speakFor(id, data.text, true);
            lastActivity.current = Date.now();
            if (mode === 'nudge') lastNudge.current = Date.now();
            const stillClosed = narrowRef.current && drawerRef.current !== 'chat';
            if (stillClosed) showPeek(data.text);
          }
        } catch (e) {
          if (mounted.current) flashError(e.message);
        } finally {
          if (mounted.current) {
            setBusy(false);
            setThinking(false);
          }
        }
      };

      function showPeek(text) {
        setPeek(text);
        window.clearTimeout(peekTimer.current);
        peekTimer.current = window.setTimeout(() => {
          if (mounted.current) setPeek('');
        }, 14000);
      }

      // 用 ref 记住窄屏 / 抽屉状态，避免 setInterval 里拿到旧闭包
      const narrowRef = React.useRef(narrow);
      const drawerRef = React.useRef(drawer);
      const voiceReplyRef = React.useRef(voiceReply);
      const voiceIdRef = React.useRef(voiceId);
      narrowRef.current = narrow;
      drawerRef.current = drawer;
      voiceReplyRef.current = voiceReply;
      voiceIdRef.current = voiceId;

      // 换节之后：等 10~30 秒，再决定要不要开口
      React.useEffect(() => {
        window.clearTimeout(tickTimer.current);
        if (!book || !total) return undefined;
        const delay = SPEAK_MIN_MS + Math.random() * (SPEAK_MAX_MS - SPEAK_MIN_MS);
        tickTimer.current = window.setTimeout(() => {
          requestTick('react');
        }, delay);
        return () => window.clearTimeout(tickTimer.current);
      }, [book && book.id, seg]);

      // 一直没人理的时候，偶尔撒个娇
      React.useEffect(() => {
        const interval = window.setInterval(() => {
          const snapshot = stateRef.current;
          if (!snapshot.book || snapshot.busy) return;
          if (!snapshot.messages.length) return;
          const idleFor = Date.now() - lastActivity.current;
          const sinceNudge = Date.now() - lastNudge.current;
          if (idleFor < 4 * 60 * 1000 || sinceNudge < 8 * 60 * 1000) return;
          if (Math.random() > 0.4) return;
          requestTick('nudge');
        }, 60 * 1000);
        return () => window.clearInterval(interval);
      }, []);

      // ── 动作 ──
      const goTo = (next) => {
        if (!total) return;
        const target = Math.max(0, Math.min(total - 1, next));
        if (target === seg) return;
        stopReading();
        setSeg(target);
        setPeek('');
        if (readBox.current) readBox.current.scrollTop = 0;
      };

      const stopReading = () => {
        stopAudio();
        setReadingAloud(false);
      };

      /** 把当前这一节念出来（和陪读自己说话用的是同一个声音、同一个播放器）。 */
      const readSegment = async () => {
        if (readingAloud) {
          stopReading();
          return;
        }
        if (!current || !book) return;
        // 播放器必须在「点击」这一下里先响一下，之后异步拿到的音频才放得出来
        armAudio();
        setReadingAloud(true);
        try {
          const data = await postJson('/voice/speak', { text: current.text, voice: voiceId });
          if (!mounted.current) return;
          if (!data.url) throw new Error('没有拿到音频');
          playAudio(data.url, () => {
            if (mounted.current) setReadingAloud(false);
          });
        } catch (e) {
          if (mounted.current) {
            setReadingAloud(false);
            flashError(e.message);
          }
        }
      };

      const changeTone = (next) => {
        setTone(next);
        if (book) postJson('/tone', { bookId: book.id, tone: next }).catch(() => {});
      };

      const sendMessage = async () => {
        const text = draft.trim();
        if (!text || !book) return;
        const snapshot = stateRef.current;
        const history = snapshot.messages.slice(-8).map((m) => ({ role: m.role, text: m.text }));
        setDraft('');
        addMessage({ role: 'user', text, at: Date.now(), seg });
        lastActivity.current = Date.now();
        setThinking(true);
        try {
          const data = await postJson('/chat', {
            bookId: book.id,
            seg,
            tone,
            message: text,
            history,
          });
          if (!mounted.current) return;
          if (data.text) {
            const id = addMessage({
              role: 'assistant',
              text: data.text,
              at: Date.now(),
              seg,
              pendingAudio: voiceReplyRef.current,
            });
            speakFor(id, data.text, true);
          }
        } catch (e) {
          if (mounted.current) flashError(e.message);
        } finally {
          if (mounted.current) setThinking(false);
        }
      };

      // ── 渲染 ──
      const toneName = (id) => {
        const found = tones.find((item) => item.id === id);
        return found ? found.name : '贴心';
      };

      const toneSelect = (extra) =>
        h(
          'select',
          {
            className: 'ra-tone' + (extra ? ' ' + extra : ''),
            value: tone,
            title: '换一种语气陪我读',
            onChange: (event) => changeTone(event.target.value),
            'aria-label': '陪读语气',
          },
          tones.map((item) =>
            h('option', { key: item.id, value: item.id, title: item.hint }, item.name),
          ),
        );

      const header = h(
        'header',
        { className: 'ra-top' },
        h(
          'button',
          {
            type: 'button',
            className: 'ra-iconbtn ra-only-narrow',
            title: '目录',
            onClick: () => setDrawer(drawer === 'toc' ? '' : 'toc'),
          },
          '☰',
        ),
        h(
          'div',
          { className: 'ra-heading' },
          h('strong', null, (book && book.title) || '陪读'),
          h(
            'span',
            { className: 'ra-sub' },
            book && current
              ? `第 ${chapterIndex + 1}/${book.chapters.length} 章 · 第 ${segOfChapter}/${chapter ? chapter.count : 0} 节 · ${formatChars(book.chars)}`
              : 'txt / docx 都行，一次读 200~300 字',
          ),
        ),
        h(
          'div',
          { className: 'ra-actions' },
          h(
            'label',
            { className: 'ra-btn ra-file' },
            busy ? '导入中…' : '导入',
            h('input', {
              type: 'file',
              accept: '.txt,.md,.text,.docx,text/plain',
              onChange: (event) => {
                const file = event.target.files && event.target.files[0];
                event.target.value = '';
                importFile(file);
              },
            }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'ra-iconbtn ra-only-narrow',
              title: '陪读对话',
              onClick: () => setDrawer(drawer === 'chat' ? '' : 'chat'),
            },
            '💬',
          ),
        ),
      );

      const library = h(
        'section',
        { className: 'ra-lib' },
        h('h2', { className: 'ra-lib-title' }, '书架'),
        (lib && lib.books && lib.books.length
          ? lib.books.map((item) =>
              h(
                'div',
                {
                  key: item.id,
                  className: 'ra-book' + (book && item.id === book.id ? ' is-active' : ''),
                },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ra-book-open',
                    onClick: () => openBook(item.id),
                    title: item.title,
                  },
                  h('span', { className: 'ra-book-name' }, item.title),
                  h(
                    'span',
                    { className: 'ra-book-meta' },
                    `${item.chapterCount} 章 · ${item.segCount} 节 · ${formatChars(item.chars)}`,
                  ),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ra-book-del',
                    title: '从书架移除',
                    onClick: () => removeBook(item.id),
                  },
                  '×',
                ),
              ),
            )
          : h('p', { className: 'ra-lib-empty' }, '书架还空着，先导入一本。')),
      );

      const toc = h(
        'aside',
        { className: 'ra-toc' + (narrow ? (drawer === 'toc' ? ' is-open' : '') : '') },
        library,
        h(
          'nav',
          { className: 'ra-chapters', 'aria-label': '章节' },
          book && book.chapters && book.chapters.length
            ? book.chapters.map((item, index) =>
                h(
                  'button',
                  {
                    key: item.title + index,
                    type: 'button',
                    className: 'ra-chapter' + (index === chapterIndex ? ' is-active' : ''),
                    onClick: () => {
                      goTo(item.startSeg);
                      if (narrow) setDrawer('');
                    },
                    title: item.title,
                  },
                  h('span', { className: 'ra-chapter-name' }, item.title),
                  h('span', { className: 'ra-chapter-count' }, item.count + ' 节'),
                ),
              )
            : null,
        ),
      );

      const reading = h(
        'main',
        { className: 'ra-read', ref: readBox },
        book && current
          ? h(
              'div',
              { className: 'ra-page' },
              h(
                'div',
                { className: 'ra-pagehead' },
                h('span', { className: 'ra-chapname' }, (chapter && chapter.title) || '正文'),
                h('span', { className: 'ra-pageno' }, `${segOfChapter} / ${chapter ? chapter.count : 0}`),
              ),
              h(
                'article',
                { className: 'ra-text' },
                paragraphsOf(current.text).map((line, index) => h('p', { key: index }, line)),
              ),
              h(
                'div',
                { className: 'ra-nav' },
                h(
                  'button',
                  { type: 'button', className: 'ra-btn', disabled: seg <= 0, onClick: () => goTo(seg - 1) },
                  '上一节',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ra-btn ra-readbtn' + (readingAloud ? ' is-on' : ''),
                    title: readingAloud ? '停下来' : '把这一节念出来',
                    onClick: readSegment,
                  },
                  readingAloud ? '停止朗读' : '朗读本节',
                ),
                h(
                  'span',
                  { className: 'ra-nav-mid' },
                  `${seg + 1} / ${total} · ${current.text.length} 字`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'ra-btn ra-btn-primary',
                    disabled: seg >= total - 1,
                    onClick: () => goTo(seg + 1),
                  },
                  '下一节',
                ),
              ),
            )
          : h(
              'div',
              { className: 'ra-hello' },
              h('div', { className: 'ra-hello-icon' }, h(ReadIcon, { size: 40 })),
              h('h1', null, '找个人陪你读'),
              h(
                'p',
                null,
                '导入一本 txt 或 docx。它会一章一章摆好，一次给你 200~300 字，' +
                  '不会把句子切断，也不会把一章切两半；读到哪儿记到哪儿。',
              ),
              h(
                'label',
                { className: 'ra-drop' },
                busy ? '正在导入…' : '选一本开始',
                h('input', {
                  type: 'file',
                  accept: '.txt,.md,.text,.docx,text/plain',
                  onChange: (event) => {
                    const file = event.target.files && event.target.files[0];
                    event.target.value = '';
                    importFile(file);
                  },
                }),
              ),
              h('p', { className: 'ra-hint' }, 'txt / md / docx（老版 .doc 请另存为 docx 或 txt）'),
            ),
      );

      const chatHeader = h(
        'div',
        { className: 'ra-chathead' },
        h(
          'div',
          { className: 'ra-chatwho' },
          h(SparkIcon, {}),
          h('strong', null, '陪你读'),
          h('span', { className: 'ra-chatstate' }, thinking ? '正在想…' : toneName(tone)),
        ),
        h(
          'div',
          { className: 'ra-chathead-right' },
          h(
            'button',
            {
              type: 'button',
              className: 'ra-iconbtn ra-voicebtn' + (voiceReply ? ' is-on' : ''),
              title: voiceReply ? '关掉：只显示文字' : '打开：让它把话读出来',
              onClick: () => {
                const next = !voiceReply;
                setVoiceReply(next);
                if (next && voiceStatus && voiceStatus.available === false) {
                  flashError('语音还差一把钥匙：设置里存一个 DeepSeek API Key');
                }
              },
            },
            '🔊',
          ),
          h(
            'select',
            {
              className: 'ra-tone ra-voicepick',
              value: voiceId,
              title: '它的声音',
              onChange: (event) => setVoiceId(event.target.value),
              'aria-label': '陪读声音',
            },
            ((voiceStatus && voiceStatus.voices) || [{ id: 'stella', name: '海星' }, { id: 'tide', name: '暗潮' }]).map((item) =>
              h('option', { key: item.id, value: item.id }, item.name),
            ),
          ),
          toneSelect('ra-chat-tone'),
          h(
            'button',
            {
              type: 'button',
              className: 'ra-iconbtn ra-only-narrow',
              title: '收起',
              onClick: () => setDrawer(''),
            },
            '×',
          ),
        ),
      );

      const chatBody = h(
        'div',
        { className: 'ra-chatlist', ref: chatList },
        messages.length
          ? messages.map((message, index) =>
              h(
                'div',
                {
                  key: message.id || index,
                  className: 'ra-msg ' + (message.role === 'assistant' ? 'is-ai' : 'is-me'),
                },
                h(
                  'div',
                  { className: 'ra-bubble' },
                  message.audio
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'ra-voice',
                          title: '再听一遍',
                          onClick: () => playAudio(message.audio.url),
                        },
                        h('span', { className: 'ra-voice-icon' }, '▶'),
                        h('span', { className: 'ra-voice-bars' }, ...Array.from({ length: 5 }, (_, bar) => h('i', { key: bar }))),
                        h('span', { className: 'ra-voice-ms' }, secondsLabel(message.audio.ms)),
                      )
                    : null,
                  h('span', { className: 'ra-bubble-text' }, message.text),
                ),
                h(
                  'div',
                  { className: 'ra-msgtime' },
                  formatTime(message.at),
                  message.pendingAudio ? ' · 转语音中' : '',
                ),
              ),
            )
          : h(
              'div',
              { className: 'ra-chatempty' },
              '它也在看这一节。',
              h('br'),
              '这节有意思的话，过几秒它会说一句话，还会读给你听；',
              h('br'),
              '没什么可说的，它就安静陪你读。等不及可以点下面的「让它说说这一节」。',
            ),
        thinking ? h('div', { className: 'ra-typing' }, h('i', null), h('i', null), h('i', null)) : null,
      );

      const chatFoot = h(
        'div',
        { className: 'ra-chatfoot' },
        error ? h('div', { className: 'ra-err' }, error) : null,
        h(
          'div',
          { className: 'ra-inputrow' },
          h('input', {
            className: 'ra-input',
            value: draft,
            placeholder: '跟它说点什么…',
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                sendMessage();
              }
            },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'ra-btn ra-btn-primary',
              onClick: () => sendMessage(),
              disabled: !draft.trim(),
            },
            '说',
          ),
        ),
        h(
          'div',
          { className: 'ra-chatops' },
          h(
            'button',
            {
              type: 'button',
              className: 'ra-link',
              disabled: busy || !book,
              onClick: () => requestTick('react'),
            },
            '让它说说这一节',
          ),
          h('span', { className: 'ra-dot' }, '·'),
          h(
            'label',
            { className: 'ra-link ra-file' },
            '换一本',
            h('input', {
              type: 'file',
              accept: '.txt,.md,.text,.docx,text/plain',
              onChange: (event) => {
                const file = event.target.files && event.target.files[0];
                event.target.value = '';
                importFile(file);
              },
            }),
          ),
        ),
      );

      const chat = h(
        'aside',
        { className: 'ra-chat' + (narrow ? (drawer === 'chat' ? ' is-open' : '') : '') },
        chatHeader,
        chatBody,
        chatFoot,
      );

      const scrim =
        narrow && drawer
          ? h('div', {
              className: 'ra-scrim',
              onClick: () => setDrawer(''),
            })
          : null;

      const peekBar =
        narrow && peek && drawer !== 'chat'
          ? h(
              'button',
              { type: 'button', className: 'ra-peek', onClick: () => setDrawer('chat') },
              h('span', { className: 'ra-peek-who' }, '陪你读'),
              h('span', { className: 'ra-peek-text' }, peek),
            )
          : null;

      return h(
        'div',
        { className: 'ra-shell', 'data-narrow': narrow ? 'true' : 'false' },
        header,
        h('div', { className: 'ra-body' }, toc, reading, chat, scrim, peekBar),
      );
    }

    // ── 4. 样式 ─────────────────────────────────────────────────

    const CSS = `
      .ra-shell { --ra-line: var(--dsw-alias-border-l3, rgba(120,130,150,.28));
        --ra-card: var(--dsw-alias-bg-layer-1, #fff);
        --ra-soft: var(--dsw-alias-bg-layer-2, #f6f7f9);
        --ra-ink: var(--dsw-alias-label-primary, #1d2129);
        --ra-dim: var(--dsw-alias-label-secondary, #5c6470);
        --ra-faint: var(--dsw-alias-label-tertiary, #8b939f);
        --ra-accent: var(--dsw-alias-brand-primary, #4c7dff);
        position:relative; flex:1; min-height:0; height:100%; display:flex; flex-direction:column;
        background: var(--dsw-alias-bg-base, #fff); color: var(--ra-ink); box-sizing:border-box; }

      .ra-top { display:flex; align-items:center; gap:10px; padding:10px 14px; border-bottom:.5px solid var(--ra-line); flex:0 0 auto; }
      .ra-heading { display:flex; flex-direction:column; min-width:0; flex:1; }
      .ra-heading strong { font-size:15px; font-weight:650; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .ra-sub { font-size:11.5px; color:var(--ra-faint); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .ra-actions { display:flex; align-items:center; gap:6px; flex:0 0 auto; }

      .ra-body { flex:1; min-height:0; display:grid; grid-template-columns: 198px minmax(0,1fr) 306px; }

      .ra-tone { font:inherit; font-size:12px; color:var(--ra-dim); background:var(--ra-card);
        border:.5px solid var(--ra-line); border-radius:999px; padding:5px 8px; cursor:pointer; max-width:120px; }

      .ra-btn { display:inline-flex; align-items:center; justify-content:center; gap:4px; font:inherit; font-size:12.5px;
        line-height:1; padding:8px 12px; border-radius:999px; border:.5px solid var(--ra-line);
        background:var(--ra-card); color:var(--ra-dim); cursor:pointer; white-space:nowrap; }
      .ra-btn:hover { border-color:var(--ra-accent); color:var(--ra-ink); }
      .ra-btn[disabled] { opacity:.45; cursor:default; }
      .ra-btn-primary { background:var(--ra-accent); border-color:transparent; color:#fff; }
      .ra-btn-primary:hover { color:#fff; opacity:.92; }
      .ra-file { position:relative; overflow:hidden; }
      .ra-file input { position:absolute; inset:0; opacity:0; cursor:pointer; }
      .ra-iconbtn { font:inherit; font-size:16px; line-height:1; width:32px; height:32px; border-radius:10px;
        border:.5px solid var(--ra-line); background:var(--ra-card); color:var(--ra-dim); cursor:pointer; }
      .ra-link { font:inherit; font-size:11.5px; color:var(--ra-faint); background:none; border:0; cursor:pointer;
        padding:2px 4px; position:relative; overflow:hidden; }
      .ra-link:hover { color:var(--ra-accent); }
      .ra-link input { position:absolute; inset:0; opacity:0; cursor:pointer; }

      /* 左：书架 + 目录 */
      .ra-toc { display:flex; flex-direction:column; min-height:0; border-right:.5px solid var(--ra-line); background:var(--ra-soft); }
      .ra-lib { flex:0 0 auto; max-height:34%; overflow:auto; padding:10px 8px 8px; border-bottom:.5px solid var(--ra-line); }
      .ra-lib-title { margin:2px 6px 6px; font-size:11px; letter-spacing:.08em; color:var(--ra-faint); text-transform:uppercase; }
      .ra-lib-empty { margin:0 6px; font-size:11.5px; color:var(--ra-faint); line-height:1.7; }
      .ra-book { display:flex; align-items:stretch; border-radius:9px; }
      .ra-book.is-active { background:var(--ra-card); box-shadow: inset 0 0 0 .5px var(--ra-line); }
      .ra-book-open { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; text-align:left; font:inherit;
        background:none; border:0; padding:6px 8px; cursor:pointer; color:inherit; }
      .ra-book-name { font-size:12.5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .ra-book-meta { font-size:10.5px; color:var(--ra-faint); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .ra-book-del { border:0; background:none; color:var(--ra-faint); cursor:pointer; font-size:14px; padding:0 7px; }
      .ra-book-del:hover { color:var(--dsw-alias-state-error-primary, #e5484d); }

      .ra-chapters { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; padding:6px 6px 16px; -webkit-overflow-scrolling:touch; }
      .ra-chapter { width:100%; display:flex; align-items:baseline; gap:6px; text-align:left; font:inherit; font-size:12.5px;
        background:none; border:0; border-radius:8px; padding:7px 8px; cursor:pointer; color:var(--ra-dim); }
      .ra-chapter:hover { background:var(--ra-card); }
      .ra-chapter.is-active { background:var(--ra-card); color:var(--ra-ink); font-weight:600; box-shadow: inset 2px 0 0 var(--ra-accent); }
      .ra-chapter-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .ra-chapter-count { font-size:10.5px; color:var(--ra-faint); flex:0 0 auto; font-weight:400; }

      /* 中：阅读区 */
      .ra-read { min-width:0; min-height:0; overflow:auto; overscroll-behavior:contain; padding:0 0 8px; -webkit-overflow-scrolling:touch; }
      .ra-page { max-width:44em; margin:0 auto; padding:26px clamp(18px,6vw,54px) 18px; box-sizing:border-box; }
      .ra-pagehead { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:14px;
        padding-bottom:10px; border-bottom:.5px dashed var(--ra-line); }
      .ra-chapname { font-size:12px; color:var(--ra-faint); letter-spacing:.02em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .ra-pageno { font-size:11px; color:var(--ra-faint); flex:0 0 auto; }
      .ra-text p { margin:0 0 .95em; font-size:17px; line-height:1.95; letter-spacing:.01em; color:var(--ra-ink); text-align:justify; }
      .ra-text p:first-child { text-indent:0; }
      .ra-nav { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-top:22px;
        padding-top:14px; border-top:.5px solid var(--ra-line); }
      .ra-nav-mid { font-size:11.5px; color:var(--ra-faint); }
      .ra-readbtn.is-on { border-color:var(--ra-accent); color:var(--ra-accent); }

      .ra-hello { max-width:34em; margin:0 auto; padding:48px 24px; text-align:center; display:flex; flex-direction:column; align-items:center; gap:12px; }
      .ra-hello-icon { width:64px; height:64px; border-radius:20px; display:flex; align-items:center; justify-content:center;
        background:var(--ra-soft); color:var(--ra-accent); }
      .ra-hello h1 { margin:0; font-size:19px; font-weight:650; }
      .ra-hello p { margin:0; font-size:13px; line-height:1.85; color:var(--ra-faint); }
      .ra-drop { margin-top:6px; display:inline-flex; align-items:center; justify-content:center; position:relative; overflow:hidden;
        padding:11px 26px; border-radius:999px; background:var(--ra-accent); color:#fff; font-size:13.5px; cursor:pointer; }
      .ra-drop input { position:absolute; inset:0; opacity:0; cursor:pointer; }
      .ra-hint { font-size:11px; color:var(--ra-faint); }

      /* 右：陪读对话 */
      .ra-chat { display:flex; flex-direction:column; min-height:0; border-left:.5px solid var(--ra-line); background:var(--ra-soft); }
      .ra-chathead { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:9px 10px 9px 12px; border-bottom:.5px solid var(--ra-line); }
      .ra-chatwho { display:flex; align-items:center; gap:6px; min-width:0; color:var(--ra-dim); }
      .ra-chatwho strong { font-size:12.5px; font-weight:650; color:var(--ra-ink); }
      .ra-chatstate { font-size:11px; color:var(--ra-faint); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .ra-chathead-right { display:flex; align-items:center; gap:4px; }

      .ra-chatlist { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; padding:12px 12px 4px; display:flex; flex-direction:column; gap:10px; -webkit-overflow-scrolling:touch; }
      .ra-chatempty { margin:auto 0; text-align:center; font-size:11.5px; line-height:2; color:var(--ra-faint); }
      .ra-msg { display:flex; flex-direction:column; gap:3px; max-width:100%; }
      .ra-msg.is-ai { align-items:flex-start; }
      .ra-msg.is-me { align-items:flex-end; }
      .ra-bubble { max-width:88%; font-size:13.5px; line-height:1.7; padding:8px 11px; border-radius:14px; white-space:pre-wrap; overflow-wrap:anywhere; }
      .ra-msg.is-ai .ra-bubble { background:var(--ra-card); border:.5px solid var(--ra-line); border-top-left-radius:5px; }
      .ra-msg.is-me .ra-bubble { background:var(--ra-accent); color:#fff; border-top-right-radius:5px; }
      .ra-msgtime { font-size:9.5px; color:var(--ra-faint); }
      .ra-typing { display:flex; gap:4px; padding:6px 4px; }
      .ra-typing i { width:5px; height:5px; border-radius:50%; background:var(--ra-faint); animation:ra-blink 1.1s infinite ease-in-out; }
      .ra-typing i:nth-child(2) { animation-delay:.15s; }
      .ra-typing i:nth-child(3) { animation-delay:.3s; }
      @keyframes ra-blink { 0%,80%,100% { opacity:.25; transform:translateY(0); } 40% { opacity:1; transform:translateY(-2px); } }

      .ra-bubble { display:flex; flex-direction:column; gap:5px; }
      .ra-bubble-text { display:block; }
      .ra-voice { display:inline-flex; align-items:center; gap:7px; font:inherit; font-size:12px; cursor:pointer;
        border:0; background:rgba(120,130,150,.14); color:inherit; border-radius:999px; padding:5px 10px 5px 8px; }
      .ra-msg.is-me .ra-voice { background:rgba(255,255,255,.22); color:#fff; }
      .ra-voice:hover { opacity:.85; }
      .ra-voice-icon { font-size:10px; line-height:1; }
      .ra-voice-bars { display:inline-flex; align-items:flex-end; gap:2px; height:12px; }
      .ra-voice-bars i { width:2px; border-radius:1px; background:currentColor; opacity:.55; height:4px; }
      .ra-voice-bars i:nth-child(2) { height:9px; }
      .ra-voice-bars i:nth-child(3) { height:6px; }
      .ra-voice-bars i:nth-child(4) { height:11px; }
      .ra-voice-bars i:nth-child(5) { height:5px; }
      .ra-voice-ms { font-size:11px; opacity:.8; }

      .ra-voicebtn { font-size:14px; opacity:.5; }
      .ra-voicebtn.is-on { opacity:1; border-color:var(--ra-accent); color:var(--ra-accent); }
      .ra-voicepick { font-size:11px; padding:4px 6px; max-width:52px; margin-left:2px; }
      .ra-chat-tone { font-size:11.5px; padding:4px 6px; max-width:76px; }

      .ra-chatfoot { flex:0 0 auto; padding:8px 10px 10px; border-top:.5px solid var(--ra-line); background:var(--ra-card); }
      .ra-err { font-size:11px; color:var(--dsw-alias-state-error-primary, #e5484d); padding:0 2px 6px; }
      .ra-inputrow { display:flex; gap:6px; align-items:center; }
      .ra-input { flex:1; min-width:0; font:inherit; font-size:13px; padding:8px 10px; border-radius:10px;
        border:.5px solid var(--ra-line); background:var(--ra-soft); color:var(--ra-ink); outline:none; }
      .ra-input:focus { border-color:var(--ra-accent); }
      .ra-chatops { display:flex; align-items:center; gap:2px; padding-top:6px; }
      .ra-dot { color:var(--ra-faint); font-size:11px; }

      .ra-only-narrow { display:none; }
      .ra-scrim { display:none; }

      /* 窄屏：目录和对话变成抽屉，右下角冒小气泡 */
      .ra-shell[data-narrow="true"] .ra-body { grid-template-columns: minmax(0,1fr); }
      .ra-shell[data-narrow="true"] .ra-only-narrow { display:inline-flex; align-items:center; justify-content:center; }
      .ra-shell[data-narrow="true"] .ra-only-wide { display:none; }
      .ra-shell[data-narrow="true"] .ra-toc { position:absolute; z-index:30; top:53px; bottom:0; left:0; width:min(78vw,300px);
        transform:translateX(-102%); transition:transform .2s ease; box-shadow:0 8px 30px rgba(0,0,0,.18); }
      .ra-shell[data-narrow="true"] .ra-toc.is-open { transform:none; }
      .ra-shell[data-narrow="true"] .ra-chat { position:absolute; z-index:31; left:0; right:0; bottom:0; height:64%;
        border-left:0; border-top:.5px solid var(--ra-line); border-radius:16px 16px 0 0; transform:translateY(102%);
        transition:transform .22s ease; box-shadow:0 -10px 34px rgba(0,0,0,.18); }
      .ra-shell[data-narrow="true"] .ra-chat.is-open { transform:none; }
      .ra-shell[data-narrow="true"] .ra-scrim { display:block; position:absolute; inset:0; z-index:29; background:rgba(10,12,16,.28); }
      .ra-shell[data-narrow="true"] .ra-text p { font-size:16.5px; line-height:1.9; }
      .ra-shell[data-narrow="true"] .ra-page { padding:18px 18px 12px; }

      .ra-peek { position:absolute; z-index:28; left:12px; right:12px; bottom:14px; display:flex; align-items:center; gap:8px;
        text-align:left; font:inherit; font-size:12.5px; line-height:1.5; padding:9px 12px; border-radius:14px;
        background:var(--ra-card); color:var(--ra-ink); border:.5px solid var(--ra-line);
        box-shadow:0 8px 26px rgba(0,0,0,.16); animation:ra-rise .22s ease-out; }
      .ra-peek-who { flex:0 0 auto; font-size:10.5px; color:var(--ra-accent); font-weight:650; }
      .ra-peek-text { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      @keyframes ra-rise { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:none; } }

      @media (max-width:1100px) {
        .ra-shell:not([data-narrow="true"]) .ra-body { grid-template-columns: 176px minmax(0,1fr) 274px; }
      }
    `;

    // ── 5. 注册 ─────────────────────────────────────────────────

    function apply(ctx) {
      ctx.effect(() => {
        const existing = document.getElementById('dsh-read-together-style');
        if (existing) return () => {};
        const style = document.createElement('style');
        style.id = 'dsh-read-together-style';
        style.textContent = CSS;
        document.head.append(style);
        return () => style.remove();
      }, 'read-together: 样式');

      // 左侧栏入口（收在「其他」里，见 dsh-sidebar-other）
      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 22, label: '陪读' }, ReadIcon),
          ),
        'read-together: 左侧栏入口',
      );

      ctx.effect(
        () =>
          ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: PANEL_ID }, ReadalongPanel),
          ),
        'read-together: 主面板',
      );
    }

    return {
      inject: ['slots'],
      apply,
      __internals: {
        ReadalongPanel,
        paragraphsOf,
        formatChars,
        secondsLabel,
        panelId: PANEL_ID,
      },
    };
  },
});
