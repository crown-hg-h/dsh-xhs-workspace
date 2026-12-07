const $ = id => document.getElementById(id)
const state = {
  scope: 'favorites', folder: '', notes: [], folders: [], account: null, checkingAccount: true,
  selected: '', draft: '', reply: null, load: 0, busy: false, libraryDirty: false
}
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
const shortTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const make = (tag, text, className) => {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}
const button = (text, click, className = 'button') => {
  const node = make('button', text, className)
  node.type = 'button'
  node.addEventListener('click', click)
  return node
}
const postParent = data => window.parent.postMessage(data, '/')
const transcriptionStages = {
  starting: '正在准备视频…', downloading: '正在读取视频音轨…',
  preparing: '正在准备本地语音模型…', transcribing: '正在转写视频口播…'
}
let transcriptView
let batchView

async function api(route, { params, input, signal, keepalive } = {}) {
  const url = new URL('api/' + route, window.location.href)
  if (params) url.search = new URLSearchParams(params)
  const res = await fetch(url, input ? {
    method: 'POST', signal, keepalive, headers: { 'content-type': 'application/json', 'x-xhs-workspace': '1' },
    body: JSON.stringify(input)
  } : { cache: 'no-store', signal })
  const result = await res.json().catch(() => null)
  if (!res.ok || !result) throw new Error(result?.error || '工作台未连接到 DSH。')
  return result
}

function setNotice(message, error = false) {
  const notice = $('notice')
  notice.hidden = !message
  notice.textContent = message
  notice.dataset.error = String(error)
}

function setAccount(account) {
  state.account = account
  state.checkingAccount = false
  $('account').removeAttribute('aria-disabled')
  $('account').dataset.connected = Boolean(account)
  $('account').querySelector('span').textContent = account ? (account.name || '已登录') : '扫码登录'
}

function drawFolders() {
  const group = $('folders')
  const active = document.activeElement?.dataset.folder
  group.replaceChildren(...state.folders.map(folder => {
    const control = button('', () => changeScope('favorites', folder.title), 'nav-item')
    control.dataset.folder = folder.title
    const count = make('span', folder.incomplete && !folder.count ? '—' : String(folder.count), 'folder-count')
    if (folder.incomplete) count.title = '专辑尚未完整同步'
    control.append(make('span', '└'), make('span', folder.title), count)
    if (!batchView && $('publish-view').hidden && state.scope === 'favorites' && state.folder === folder.title) control.setAttribute('aria-current', 'page')
    return control
  }))
  if (active) [...group.children].find(item => item.dataset.folder === active)?.focus()
}

function cover(note, fallback = false) {
  if (!note.cover) return fallback ? make('div', '▤', 'cover cover-placeholder') : null
  const img = make('img', '', 'cover')
  img.src = note.cover
  img.alt = ''
  img.loading = 'lazy'
  img.referrerPolicy = 'no-referrer'
  img.addEventListener('error', () => img.replaceWith(make('div', '▤', 'cover cover-placeholder')), { once: true })
  return img
}

const publication = value => value ? date.format(value < 1e11 ? value * 1000 : value) : ''
function renderLibrary(data) {
  state.notes = data.notes
  state.folders = data.folders
  drawFolders()
  const updated = data.sync?.time ? '上次同步 ' + shortTime.format(new Date(data.sync.time)) : ''
  const shown = data.notes.length + ' 篇' + ($('search').value.trim() ? '匹配笔记' : '笔记')
  $('metadata').textContent = updated ? shown + ' · ' + updated : shown
  if (data.sync?.warning && $('notice').hidden) setNotice(data.sync.warning)
  $('cards').replaceChildren(...data.notes.map(note => {
    const item = button('', () => void openNote(note.id), 'card')
    item.dataset.note = note.id
    const copy = make('div', '', 'card-copy')
    copy.append(make('strong', note.title))
    const info = state.scope === 'mine' ? publication(note.published) || note.author : note.author
    if (info) copy.append(make('small', info))
    item.append(cover(note, true), copy)
    return item
  }))
  const empty = $('empty')
  empty.hidden = !!data.notes.length
  if (empty.hidden) return
  const query = $('search').value.trim()
  const message = query ? '换个标题、作者或关键词试试。正文和评论在加载详情后可搜索。'
    : state.checkingAccount ? '正在检查登录状态…' : state.account ? '同步后，笔记会出现在这里。'
      : '扫码登录后即可同步。也可以先导入收藏插件导出的 JSON。'
  empty.replaceChildren(
    make('h2', query ? '没有找到匹配的笔记' : state.scope === 'mine'
      ? (data.sync ? '网页版暂无已发布笔记' : '还没有同步我的笔记') : '还没有收藏笔记'),
    make('p', message)
  )
  if (!query && !state.checkingAccount) empty.append(button(state.account ? '立即同步' : '扫码登录', state.account ? sync : showLogin, 'button primary'))
}

async function loadLibrary() {
  const request = ++state.load
  try {
    const data = await api('library', { params: { scope: state.scope, folder: state.folder, q: $('search').value } })
    if (request === state.load) renderLibrary(data)
  } catch (error) {
    if (request === state.load) setNotice(error.message, true)
  }
}

function clearCurrentNote() {
  postParent({ type: 'xhs:note', title: '' })
  void api('view', { input: { scope: state.scope, noteId: null }, keepalive: true }).catch(() => {})
}

function closeReader() {
  const previous = state.selected
  if (previous) clearCurrentNote()
  state.selected = ''
  state.draft = ''
  state.reply = null
  transcriptView?.abort()
  transcriptView = null
  $('reader').hidden = true
  $('reader').querySelector('video')?.pause()
  $('reader').replaceChildren()
  $('browser-view').hidden = false
  document.querySelector('.main').scrollTop = state.listScroll ?? 0
  if (previous) document.querySelector('[data-note="' + previous + '"]')?.focus({ preventScroll: true })
  if (state.libraryDirty) {
    state.libraryDirty = false
    void loadLibrary()
  }
}

