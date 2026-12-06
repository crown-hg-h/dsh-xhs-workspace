import { clean, ID } from './data.js'

export const creatorPublishUrl = 'https://creator.xiaohongshu.com/publish/publish?source=official&target=image'
const creatorOrigin = new URL(creatorPublishUrl).origin
const publishPath = '/publish/publish'
const noteManagerPath = '/new/note-manager'
const deleteNotePath = '/web_api/sns/capa/postgw/note/delete'
const isEditor = location => location.origin === creatorOrigin && location.pathname === publishPath

export const publishImageLimits = { count: 18, perImage: 12 * 1024 * 1024, total: 32 * 1024 * 1024 }
const { count: imageCount, perImage: imageBytes, total: totalBytes } = publishImageLimits
export const publishInputLimit = Math.ceil(totalBytes / 3) * 4 + 24 * 1024
export const defaultVisibility = 'public'
export const noteVisibilities = Object.freeze({
  public: { label: '公开可见', code: 0 },
  private: { label: '仅自己可见', code: 1 },
  mutuals: { label: '仅互关好友可见', code: 4 }
})

function invalid(message) { return Object.assign(new Error(message), { status: 400 }) }

export function validateVisibility(value) {
  if (typeof value !== 'string' || !Object.hasOwn(noteVisibilities, value)) throw invalid('请选择有效的笔记可见范围。')
  return value
}

export function validatePublish(input) {
  if (input.confirm !== true || typeof input.accountId !== 'string' || !ID.test(input.accountId) ||
      typeof input.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(input.requestId)) {
    throw invalid('请先核对发布账号，再确认发布。')
  }
  return { ...validatePhotoDraft(input), accountId: input.accountId, requestId: input.requestId }
}

export function validatePhotoDraft(input) {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const body = typeof input.body === 'string' ? input.body.trim() : ''
  if (!title || title.length > 20 || body.length > 1000) throw invalid('标题需为 1–20 字，正文最多 1000 字。')
  const visibility = validateVisibility(input.visibility === undefined ? defaultVisibility : input.visibility)
  return { title, body, visibility, images: validatePhotoImages(input.images) }
}

export function validatePhotoImages(images, allowEmpty = false) {
  if (!Array.isArray(images) || (!allowEmpty && !images.length) || images.length > imageCount) {
    throw invalid('请选择 1–18 张 JPG 或 PNG 图片。')
  }
  let total = 0
  return images.map((image, index) => {
    if (typeof image !== 'string' || image.length > Math.ceil(imageBytes / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(image) || image.length % 4 !== 0) {
      throw invalid('单张图片需小于 12 MiB，并且是 JPG 或 PNG 格式。')
    }
    const buffer = Buffer.from(image, 'base64')
    const png = buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    const jpg = buffer.length > 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255
    if (!png && !jpg) throw invalid('发布仅接受 JPG 或 PNG 图片。')
    if (buffer.length > imageBytes) throw invalid('单张图片需小于 12 MiB。')
    total += buffer.length
    if (total > totalBytes) throw invalid('图片总大小需小于 32 MiB。')
    return { name: 'photo-' + (index + 1) + (png ? '.png' : '.jpg'), mimeType: png ? 'image/png' : 'image/jpeg', buffer }
  })
}

function readCreatorId(origin) {
  if (location.origin !== origin) return ''
  try { return JSON.parse(localStorage.getItem('USER_INFO'))?.user?.value?.userId || '' }
  catch { return '' }
}

export async function checkCreator(page, account) {
  await page.goto(creatorPublishUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 })
  const handle = await page.waitForFunction(readCreatorId, creatorOrigin, { timeout: 9_000 }).catch(() => null)
  const creatorId = await handle?.jsonValue()
  if (!creatorId || !isEditor(new URL(page.url()))) return { state: 'creator-login', account }
  if (creatorId !== account.id) return { state: 'different-account', account }
  return { state: 'ready', account }
}

const isNoteManager = url => url.origin === creatorOrigin && url.pathname === noteManagerPath
const isDeleteRequest = url => url.protocol === 'https:' &&
  ['edith.xiaohongshu.com', 'creator.xiaohongshu.com'].includes(url.hostname) && url.pathname === deleteNotePath

