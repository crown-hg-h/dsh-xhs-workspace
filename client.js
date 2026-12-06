window.__ModuleLoader__.load({
  id: '@local/dsh-xhs-workspace',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react')
    const panel = 'xhs-workspace'
    const conversation = 'xhs-workspace.conversation'
    const css = `
      .xhs-host {display:flex; position:relative; flex:1; height:100%; min-height:0; min-width:0; gap:8px; background:#f4f4f4; padding:8px; box-sizing:border-box}
      .xhs-frame {flex:1 1 0; min-width:0; height:100%; border:1px solid #e5e5e5; border-radius:14px; background:#fff}
      .xhs-chat {--dsw-alias-button-primary-fill:#c81032; flex:0 1 38%; min-width:300px; max-width:530px; display:flex; flex-direction:column; min-height:0; background:var(--dsw-alias-bg-base, Canvas); color:var(--dsw-alias-label-primary, CanvasText); border:1px solid var(--dsw-alias-border-l2, GrayText); border-radius:14px; overflow:hidden}
      .xhs-chat > header {display:flex; align-items:center; gap:12px; padding:13px 16px; border-bottom:1px solid var(--dsw-alias-border-l2, GrayText)}
      .xhs-chat > header > strong {margin-right:auto; font-size:16px}
      .xhs-chat > header > span {font-size:12px; color:var(--dsw-alias-label-secondary, CanvasText); min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
      .xhs-chat-button {background:var(--dsw-alias-interactive-bg-hover, ButtonFace); color:var(--dsw-alias-label-primary, ButtonText); border:0; border-radius:6px; cursor:pointer; padding:5px 9px}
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
    function Conversation({ sessions, scope, SessionProvider, renderSlot }) {
      const [session, setSession] = useState(null)
      const [error, setError] = useState(false)
      const [attempt, setAttempt] = useState(0)
      useEffect(() => {
        const controller = new AbortController()
        let retained
        const id = panel + '-' + scope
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
      }, [scope, sessions, attempt])
      if (session) return h(SessionProvider, { session }, renderSlot(conversation, {}))
      return h('div', { role: 'status', className: 'xhs-chat-status' }, error
        ? h('button', { type: 'button', className: 'xhs-chat-button', onClick: () => { setError(false); setAttempt(attempt + 1) } }, '对话连接失败，重试')
        : '正在打开 DSH 会话…')
    }

    function Workspace({ sessions, SessionProvider, renderSlot }) {
      const frame = useRef(null)
      const [open, setOpen] = useState(false)
      const [scope, setScope] = useState('favorites')
      const [section, setSection] = useState('library')
      const [noteTitle, setNoteTitle] = useState('')
      const publishing = section === 'publish'
      const asking = section === 'library' && open
      const chatScope = publishing ? 'publish' : scope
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
        }
        window.addEventListener('message', receive)
        return () => window.removeEventListener('message', receive)
      }, [])
      useEffect(() => { notify() }, [asking])
      function closeQuestions() {
        setOpen(false)
        notify(false, true)
      }
      return h('div', { className: 'xhs-host', 'data-section': section },
        h('style', null, css),
        h('iframe', { ref: frame, className: 'xhs-frame', title: '红薯笔记', src: '/xhs-workspace/', onLoad: () => notify() }),
        (asking || publishing) && h('aside', { className: 'xhs-chat', 'aria-label': publishing ? '发笔记 AI 对话' : 'DSH 问答' },
          h('header', null, h('strong', null, publishing ? 'AI 对话' : '问答'),
            publishing ? h('span', null, '发笔记') : h('span', { title: noteTitle }, noteTitle || (scope === 'mine' ? '我的笔记' : '全部收藏')),
            asking && h('button', { type: 'button', className: 'xhs-chat-button', 'aria-label': '收起问答', onClick: closeQuestions }, '×')),
          h('div', { className: 'xhs-chat-body' }, h(Conversation, { key: chatScope, sessions, scope: chatScope, SessionProvider, renderSlot }))))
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
