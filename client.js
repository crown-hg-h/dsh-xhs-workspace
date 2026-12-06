window.__ModuleLoader__.load({
  id: '@local/dsh-xhs-workspace',
  factory(require) {
    const { createElement: h, useCallback, useEffect, useRef, useState, useSyncExternalStore } = require('react')
    const panel = 'xhs-workspace'
    const conversation = 'xhs-workspace.conversation'
    const originalPublishSession = 'xhs-workspace-publish'
    const publishSessionKey = 'xhs-workspace.active-publish-session'
    const publishHistoryKey = 'xhs-workspace.publish-history'
    const isPublishSession = id => typeof id === 'string' && /^xhs-workspace-publish(?:-[a-f0-9]{32})?$/.test(id)
    const css = `
      .xhs-host {display:flex; position:relative; flex:1; height:100%; min-height:0; min-width:0; gap:8px; background:#f4f4f4; padding:8px; box-sizing:border-box}
      .xhs-frame {flex:1 1 0; min-width:0; height:100%; border:1px solid #e5e5e5; border-radius:14px; background:#fff}
      .xhs-chat {--dsw-alias-button-primary-fill:#c81032; flex:0 1 38%; min-width:300px; max-width:530px; display:flex; flex-direction:column; min-height:0; background:var(--dsw-alias-bg-base, Canvas); color:var(--dsw-alias-label-primary, CanvasText); border:1px solid var(--dsw-alias-border-l2, GrayText); border-radius:14px; overflow:hidden}
      .xhs-chat > header {display:flex; align-items:center; gap:12px; padding:13px 16px; border-bottom:1px solid var(--dsw-alias-border-l2, GrayText)}
      .xhs-chat > header > strong {margin-right:auto; font-size:16px}
      .xhs-chat > header > span {font-size:12px; color:var(--dsw-alias-label-secondary, CanvasText); min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
      .xhs-chat-button {background:var(--dsw-alias-interactive-bg-hover, ButtonFace); color:var(--dsw-alias-label-primary, ButtonText); border:0; border-radius:6px; cursor:pointer; padding:5px 9px}
      .xhs-session-picker {display:flex; gap:6px; align-items:center; flex:1; min-width:0}
      .xhs-session-picker select {flex:1 1 0; width:0; min-width:0; padding:5px; border:1px solid var(--dsw-alias-border-l2, GrayText); border-radius:6px; background:var(--dsw-alias-bg-base, Canvas); color:inherit; font:inherit; font-size:12px}
      .xhs-session-picker button {flex:none; white-space:nowrap; font-size:12px}
      .xhs-session-error {margin:0; padding:6px 16px; font-size:12px}
      .xhs-chat-body {flex:1; min-height:0; display:flex; flex-direction:column; overflow:auto}
      .xhs-chat-body > * {flex:1; min-height:0}
      .xhs-chat-status {padding:18px}
      @media(max-width:850px) {.xhs-chat {position:absolute; top:8px; bottom:8px; right:8px; width:min(420px, calc(100% - 16px)); min-width:0; box-shadow:0 12px 36px #18181829; z-index:2}}
      @media(max-width:850px) {
        .xhs-host[data-section=publish] {flex-direction:column}
        .xhs-host[data-section=publish] .xhs-frame {flex:1 1 55%; width:100%; height:auto; min-height:0}
        .xhs-host[data-section=publish] .xhs-chat {position:relative; inset:auto; flex:1 1 45%; width:100%; max-width:none; box-shadow:none}
      }
    `
    function Icon() {
      return h('img', { src: '/xhs-workspace/icon.png', width: 20, height: 20, alt: '' })
    }
    function NativeView({ renderSlot }) {
      return renderSlot('conversation.session', { view: 'chat' })
    }
    function NativeConversation({ renderFactorySlot }) {
      return renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false }, { slots: { views: NativeView } })
    }
    function Conversation({ sessions, id, SessionProvider, renderSlot }) {
      const [session, setSession] = useState(null)
      const [error, setError] = useState(false)
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        const controller = new AbortController()
        let retained
        async function init() {
          try {
            if (!sessions.list.getSnapshot().byId[id]) {
              const created = await sessions.create({ sessionId: id })
              if (created !== id) throw new Error('Unexpected workspace session')
            }
            controller.signal.throwIfAborted()
            retained = sessions.retain(id, { source: panel, signal: controller.signal })
            await retained.ready
            controller.signal.throwIfAborted()
            setSession(retained)
          } catch (failure) {
            retained?.release()
            retained = null
            if (!controller.signal.aborted) {
              console.warn('[xhs-workspace]', failure)
              setError(true)
            }
          }
        }
        void init()
        return () => { controller.abort(); retained?.release() }
      }, [id, sessions, attempt])
      if (session) return h(SessionProvider, { session }, renderSlot(conversation, {}))
      return h('div', { role: 'status', className: 'xhs-chat-status' }, error
        ? h('button', { type: 'button', className: 'xhs-chat-button', onClick: () => { setError(false); setAttempt(attempt + 1) } }, '对话连接失败，重试')
        : '正在打开 DSH 会话…')
    }

    function SessionPicker({ sessions, id, history, switching, select }) {
      const snapshot = useSyncExternalStore(
        useCallback(listener => sessions.list.subscribe(listener), [sessions]),
        useCallback(() => sessions.list.getSnapshot(), [sessions]))
      const ids = [...new Set([...history, ...snapshot.ids.filter(isPublishSession)])]
      if (!ids.includes(id)) ids.unshift(id)
      return h('div', { className: 'xhs-session-picker' },
        h('select', { name: 'publish-session', 'aria-label': '选择发笔记对话', value: id, disabled: switching,
          onChange: event => select(event.target.value) },
          ids.map((option, index) => {
            const session = snapshot.byId[option]
            const title = (!session?.blank && session?.displayTitle) ||
              (option === originalPublishSession ? '原发笔记对话' : '发笔记对话 ' + (ids.length - index))
            return h('option', { key: option, value: option }, title)
          })),
        h('button', { type: 'button', className: 'xhs-chat-button', disabled: switching, onClick: () => {
          const id = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('')
          select(originalPublishSession + '-' + id)
        } }, '新建对话'))
    }

    function lastPublishSession() {
      try {
        const id = window.localStorage.getItem(publishSessionKey)
        if (isPublishSession(id)) return id
      } catch {}
      return originalPublishSession
    }

    function storedPublishHistory() {
      try {
        const ids = JSON.parse(window.localStorage.getItem(publishHistoryKey))
        if (Array.isArray(ids)) return ids.filter(isPublishSession)
      } catch {}
      return []
    }

    function Workspace({ sessions, SessionProvider, renderSlot }) {
      const frame = useRef(null)
      const [open, setOpen] = useState(false)
      const [scope, setScope] = useState('favorites')
      const [section, setSection] = useState('library')
      const [noteTitle, setNoteTitle] = useState('')
      const [publishId, setPublishId] = useState(lastPublishSession)
      const [publishHistory, setPublishHistory] = useState(storedPublishHistory)
      const entrySession = useRef(publishId)
      const pendingSession = useRef('')
      const [switching, setSwitching] = useState(false)
      const [switchError, setSwitchError] = useState('')
      const publishing = section === 'publish'
      const asking = section === 'library' && open
      const chatId = publishing ? publishId : panel + '-' + scope
      const notify = (shown = asking, restoreFocus = false) => frame.current?.contentWindow?.postMessage({
        type: 'xhs:chat-state', open: shown, restoreFocus
      }, '/')
      useEffect(() => {
        function receive(event) {
          if (event.source !== frame.current?.contentWindow || event.origin !== window.location.origin) return
          if (event.data?.type === 'xhs:toggle-chat') setOpen(value => !value)
          if (event.data?.type === 'xhs:scope' && ['mine', 'favorites'].includes(event.data.scope)) {
            setSection('library')
            setScope(event.data.scope)
          }
          if (event.data?.type === 'xhs:section' && ['publish', 'batch'].includes(event.data.section)) setSection(event.data.section)
          if (event.data?.type === 'xhs:note' && typeof event.data.title === 'string') setNoteTitle(event.data.title.slice(0, 300))
          if (event.data?.type === 'xhs:publish-history' && Array.isArray(event.data.ids)) {
            setPublishHistory(history => [...new Set([...history, ...event.data.ids.filter(isPublishSession)])])
          }
          if (event.data?.type === 'xhs:publish-session-result' && pendingSession.current === event.data.id) {
            pendingSession.current = ''
            setSwitching(false)
            if (event.data.error) setSwitchError(event.data.error)
            else {
              setPublishId(event.data.id)
              setPublishHistory(history => history.includes(event.data.id) ? history : [event.data.id, ...history])
              try { window.localStorage.setItem(publishSessionKey, event.data.id) } catch {}
            }
          }
        }
        window.addEventListener('message', receive)
        return () => window.removeEventListener('message', receive)
      }, [])
      useEffect(() => { notify() }, [asking])
      useEffect(() => {
        try { window.localStorage.setItem(publishHistoryKey, JSON.stringify(publishHistory)) } catch {}
      }, [publishHistory])
      function selectPublishSession(id) {
        const target = frame.current?.contentWindow
        if (!target || !isPublishSession(id) || id === publishId || pendingSession.current) return
        pendingSession.current = id
        setSwitchError('')
        setSwitching(true)
        target.postMessage({ type: 'xhs:select-publish-session', id }, '/')
      }
      function closeQuestions() {
        setOpen(false)
        notify(false, true)
      }
      return h('div', { className: 'xhs-host', 'data-section': section },
        h('style', null, css),
        h('iframe', { ref: frame, className: 'xhs-frame', title: '红薯笔记',
          src: '/xhs-workspace/?publishSession=' + entrySession.current, onLoad: () => notify() }),
        (asking || publishing) && h('aside', { className: 'xhs-chat', 'aria-label': publishing ? '发笔记 AI 对话' : 'DSH 问答' },
          h('header', null, h('strong', null, publishing ? 'AI 对话' : '问答'),
            publishing ? h(SessionPicker, { sessions, id: publishId, history: publishHistory, switching, select: selectPublishSession })
              : h('span', { title: noteTitle }, noteTitle || (scope === 'mine' ? '我的笔记' : '全部收藏')),
            asking && h('button', { type: 'button', className: 'xhs-chat-button', 'aria-label': '收起问答', onClick: closeQuestions }, '×')),
          publishing && switchError && h('p', { className: 'xhs-session-error', role: 'alert' }, switchError),
          h('div', { className: 'xhs-chat-body' }, h(Conversation, { key: chatId, sessions, id: chatId, SessionProvider, renderSlot }))))
    }

    return {
      inject: ['slots', 'layout', 'sessions'],
      apply(ctx) {
        ctx.slots.inject('main', function* () {
          yield ctx.slots.register({ name: 'main', key: panel, children: { [conversation]: { kind: 'single', scope: 'session' } } },
            props => h(Workspace, { ...props, sessions: ctx.sessions }))
          yield ctx.slots.register({ name: conversation }, NativeConversation)
        })
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panel, order: 31, label: () => '红薯笔记'
        }, Icon))
      }
    }
  }
})