async function findManagedNote(page, note) {
  const cards = page.locator('.note-card[data-impression]')
  // The creator card includes the note ID in its impression data.
  const target = page.locator('.note-card[data-impression*="' + note.id + '"]').filter({ visible: true })
  await page.locator('.notes-container').waitFor({ timeout: 10_000 })
  if (!await target.count() && note.title && note.title !== '未命名笔记') {
    const search = page.getByPlaceholder('搜索已发布的笔记', { exact: true })
    if (await search.isVisible()) {
      await search.fill(note.title, { timeout: 2500 })
      await target.waitFor({ timeout: 2500 }).catch(() => {})
    }
  }
  for (let step = 0; step < 10 && !await target.count(); step += 1) {
    const next = page.locator('#notes-request').filter({ visible: true })
    if (await next.count() !== 1) break
    const count = await cards.count()
    await next.scrollIntoViewIfNeeded({ timeout: 2500 }).catch(() => {})
    await page.waitForFunction(previous => document.querySelectorAll('.note-card').length > previous,
      count, { timeout: 2500 }).catch(() => {})
    if (await cards.count() <= count) break
  }
  if (await target.count() !== 1) throw new Error('创作中心未能定位这篇笔记。请先在创作中心核对笔记和账号。')
  return target
}

export async function deletePhotoOrVideoNote(page, account, note) {
  const url = creatorOrigin + noteManagerPath
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 })
  const identity = await page.waitForFunction(readCreatorId, creatorOrigin, { timeout: 9000 }).catch(() => null)
  const creatorId = await identity?.jsonValue()
  if (!creatorId || !isNoteManager(new URL(page.url()))) throw new Error('请先在创作中心登录与工作台相同的小红书账号。')
  if (creatorId !== account.id) throw new Error('创作中心与工作台登录的是不同账号，请切换为同一账号。')
  if (!ID.test(note.id)) throw new Error('笔记标识无效。')

  const target = await findManagedNote(page, note)
  let armed = false
  let submitted
  let block
  const blocked = new Promise(resolve => { block = resolve })
  await page.route(isDeleteRequest, async route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fallback()
    let targetId
    try { targetId = request.postDataJSON()?.note_id } catch {}
    if (armed && !submitted && request.method() === 'POST' && targetId === note.id) {
      submitted = request
      return route.fallback()
    }
    block()
    await route.abort().catch(() => {})
  })

  await target.hover({ timeout: 5000 })
  const remove = target.locator('.note-card__action-btn--del:not(.note-card__action-btn--disabled)')
  await remove.click({ timeout: 5000 }).catch(cause => {
    throw new Error('创作中心当前未提供这篇笔记的删除操作。', { cause })
  })
  const confirmation = page.locator('.modal-container').filter({
    visible: true,
    has: page.locator('.modal-title').filter({ hasText: /^\s*删除笔记\s*$/ })
  })
  const confirm = confirmation.locator('.confirm-button').filter({ hasText: /^\s*(确定|确认删除|删除)\s*$/ })
  try {
    await confirm.click({ trial: true, timeout: 7000 })
    await confirmation.locator('.cancel-button').waitFor({ state: 'visible', timeout: 1500 })
  } catch (cause) {
    throw new Error('创作中心未显示可确认的删除窗口，请在创作中心查看该笔记。', { cause })
  }
  if (!isNoteManager(new URL(page.url())) || (await page.evaluate(readCreatorId, creatorOrigin)) !== account.id) {
    throw new Error('创作中心账号或页面发生变化，请重新核对。')
  }
  const confirmationResponse = page.waitForResponse(response => response.request() === submitted,
    { timeout: 20_000 }).catch(() => null)
  armed = true
  await confirm.click({ timeout: 5000 }).catch(() => {})
  const response = await Promise.race([confirmationResponse, blocked])
  const body = await response?.json().catch(() => null)
  if (response?.ok() && body?.success !== false && (body?.success === true || body?.code === 0)) {
    return { state: 'deleted' }
  }
  if (!submitted) throw new Error('创作中心未提交删除请求，请核对笔记后重试。')
  if (body?.success === false || (Number.isInteger(body?.code) && body.code !== 0)) {
    throw new Error(clean(body.msg || body.message, 150) || '小红书拒绝了本次删除。')
  }
  return { state: 'unknown' }
}