function changeScope(scope, folder = '') {
  closeBatch()
  closePublish()
  closeReader()
  state.scope = scope
  state.folder = folder
  state.listScroll = 0
  $('search').value = ''
  $('view-title').textContent = folder || (scope === 'mine' ? '我的笔记' : '全部收藏')
  $('sync').textContent = scope === 'mine' ? '同步笔记' : '同步收藏'
  for (const item of document.querySelectorAll('[data-scope]')) {
    if (!folder && item.dataset.scope === scope) item.setAttribute('aria-current', 'page')
    else item.removeAttribute('aria-current')
  }
  setNotice('')
  $('cards').replaceChildren()
  $('empty').hidden = true
  $('metadata').textContent = ''
  postParent({ type: 'xhs:scope', scope })
  void loadLibrary()
}

function closeBatch() {
  if (!batchView) return
  batchView.controller.abort()
  clearTimeout(batchView.timer)
  batchView = undefined
  $('batch-nav').removeAttribute('aria-current')
  $('batch-view').hidden = true
  $('top-actions').hidden = false
}

function setText(id, value) {
  const node = $(id)
  const text = String(value)
  if (node.textContent !== text) node.textContent = text
}

function renderBatch(view, result) {
  const { status, counts, completed, total, current, errors = [] } = result
  const active = status === 'running' || status === 'preparing'
  const control = $('batch-start')
  control.setAttribute('aria-disabled', String(active))
  setText('batch-start', status === 'preparing' ? '正在准备…' : active ? '批量转译中…'
    : counts?.failed ? '重新转译未完成视频' : '一键转译所有视频')
  const message = status === 'idle' ? '点击上方按钮开始转译。' : status === 'preparing' ? '正在检查已同步的笔记…'
    : !total ? '暂无可转译的视频笔记。' : status === 'done'
      ? (counts.failed ? '本次处理结束，部分笔记转译失败。' : '本次处理完成。')
      : '已处理 ' + completed + ' / ' + total + ' 篇笔记'
  setText('batch-status', message)
  $('batch-results').hidden = !total
  if (!total) return
  const progress = $('batch-progress')
  progress.max = total
  progress.value = completed
  $('batch-current').hidden = !current
  if (current) {
    const stage = current.total
      ? '正在转写第 ' + Math.min(current.completed + 1, current.total) + ' / ' + current.total + ' 段'
      : transcriptionStages[current.stage]
    setText('batch-current', current.title + ' · ' + stage)
  }
  for (const status of ['ready', 'existing', 'queued', 'failed', 'other']) setText('batch-' + status, counts[status])
  $('batch-other-row').hidden = !counts.other
  $('batch-failures').hidden = !errors.length
  if (view.failed !== errors.length) {
    view.failed = errors.length
    setText('batch-failures-title', '查看 ' + errors.length + ' 篇失败原因')
    $('batch-error-list').replaceChildren(...errors.map(error => {
      const item = make('li')
      item.append(make('strong', error.title), make('p', error.message, 'meta'))
      return item
    }))
  }
}

async function refreshBatch(view, start = false) {
  const { signal } = view.controller
  const control = $('batch-start')
  control.setAttribute('aria-disabled', 'true')
  if (start) {
    view.failed = undefined
    renderBatch(view, { status: 'preparing' })
  }
  try {
    const result = await api('transcription/batch', { input: start ? {} : undefined, signal })
    if (signal.aborted) return
    renderBatch(view, result)
    if (['running', 'preparing'].includes(result.status)) {
      view.timer = setTimeout(() => void refreshBatch(view), 1800)
    }
  } catch (error) {
    if (signal.aborted) return
    setText('batch-status', error.message)
    setText('batch-start', '一键转译所有视频')
    control.setAttribute('aria-disabled', 'false')
  }
}

function showBatch() {
  if (batchView) return
  closePublish()
  closeReader()
  batchView = { controller: new AbortController() }
  document.querySelector('.navigation [aria-current="page"]')?.removeAttribute('aria-current')
  $('batch-nav').setAttribute('aria-current', 'page')
  $('batch-nav').focus({ preventScroll: true })
  $('browser-view').hidden = true
  $('top-actions').hidden = true
  $('batch-results').hidden = true
  setText('batch-status', '正在读取转译进度…')
  $('batch-view').hidden = false
  document.querySelector('.main').scrollTop = 0
  postParent({ type: 'xhs:section', section: 'batch' })
  void refreshBatch(batchView)
}

let publishAccount
let publishCheck
let linkedDraft
let publishImages = []
let draftView
let draftSave
let draftTimer
const draftEdits = {}
let photoPreview
let publishDraftId
let publishPending = false
let publishUnconfirmed = false
let publishPreparing = false
let publishSwitching = false
const unconfirmedDrafts = new Set()
const isPublishSession = id => typeof id === 'string' && /^xhs-workspace-publish(?:-[a-f0-9]{32})?$/.test(id)
const requestedSession = new URLSearchParams(window.location.search).get('publishSession')
let publishSessionId = isPublishSession(requestedSession) ? requestedSession : 'xhs-workspace-publish'
const draftRequest = (sessionId, options) => api('publish/draft', { ...options, params: { sessionId } })

function startDraftView() {
  draftView = { controller: new AbortController(), id: publishSessionId }
  void refreshLinkedDraft(draftView)
}

function showPublish() {
  if (!$('publish-view').hidden) return
  closeBatch()
  closeReader()
  document.querySelector('.navigation [aria-current="page"]')?.removeAttribute('aria-current')
  $('publish-nav').setAttribute('aria-current', 'page')
  $('publish-nav').focus({ preventScroll: true })
  $('browser-view').hidden = true
  $('top-actions').hidden = true
  $('publish-view').hidden = false
  document.querySelector('.main').scrollTop = 0
  postParent({ type: 'xhs:section', section: 'publish' })
  void api('publish/sessions').then(({ ids }) => postParent({ type: 'xhs:publish-history', ids })).catch(() => {})
  startDraftView()
  if (!publishPending && !publishUnconfirmed) void checkPublishAccount()
}

function closePublish() {
  if ($('publish-view').hidden) return
  publishCheck?.abort()
  stopDraftView()
  saveDraftEdits()
  $('publish-nav').removeAttribute('aria-current')
  $('publish-view').hidden = true
  $('top-actions').hidden = false
}

function draftMessage(text) {
  $('draft-message').hidden = !text
  setText('draft-message', text)
}

const publishVisibility = () => $('publish-form').elements.namedItem('visibility')

function applyLinkedDraft(draft) {
  if (linkedDraft && draft.revision < linkedDraft.revision) return
  if (linkedDraft?.revision !== draft.revision) publishDraftId = undefined
  linkedDraft = draft
  if (!Object.hasOwn(draftEdits, 'visibility')) publishVisibility().value = draft.visibility
  for (const field of ['title', 'body']) {
    const control = $('note-' + field)
    if (!Object.hasOwn(draftEdits, field) && control.value !== draft[field]) {
      control.value = draft[field]
      control.setCustomValidity('')
    }
  }
  if (Object.hasOwn(draftEdits, 'images')) return
  if (draft.images.length === publishImages.length && draft.images.every((image, index) => image.id === publishImages[index].id)) return
  publishImages = draft.images
  $('note-images').value = ''
  $('note-images').setCustomValidity('')
  $('note-images').removeAttribute('aria-invalid')
  setText('note-images-help', publishImages.length ? '已添加 ' + publishImages.length + ' 张图片，点击缩略图看大图。'
    : '1–18 张 JPG 或 PNG，按选择顺序发布。')
  renderPublishImages('publish-images', publishImages)
}

async function refreshLinkedDraft(view) {
  try {
    const draft = await draftRequest(view.id, { signal: view.controller.signal })
    if (draftView === view) applyLinkedDraft(draft)
  } catch {} finally {
    if (draftView === view) view.timer = setTimeout(() => void refreshLinkedDraft(view), 600)
  }
}

function stopDraftView() {
  draftView?.controller.abort()
  clearTimeout(draftView?.timer)
  draftView = undefined
}

async function selectPublishDraft(id) {
  const reply = error => postParent({ type: 'xhs:publish-session-result', id, error })
  if (!isPublishSession(id)) return
  if (id === publishSessionId) return reply()
  if (publishSwitching || publishPending || publishPreparing || $('publish-confirm').open || $('publish-photo').open) {
    return reply('请先结束当前预览或发布，再切换对话。')
  }
  publishSwitching = true
  lockPublishFields()
  try {
    await flushDraftEdits()
    const draft = await draftRequest(id)
    stopDraftView()
    publishSessionId = id
    publishUnconfirmed = unconfirmedDrafts.has(id)
    publishDraftId = undefined
    linkedDraft = undefined
    applyLinkedDraft(draft)
    if (!$('publish-view').hidden) {
      startDraftView()
      if (publishUnconfirmed) {
        publishCheck?.abort()
        $('publish-login').hidden = false
        $('publish-recheck').hidden = true
        setText('publish-status', '此草稿的发布结果未确认。请先到小红书创作中心核对。')
      } else void checkPublishAccount()
    }
    reply()
  } catch (error) { reply(error.message) }
  finally {
    publishSwitching = false
    lockPublishFields()
  }
}

function flushDraftEdits() {
  clearTimeout(draftTimer)
  if (draftSave) return draftSave
  const sessionId = publishSessionId
  draftSave = (async () => {
    while (Object.keys(draftEdits).length) {
      const changes = { ...draftEdits }
      const patch = { ...changes }
      if (changes.images) patch.images = await Promise.all(changes.images.map(async file => ({ name: file.name, data: await encodeImage(file) })))
      const updated = await draftRequest(sessionId, { input: patch })
      for (const [field, value] of Object.entries(changes)) if (draftEdits[field] === value) delete draftEdits[field]
      applyLinkedDraft(updated)
    }
    draftMessage('')
  })().finally(() => { draftSave = undefined })
  return draftSave
}

function saveDraftEdits() {
  void flushDraftEdits().catch(error => draftMessage(error.message))
}

function updatePublishImages() {
  const input = $('note-images')
  const files = [...input.files]
  const mib = 1024 * 1024
  const invalid = files.length > 18 ? '最多可选择 18 张图片。'
    : files.some(file => !/\.(png|jpe?g)$/i.test(file.name)) ? '请选择 JPG 或 PNG 图片。'
    : files.some(file => file.size > 12 * mib) ? '单张图片最多 12 MiB。'
    : files.reduce((size, file) => size + file.size, 0) > 32 * mib ? '图片总大小最多 32 MiB。' : ''
  input.setCustomValidity(invalid)
  if (invalid) input.setAttribute('aria-invalid', 'true')
  else input.removeAttribute('aria-invalid')
  if (invalid) { input.reportValidity(); return }
  if (!files.length) return
  draftEdits.images = files
  draftMessage('正在同步配图…')
  saveDraftEdits()
}

const draftImageUrl = image => './api/publish/draft/images/' + image.id + '?sessionId=' + publishSessionId