function confirmVisibility(page, label) {
  return page.waitForFunction(value => {
    const settings = [...document.querySelectorAll('.permission-card-select')].filter(element => element.getClientRects().length)
    if (settings.length !== 1) return false
    const [setting] = settings
    return setting.innerText.replace(/\s+/g, '').trim() === value ||
      [...setting.querySelectorAll('input')].some(input => input.getClientRects().length && input.value.trim() === value)
  }, label, { timeout: 4000 }).then(async handle => {
    await handle.dispose().catch(() => {})
    return true
  }, () => false)
}

async function chooseVisibility(page, { label }) {
  const select = page.locator('.permission-card-select').filter({ visible: true })
  try {
    await select.click({ timeout: 6500 })
    const option = page.locator('.custom-option .name').filter({ hasText: new RegExp('^\\s*' + label + '\\s*$'), visible: true })
    await option.click({ timeout: 6500 })
    if (!await confirmVisibility(page, label)) throw new Error('创作中心未显示所选范围。')
  } catch (cause) {
    throw new Error('创作中心无法核对可见范围「' + label + '」。笔记未提交。', { cause })
  }
}

function isPublishRequest(location) {
  return location.protocol === 'https:' && location.hostname.endsWith('.xiaohongshu.com') &&
    location.pathname === '/web_api/sns/v2/note'
}