function renderPublishImages(id, images) {
  const gallery = $(id)
  gallery.replaceChildren(...images.map((item, index) => {
    const control = button('', () => openPublishPhoto(images, index), 'publish-thumb')
    control.setAttribute('aria-label', '查看配图 ' + (index + 1) + ' 大图')
    const image = make('img')
    image.src = draftImageUrl(item)
    image.alt = '配图 ' + (index + 1)
    control.append(image)
    return control
  }))
  gallery.hidden = !images.length
}

function drawPublishPhoto() {
  const { images, index } = photoPreview
  const item = images[index]
  const image = $('publish-photo-image')
  image.src = draftImageUrl(item)
  image.alt = item.name
  setText('publish-photo-count', (index + 1) + ' / ' + images.length + ' · ' + item.name)
  $('publish-photo-prev').setAttribute('aria-disabled', String(index === 0))
  $('publish-photo-next').setAttribute('aria-disabled', String(index === images.length - 1))
}

function openPublishPhoto(images, index) {
  photoPreview = { images, index }
  drawPublishPhoto()
  $('publish-photo').showModal()
}

function stepPublishPhoto(offset) {
  if (!photoPreview) return
  const index = photoPreview.index + offset
  if (index < 0 || index >= photoPreview.images.length) return
  photoPreview.index = index
  drawPublishPhoto()
}

function lockPublishFields() {
  for (const id of ['note-title', 'note-body', 'note-images', 'note-visibility', 'publish-preview']) {
    $(id).disabled = publishPending || publishUnconfirmed || publishSwitching
  }
  $('publish-reset').hidden = !publishUnconfirmed
}

async function checkPublishAccount() {
  publishCheck?.abort()
  const controller = new AbortController()
  publishCheck = controller
  publishAccount = undefined
  $('publish-login').hidden = true
  $('publish-recheck').hidden = true
  setText('publish-status', '正在核对创作中心的登录账号…')
  try {
    const result = await api('publish/status', { signal: controller.signal })
    if (controller.signal.aborted) return
    if (result.state === 'ready') {
      publishAccount = result.account
      setText('publish-status', '发布账号 · ' + (result.account.name || '已登录的小红书账号'))
    } else {
      $('publish-login').hidden = false
      $('publish-recheck').hidden = false
      setText('publish-status', result.state === 'different-account'
        ? '创作中心与工作台账号不同，请切换为同一账号，再重新核对。'
        : '请先在创作中心登录，然后重新核对账号。')
    }
  } catch (error) {
    if (controller.signal.aborted) return
    $('publish-recheck').hidden = false
    setText('publish-status', error.message)
  }
}

function encodeImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = () => reject(new Error('有图片无法读取，请重新选择。'))
    reader.readAsDataURL(file)
  })
}

function resetPublishDraft() {
  unconfirmedDrafts.delete(publishSessionId)
  publishUnconfirmed = false
  publishDraftId = undefined
  $('publish-form').reset()
  $('note-title').setCustomValidity('')
  $('note-images').setCustomValidity('')
  Object.assign(draftEdits, { title: '', body: '', visibility: publishVisibility().value, images: [] })
  saveDraftEdits()
  lockPublishFields()
}

async function openPublishPreview(event) {
  event.preventDefault()
  if (publishPending || publishUnconfirmed || publishPreparing || publishSwitching) return
  if (!publishAccount) {
    $('publish-recheck').hidden = false
    $('publish-recheck').focus()
    return
  }
  let shared
  publishPreparing = true
  try {
    await flushDraftEdits()
    shared = await draftRequest(publishSessionId)
    if (Object.keys(draftEdits).length) return
    applyLinkedDraft(shared)
  } catch (error) { draftMessage(error.message); return }
  finally { publishPreparing = false }
  if ($('publish-view').hidden || !publishAccount) return
  if (!shared.title.trim()) { draftMessage('请输入笔记标题。'); $('note-title').focus(); return }
  if (!shared.images.length) { draftMessage('请添加至少一张配图。'); $('note-images').focus(); return }
  const visibility = [...publishVisibility()].find(option => option.value === shared.visibility)
  if (!visibility) { draftMessage('请选择有效的笔记可见范围。'); return }
  const draft = { sessionId: publishSessionId, draftRevision: shared.revision, accountId: publishAccount.id,
    requestId: publishDraftId ??= [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('') }
  setText('publish-target', '发布账号 · ' + (publishAccount.name || '已登录的小红书账号'))
  setText('publish-visibility-preview', '可见范围 · ' + visibility.labels[0].textContent.trim())
  setText('publish-note-preview', shared.title.trim())
  setText('publish-body-preview', shared.body.trim())
  renderPublishImages('publish-images-preview', shared.images)
  const dialog = $('publish-confirm')
  dialog.returnValue = ''
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'publish') void sendPublishDraft(draft)
    dialog.returnValue = ''
  }, { once: true })
  dialog.showModal()
}

async function sendPublishDraft(draft) {
  if (publishPending || publishUnconfirmed || publishSwitching || draft.sessionId !== publishSessionId) return
  publishPending = true
  lockPublishFields()
  setText('publish-status', '正在上传配图并发布笔记…')
  try {
    const result = await api('publish', { input: { ...draft, confirm: true } })
    if (result.state === 'published') {
      void draftRequest(draft.sessionId).then(updated => {
        if (draft.sessionId === publishSessionId) applyLinkedDraft(updated)
      }).catch(() => {})
      setText('publish-status', '笔记已提交到小红书。审核状态可在创作中心查看。')
    } else {
      publishUnconfirmed = true
      unconfirmedDrafts.add(draft.sessionId)
      $('publish-login').hidden = false
      setText('publish-status', '发布结果未确认。请先到创作中心查看，避免重复发布。')
    }
  } catch (error) {
    setText('publish-status', error.message)
  } finally {
    publishPending = false
    lockPublishFields()
  }
}

let loginTimer
let loginRequest = 0
function finishLogin(account) {
  setAccount(account)
  $('login').close()
  void loadLibrary()
}
function displayLoginCode(value = '') {
  const image = $('login-qr')
  const valid = typeof value === 'string' && value.startsWith('data:image/png;base64,')
  image.hidden = !valid
  if (valid && image.getAttribute('src') !== value) image.src = value
  if (!valid) image.removeAttribute('src')
  return valid
}
async function requestLogin(retry, mode = 'inline') {
  const request = ++loginRequest
  clearInterval(loginTimer)
  $('renew').disabled = true
  $('window-login').disabled = true
  displayLoginCode()
  $('login-status').textContent = mode === 'window' ? '正在打开登录窗口…' : '正在获取登录二维码…'
  try {
    const data = await api('login', { input: { retry, mode } })
    if (request !== loginRequest || !$('login').open) return
    if (data.account) return finishLogin(data.account)
    if (displayLoginCode(data.qr)) $('login-status').textContent = '请用小红书 App 扫码，并在手机上确认。'
    else $('login-status').textContent = data.message || '请等待官网返回二维码。'
    if (data.phase === 'browser-failed' || (mode === 'inline' && ['redirected', 'site-error', 'closed'].includes(data.phase))) return
    let pending = false
    let confirmedAt
    loginTimer = setInterval(async () => {
      if (pending) return
      pending = true
      try {
        const status = await api('status', { params: mode === 'inline' ? { qr: '1' } : undefined })
        if (request !== loginRequest || !$('login').open) return
        if (status.account) finishLogin(status.account)
        else if (status.phase === 'browser-ready') {
          void requestLogin(false, mode)
        } else if (['browser-failed', 'expired', 'redirected', 'site-error', 'closed'].includes(status.phase)) {
          if (mode === 'inline' || ['browser-failed', 'closed'].includes(status.phase)) clearInterval(loginTimer)
          displayLoginCode()
          $('login-status').textContent = status.message || {
            redirected: '官网已跳转到 RedNote，请查看登录页面。',
            'site-error': '小红书登录暂时出错，请查看登录页面。',
            expired: mode === 'inline' ? '二维码已失效，请在这里刷新重试。' : '二维码已失效，请在登录窗口刷新二维码。',
            closed: '登录页面已关闭。需要时可重新打开。'
          }[status.phase]
        } else if (status.phase === 'confirmed') {
          confirmedAt ??= Date.now()
          $('login-status').textContent = Date.now() - confirmedAt < 20000
            ? '手机已确认，正在核对网页版登录状态…'
            : '手机已确认，网页版仍未完成登录。请检查手机是否还有验证提示，或刷新后重试。'
        } else if (status.phase === 'scanned') {
          $('login-status').textContent = '已扫码，请在手机上确认登录。'
        } else if (status.qr && displayLoginCode(status.qr)) {
          $('login-status').textContent = '请用小红书 App 扫码，并在手机上确认。'
        }
      } catch {} finally { pending = false }
    }, 1800)
  } catch (error) {
    if (request === loginRequest) $('login-status').textContent = error.message
  } finally {
    if (request === loginRequest) { $('renew').disabled = false; $('window-login').disabled = false }
  }
}

function showLogin() {
  if (state.checkingAccount) return
  if (!$('login').open) $('login').showModal()
  void requestLogin(false)
}

async function sync() {
  if (state.busy) return
  const scope = state.scope
  state.busy = true
  $('sync').disabled = true
  $('sync').textContent = '同步中…'
  setNotice('正在同步小红书笔记…')
  if (state.selected) closeReader()
  try {
    const result = await api('sync', { input: { scope } })
    if (result.account) setAccount(result.account)
    const queued = result.transcriptionQueued ? '后台将检查 ' + result.transcriptionQueued + ' 篇笔记并转译其中的视频。' : ''
    if (state.scope === scope) setNotice([result.warning || ('已同步 ' + result.count + ' 篇笔记。'), queued].filter(Boolean).join(' '))
  } catch (error) {
    if (state.scope === scope) setNotice(error.message, true)
  } finally {
    state.busy = false
    $('sync').disabled = false
    $('sync').textContent = state.scope === 'mine' ? '同步笔记' : '同步收藏'
    void loadLibrary()
  }
}

function renderVideo(note, media, retry) {
  const block = make('div', '', 'note-video-block')
  const message = make('p', '', 'meta')
  message.setAttribute('role', 'status')
  let requestedRefresh = false
  const unavailable = () => {
    if (!requestedRefresh && Date.now() - media.checkedAt > 20 * 60 * 1000) {
      requestedRefresh = true
      retry()
    }
    message.textContent = '视频暂时无法播放，可以在工作台内刷新重试。'
  }
  if (media.sources?.length) {
    const video = make('video', '', 'note-video')
    video.controls = true
    video.playsInline = true
    video.preload = 'metadata'
    video.width = Number.isSafeInteger(media.width) && media.width > 0 ? media.width : 640
    video.height = Number.isSafeInteger(media.height) && media.height > 0 ? media.height : 360
    if (note.cover) video.poster = note.cover
    video.setAttribute('aria-label', '笔记视频')
    video.addEventListener('error', unavailable)
    video.addEventListener('loadedmetadata', () => { message.textContent = '' })
    for (const [index, url] of media.sources.entries()) {
      const source = make('source')
      source.type = 'video/mp4'
      source.src = url
      if (index === media.sources.length - 1) source.addEventListener('error', unavailable)
      video.append(source)
    }
    block.append(video)
  } else {
    unavailable()
  }
  block.append(message)
  return block
}