export async function publishPhotoNote(page, account, draft, signal) {
  signal?.throwIfAborted()
  if (draft.accountId !== account.id) throw new Error('小红书账号已切换，请重新核对发布账号。')
  const visibility = noteVisibilities[validateVisibility(draft.visibility === undefined ? defaultVisibility : draft.visibility)]
  await page.addInitScript(({ origin, path }) => {
    if (window !== window.top || location.origin !== origin || location.pathname !== path) return
    const attachShadow = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (options) {
      // Expose only the creator footer to Playwright so it can use the actual button.
      return attachShadow.call(this, this.localName === 'xhs-publish-btn' && options?.mode === 'closed'
        ? { ...options, mode: 'open' } : options)
    }
  }, { origin: creatorOrigin, path: publishPath })
  const result = await checkCreator(page, account)
  if (result.state === 'different-account') throw new Error('创作中心与工作台登录的是不同账号，请切换为同一账号。')
  if (result.state !== 'ready') throw new Error('创作中心需要登录，请完成验证后再发布。')

  const title = page.getByPlaceholder('填写标题会有更多赞哦', { exact: true })
  const existingDraft = page.getByText('继续编辑', { exact: true }).filter({ visible: true })
  if (await existingDraft.count() || await page.locator('.img-container').count() ||
      (await title.count() && await title.inputValue())) {
    throw new Error('创作中心有未处理的草稿。请先在网页内处理该草稿，再从红薯笔记发笔记。')
  }
  const tab = page.getByText('上传图文', { exact: true }).filter({ visible: true }).first()
  const upload = page.locator('input.upload-input[type="file"][multiple], input[type="file"][multiple][accept*="image"]').first()
  if (!await upload.count()) await tab.click({ timeout: 7000 }).catch(() => {})
  await upload.setInputFiles(draft.images, { timeout: 10_000 }).catch(() => {
    throw new Error('创作中心未打开图文上传区，请打开网页检查。')
  })
  const thumbnails = await page.waitForFunction(expected => {
    const tiles = [...document.querySelectorAll('.img-container')].filter(tile => tile.getClientRects().length)
    if (tiles.some(tile => tile.querySelector('.mask.failed'))) return 'failed'
    if (tiles.length !== expected || tiles.some(tile => tile.querySelector('.mask.uploading, .processing-container'))) return false
    return 'ready'
  }, draft.images.length, { timeout: 85_000 }).then(handle => handle.jsonValue()).catch(() => 'failed')
  if (thumbnails !== 'ready') throw new Error('创作中心未确认所有配图已上传，请检查图片后重试。')

  const editor = page.locator('.ProseMirror[contenteditable="true"]').filter({ visible: true }).first()
  const normalizeText = text => text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim()
  const editorBody = normalizeText(draft.body)
  try {
    await title.fill(draft.title, { timeout: 8000 })
    await editor.fill('', { timeout: 8000 })
    for (const [index, line] of editorBody.split('\n').entries()) {
      if (index) await editor.press('Enter')
      if (line) await page.keyboard.insertText(line)
    }
    const written = await editor.evaluate(element => {
      // Rendered innerText adds spacing around paragraphs. The publisher serializes each paragraph as a line.
      const paragraphs = [...element.children]
      if (paragraphs.length && paragraphs.every(node => node.tagName === 'P') &&
          ![...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())) {
        return paragraphs.map(node => node.textContent).join('\n')
      }
      return element.innerText
    })
    if (await title.inputValue() !== draft.title || normalizeText(written) !== editorBody) {
      throw new Error('核对编辑器内容失败。')
    }
  } catch (cause) {
    throw new Error('创作中心未完整填入标题或正文，请在网页检查后重试。', { cause })
  }
  await chooseVisibility(page, visibility)
  const footer = page.locator('xhs-publish-btn').filter({ visible: true })
  const button = { name: '发布', exact: true }
  const area = await footer.count() ? footer : page
  const publish = area.getByRole('button', button).filter({ visible: true })
  try {
    await publish.click({ trial: true, timeout: 12_000 })
  } catch (cause) {
    const count = await publish.count()
    const message = count === 0 ? '创作中心图文编辑器里未找到「发布」按钮。'
      : count > 1 ? '创作中心出现多个「发布」按钮，无法确认提交位置。'
      : !await publish.isEnabled({ timeout: 1200 }).catch(() => false) ? '创作中心的「发布」按钮暂不可用，请检查图片和发布设置。'
      : '创作中心的「发布」按钮当前无法点击，请检查网页是否有提示或弹窗。'
    throw new Error(message, { cause })
  }
  if (!isEditor(new URL(page.url())) || (await page.evaluate(readCreatorId, creatorOrigin)) !== account.id) {
    throw new Error('创作中心账号或页面发生变化，请重新核对。')
  }
  const blocked = Symbol('visibility-mismatch')
  let rejectVisibility
  const rejected = new Promise(resolve => { rejectVisibility = () => resolve(blocked) })
  await page.route(isPublishRequest, async route => {
    const request = route.request()
    if (request.method() !== 'POST') return route.fallback()
    let privacy
    try { privacy = request.postDataJSON()?.common?.privacy_info } catch {}
    if (privacy?.type === visibility.code && privacy?.op_type === 1 && !privacy.user_ids?.length) return route.fallback()
    // A mismatched request must never leave the plugin, especially for a private note.
    await route.abort().catch(() => {})
    rejectVisibility()
  })
  signal?.throwIfAborted()
  const confirmation = page.waitForResponse(response => isPublishRequest(new URL(response.url())) &&
    response.request().method() === 'POST', { timeout: 25_000 }).catch(() => null)
  // Once the click starts, an interrupted response must never cause an automatic second post.
  await publish.click({ timeout: 6000 }).catch(() => {})
  const response = await Promise.race([confirmation, rejected])
  if (response === blocked) throw new Error('创作中心提交的可见范围与确认不一致。笔记未提交。')
  const body = await response?.json().catch(() => null)
  const noteId = body?.data?.id ?? body?.data?.noteId ?? body?.data?.note_id
  if (response?.ok() && (body?.success === true || body?.code === 0) && typeof noteId === 'string' && ID.test(noteId)) {
    return { state: 'published', noteId }
  }
  if (body?.success === false || (Number.isInteger(body?.code) && body.code !== 0)) {
    throw new Error(clean(body.msg || body.message, 150) || '小红书拒绝了本次发布，请在创作中心查看。')
  }
  return { state: 'unknown' }
}