function renderTranscript(note) {
  const controller = new AbortController()
  const { signal } = controller
  const scope = state.scope
  let timer
  let status = 'idle'
  let revision = 0
  const section = make('div', '', 'video-transcript')
  const message = make('p', '', 'meta')
  message.setAttribute('role', 'status')
  const progress = make('progress')
  progress.setAttribute('aria-label', '视频转译进度')
  progress.hidden = true
  const transcript = make('details')
  transcript.hidden = true
  const heading = make('summary', '视频文字稿')
  const paragraphs = make('div', '', 'transcript-segments')
  transcript.append(heading, paragraphs)
  section.append(message, progress, transcript)

  const control = button('生成文字稿', async () => {
    if (status === 'ready') {
      transcript.open = true
      heading.focus()
      return
    }
    if (status === 'running' || status === 'queued') return
    revision += 1
    update({ status: 'running', stage: 'starting' })
    try { update(await api('transcription', { input: { id: note.id, scope }, signal })) }
    catch (error) { update({ status: 'failed', message: error.message }) }
  })
  function update(result) {
    if (signal.aborted) return
    clearTimeout(timer)
    status = result.status
    const running = status === 'running'
    const waiting = status === 'queued'
    control.setAttribute('aria-disabled', String(running || waiting))
    control.textContent = status === 'ready' ? '查看文字稿' : running ? '转译中…' : waiting ? '等待转译' : '生成文字稿'
    progress.hidden = !running
    if (running && result.total > 0) {
      progress.max = result.total
      progress.value = result.completed
    } else progress.removeAttribute('value')
    const text = waiting ? '已加入后台队列。' : running ? transcriptionStages[result.stage] : status === 'failed' ? result.message
      : status === 'ready' ? '视频文字稿已保存，可用于问答。' : ''
    if (text !== message.textContent) message.textContent = text
    if (status === 'ready') {
      transcript.hidden = false
      const segments = result.transcript.segments
      paragraphs.replaceChildren(...(segments.length ? segments.map(segment => {
        const paragraph = make('div')
        paragraph.append(make('p', segment.start + '–' + segment.end, 'meta'), make('p', segment.text))
        return paragraph
      }) : [make('p', '没有识别到可转写的口播。', 'meta')]))
    }
    if (running || waiting) timer = setTimeout(poll, waiting ? 2500 : 1200)
  }
  async function poll() {
    const started = revision
    try {
      const result = await api('transcription', { params: { id: note.id }, signal })
      if (revision === started) update(result)
    } catch (error) {
      if (revision === started) update({ status: 'failed', message: error.message })
    }
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  void poll()
  return { noteId: note.id, scope, section, control, abort: () => controller.abort() }
}

function confirmDeleteNote(note, title, report, control) {
  if (state.busy || state.selected !== note.id) {
    report.textContent = '正在处理此笔记，请稍后再试。'
    return
  }
  const account = state.account
  if (!account?.id) {
    report.textContent = '请先登录小红书。'
    return
  }
  const dialog = $('delete-confirm')
  $('delete-confirm-note').textContent = '《' + title + '》'
  $('delete-confirm-account').textContent = '删除账号 · ' + (account.name || account.id)
  dialog.returnValue = ''
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'delete') void deleteNote(note.id, account.id, report, control)
  }, { once: true })
  dialog.showModal()
}

async function deleteNote(id, accountId, report, control) {
  if (state.busy || state.selected !== id || state.account?.id !== accountId) {
    report.textContent = '当前笔记或账号状态已变化，请重新确认。'
    return
  }
  state.busy = true
  control.disabled = true
  report.textContent = '正在等待小红书确认删除…'
  try {
    const result = await api('delete-note', { input: { id, accountId, confirm: true } })
    if (result.state !== 'deleted') {
      report.textContent = '删除结果未确认。请先在小红书创作中心核对。'
      return
    }
    if (state.selected === id) closeReader()
    if (result.librarySaved !== false) {
      await loadLibrary()
    }
    setNotice(result.librarySaved === false ? '小红书已删除这篇笔记。请重新同步工作台列表。' : '笔记已从小红书删除。')
    if (!state.selected && !$('browser-view').hidden) $('search').focus({ preventScroll: true })
  } catch (error) { report.textContent = error.message }
  finally { state.busy = false; control.disabled = false }
}

function renderReader(note, detail, status = '') {
  const article = $('reader')
  const tools = make('div', '', 'reader-actions')
  const original = make('a', '打开小红书原文 ↗', 'button')
  original.href = note.url
  original.target = '_blank'
  original.rel = 'noopener noreferrer'
  tools.append(button('← 返回笔记', closeReader))
  if (!detail?.video) tools.append(original)
  const canTranscribe = detail?.video || note.media === 'video'
  if (!canTranscribe || transcriptView?.noteId !== note.id || transcriptView.scope !== state.scope) {
    transcriptView?.abort()
    transcriptView = canTranscribe ? renderTranscript(note) : null
  }
  const transcription = transcriptView
  if (transcription) tools.append(transcription.control)
  const title = detail?.title || note.title
  const ownNote = state.scope === 'mine'
  const deleteStatus = make('p', '', 'meta delete-note-status')
  deleteStatus.setAttribute('role', 'status')
  if (ownNote) {
    const remove = button('删除笔记', () => confirmDeleteNote(note, title, deleteStatus, remove), 'button delete-note')
    tools.append(remove)
  }
  article.querySelector('video')?.pause()
  article.replaceChildren(tools)
  if (ownNote) article.append(deleteStatus)
  article.append(make('h1', title))
  const info = [detail?.author || note.author, publication(detail?.published || note.published)].filter(Boolean).join(' · ')
  if (info) article.append(make('p', info, 'meta'))
  if (transcription) article.append(transcription.section)
  if (detail?.video) {
    article.append(renderVideo(note, detail.video, () => void refreshNote(note, detail)))
  } else if (detail?.images?.length) {
    const gallery = make('div', '', 'note-gallery')
    for (const [index, photo] of detail.images.entries()) {
      const img = make('img', '', 'note-photo')
      img.alt = '笔记配图 ' + (index + 1)
      if (Number.isSafeInteger(photo.width) && photo.width > 0) img.width = photo.width
      if (Number.isSafeInteger(photo.height) && photo.height > 0) img.height = photo.height
      if (index === 0) img.fetchPriority = 'high'
      else img.loading = 'lazy'
      img.referrerPolicy = 'no-referrer'
      img.src = photo.url
      img.addEventListener('error', () => { img.replaceWith(make('p', '配图暂时无法加载。', 'meta')) }, { once: true })
      gallery.append(img)
    }
    article.append(gallery)
  } else {
    const image = cover(note)
    if (image) article.append(image)
  }
  const text = detail?.body || note.body
  if (text) article.append(make('p', text, 'body-copy'))
  const discussion = make('section', '', 'discussion')
  const heading = make('div', '', 'discussion-header')
  const refresh = button(detail ? '刷新原文和评论' : '读取原文和评论', () => void refreshNote(note, detail))
  heading.append(make('h2', '评论'), refresh)
  if (detail?.comments.some(comment => comment.more) || detail?.more) {
    heading.append(button('展开更多评论', () => void refreshNote(note, detail, true)))
  }
  discussion.append(heading)
  const commentStatus = !detail || (detail.commentsAvailable && !detail.comments.length && !detail.commentsCheckedAt)
    ? '尚未核对原文评论。' : detail.commentsAvailable ? (detail.comments.length ? '' : '暂无可见评论。')
      : '页面未返回评论，请打开原文查看。'
  const report = make('p', status || commentStatus, 'meta')
  report.setAttribute('role', 'status')
  discussion.append(report)
  const composer = make('form', '', 'composer')
  const target = make('p', '', 'meta')
  const input = make('textarea')
  input.placeholder = '写一条评论…'
  input.setAttribute('aria-label', '评论内容')
  input.required = true
  input.maxLength = 500
  input.value = state.draft
  input.addEventListener('input', () => { state.draft = input.value })
  const send = make('button', '发送评论', 'button primary')
  send.type = 'submit'
  const clearReply = button('取消回复', () => { updateReply(null); input.focus() }, 'reply')
  function updateReply(comment) {
    state.reply = comment
    target.textContent = comment ? '回复 ' + (comment.author || '这条评论') : ''
    clearReply.hidden = !comment
    send.textContent = comment ? '发送回复' : '发送评论'
  }
  function comments(items) {
    const list = make('ul', '', 'comment-list')
    for (const item of items) {
      const row = make('li')
      row.append(make('strong', item.author || '小红书用户'), make('p', item.text),
        button('回复', () => { updateReply(item); input.focus() }, 'reply'))
      if (item.replies?.length) row.append(comments(item.replies))
      list.append(row)
    }
    return list
  }
  if (detail?.comments?.length) discussion.append(comments(detail.comments))
  composer.append(target, clearReply, input, send)
  composer.addEventListener('submit', event => {
    event.preventDefault()
    const content = state.draft.trim()
    if (!content || state.busy) return
    const reply = state.reply
    $('confirm-target').textContent = reply ? '回复 ' + (reply.author || '这条评论') + ' · ' + (detail?.title || note.title)
      : '评论笔记《' + (detail?.title || note.title) + '》'
    $('confirm-content').textContent = content
    const dialog = $('confirm')
    dialog.returnValue = ''
    dialog.addEventListener('close', () => {
      if (dialog.returnValue === 'send') void submitComment(note, detail, content, reply, report, send)
      dialog.returnValue = ''
    }, { once: true })
    dialog.showModal()
  })
  updateReply(state.reply)
  discussion.append(composer)
  article.append(discussion)
}

async function submitComment(note, detail, content, reply, report, send) {
  state.busy = true
  send.disabled = true
  report.textContent = '正在发送…'
  let submitted = false
  try {
    const result = await api('comment', { input: { id: note.id, content, commentId: reply?.id, confirm: true } })
    if (state.selected !== note.id) return
    if (result.state !== 'sent') {
      report.textContent = '发送结果未确认。请先在小红书原文核对，避免重复发送。'
      return
    }
    submitted = true
    state.draft = ''
    state.reply = null
    renderReader(note, detail, '已发送。')
  } catch (error) { report.textContent = error.message }
  finally { state.busy = false; send.disabled = false }
  if (submitted && state.selected === note.id) void refreshNote(note, detail, false, '已发送。')
}

async function refreshNote(note, detail, expand = false, done = '') {
  if (state.busy || state.selected !== note.id) return
  state.busy = true
  const status = $('reader').querySelector('.discussion [role="status"]')
  if (status) status.textContent = '正在读取原文和评论…'
  try {
    const result = await api('detail', { input: { id: note.id, expand } })
    if (state.selected === note.id) renderReader(result.note, result.detail, done)
    state.libraryDirty = true
  } catch (error) {
    if (state.selected === note.id) renderReader(note, detail, error.message)
  } finally { state.busy = false }
}

async function openNote(id) {
  state.listScroll = document.querySelector('.main').scrollTop
  state.selected = id
  state.draft = ''
  state.reply = null
  try {
    const result = await api('view', { input: { scope: state.scope, noteId: id } })
    if (state.selected !== id) return
    postParent({ type: 'xhs:note', title: result.detail?.title || result.note.title })
    $('browser-view').hidden = true
    $('reader').hidden = false
    const needsRefresh = result.refreshComments || !result.detail || !Object.hasOwn(result.detail, 'video')
    renderReader(result.note, result.detail, needsRefresh ? '正在读取原文和评论…' : '')
    document.querySelector('.main').scrollTop = 0
    $('reader').querySelector('button')?.focus()
    if (needsRefresh) {
      void refreshNote(result.note, result.detail)
    }
  } catch (error) { setNotice(error.message, true) }
}

window.addEventListener('pagehide', () => {
  transcriptView?.abort()
  closeBatch()
  publishCheck?.abort()
  stopDraftView()
  if (state.selected) clearCurrentNote()
})
for (const item of document.querySelectorAll('[data-scope]')) item.addEventListener('click', () => changeScope(item.dataset.scope))
$('batch-nav').addEventListener('click', showBatch)
$('batch-start').addEventListener('click', () => {
  if (batchView && $('batch-start').getAttribute('aria-disabled') !== 'true') void refreshBatch(batchView, true)
})
$('publish-nav').addEventListener('click', showPublish)
$('publish-form').addEventListener('submit', openPublishPreview)
for (const field of ['title', 'body']) {
  const input = $('note-' + field)
  input.addEventListener('input', () => {
    draftEdits[field] = input.value
    clearTimeout(draftTimer)
    draftTimer = setTimeout(saveDraftEdits, 120)
  })
  input.addEventListener('change', saveDraftEdits)
}
$('note-images').addEventListener('change', updatePublishImages)
$('note-visibility').addEventListener('change', () => {
  draftEdits.visibility = publishVisibility().value
  saveDraftEdits()
})
$('publish-photo-prev').addEventListener('click', () => stepPublishPhoto(-1))
$('publish-photo-next').addEventListener('click', () => stepPublishPhoto(1))
$('publish-photo').addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  stepPublishPhoto(event.key === 'ArrowLeft' ? -1 : 1)
})
$('publish-photo').addEventListener('close', () => {
  photoPreview = undefined
  $('publish-photo-image').removeAttribute('src')
})
$('publish-recheck').addEventListener('click', () => void checkPublishAccount())
$('publish-reset').addEventListener('click', () => {
  resetPublishDraft()
  void checkPublishAccount()
})
$('publish-login').addEventListener('click', async () => {
  try {
    await api('publish/login', { input: {} })
    setText('publish-status', '创作中心已打开。完成登录或核对发布结果后，可以回到这里。')
  } catch (error) { setText('publish-status', error.message) }
})
let searchTimer
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadLibrary, 130) })
$('account').addEventListener('click', showLogin)
$('renew').addEventListener('click', () => void requestLogin(true))
$('window-login').addEventListener('click', () => void requestLogin(true, 'window'))
$('login').addEventListener('close', () => {
  clearInterval(loginTimer)
  loginRequest += 1
  displayLoginCode()
})
$('sync').addEventListener('click', sync)
$('export').addEventListener('click', () => {
  const params = { scope: state.scope, folder: state.folder, q: $('search').value }
  const description = state.folder || (state.scope === 'mine' ? '我的笔记' : '全部收藏')
  $('export-scope').textContent = '导出范围：' + description + (params.q.trim() ? ' · 关键词「' + params.q.trim() + '」' : '')
  $('export-status').textContent = ''
  for (const [control, format] of [['export-json', 'json'], ['export-markdown', 'md']]) {
    $(control).href = './api/export?' + new URLSearchParams({ ...params, format })
  }
  $('export-dialog').showModal()
})
$('export-summary').addEventListener('click', async () => {
  const control = $('export-summary')
  const status = $('export-status')
  const params = { scope: state.scope, folder: state.folder, q: $('search').value }
  const startDialog = $('export-dialog')
  const request = new AbortController()
  const cancel = () => request.abort()
  startDialog.addEventListener('close', cancel, { once: true })
  control.disabled = true
  status.textContent = '正在生成综述…'
  try {
    const result = await api('summarize', { input: params, signal: request.signal })
    const url = URL.createObjectURL(new Blob([result.markdown], { type: 'text/markdown; charset=utf-8' }))
    const link = make('a')
    link.href = url
    link.download = 'xhs-' + params.scope + '-summary.md'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    status.textContent = '带综述的 Markdown 已生成。'
  } catch (error) {
    if (!request.signal.aborted) status.textContent = error.message
  } finally {
    control.disabled = false
    startDialog.removeEventListener('close', cancel)
  }
})
$('chat').addEventListener('click', () => postParent({ type: 'xhs:toggle-chat' }))
window.addEventListener('message', event => {
  if (event.origin !== window.location.origin || event.source !== window.parent) return
  if (event.data?.type === 'xhs:select-publish-session') void selectPublishDraft(event.data.id)
  if (event.data?.type === 'xhs:chat-state') {
    $('chat').setAttribute('aria-expanded', String(event.data.open))
    if (event.data.restoreFocus) $('chat').focus()
  }
})
$('import').addEventListener('change', async event => {
  const input = event.currentTarget
  const file = input.files[0]
  input.value = ''
  if (!file) return
  try {
    if (file.size > 4_800_000) throw new Error('请选择小于 4.8 MB 的导出文件。')
    const result = await api('import', { input: { data: JSON.parse(await file.text()) } })
    changeScope(result.scope)
    setNotice('已导入 ' + result.count + ' 篇笔记。')
  } catch (error) { setNotice(error.message, true) }
})
void loadLibrary()
void api('status', { params: { restore: '1' } }).then(result => setAccount(result.account ?? state.account)).catch(error => {
  setAccount(state.account)
  setNotice(error.message, true)
}).finally(() => {
  if (!$('empty').hidden) void loadLibrary()
})
