import { constants } from 'node:fs'
import { access, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'
import { clean, COMMENT_ID, HOME, imageUrl, isNoteSite, normalizeNote, notePageUrl, REDNOTE } from './data.js'
import { installFirefox } from './browser-runtime.js'
import { linuxLibraryEnvironment, prepareLinuxLibraries } from './linux-browser-libraries.js'
import { checkCreator, creatorPublishUrl, deletePhotoOrVideoNote, publishPhotoNote } from './creator.js'

const explore = HOME + '/explore'
const pageOptions = { waitUntil: 'domcontentloaded', timeout: 25_000 }
const firstResponse = { ...pageOptions, waitUntil: 'commit' }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const authSelector = '.main-container .user .link-wrapper .channel'
const qrSelector = '.login-container .qrcode-img, .login-container canvas[class*="qr"], .login-container img[class*="qr"], .qrcode.force-light img.qrcode-img'
const scanPhases = ['waiting', 'scanned', 'confirmed', 'expired']
const redirectedMessage = '小红书大陆站将当前连接跳转到了 RedNote。请切换到能正常打开大陆官网的网络后刷新。'
const siteErrorMessage = '小红书登录暂时出错，请稍后重试。'
const setupMessage = '首次使用，正在下载工作台浏览器。下载完成后会自动继续登录。'
const setupErrorMessage = '工作台浏览器下载失败。请检查网络后重试。'
const browserMissing = 'XHS_BROWSER_MISSING'
const librariesMissing = 'XHS_BROWSER_LIBRARIES_MISSING'
const librarySetupMessage = '正在为工作台准备 Linux 浏览器运行库。完成后会自动继续登录。'
const librarySetupError = '工作台浏览器运行库准备失败。请检查当前 Linux 软件源是否可用，再刷新重试。'
const profileErrorMessage = '工作台浏览器无法读取自己的配置目录。请检查红薯笔记数据目录的访问权限后重试。'

function loginBlock(page) {
  if (!page || page.isClosed()) return null
  const { origin, pathname, searchParams } = new URL(page.url())
  if (origin === REDNOTE) return { phase: 'redirected', message: redirectedMessage }
  if (origin === HOME && pathname === '/website-login/error') return {
    phase: 'site-error', message: searchParams.get('error_code') === '300012'
      ? '小红书官网提示当前网络存在风险（300012）。请稍后重试。' : siteErrorMessage
  }
  return null
}

export function verifiedLoginQr(bytes) {
  try {
    if (bytes.length < 24 || bytes.length > 1_000_000) return null
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width < 64 || height < 64 || width > 1024 || height > 1024) return null
    const png = PNG.sync.read(bytes)
    const pixels = new Uint8ClampedArray(png.data)
    const code = jsQR(pixels, png.width, png.height, { inversionAttempts: 'attemptBoth' })
    return code?.data ? 'data:image/png;base64,' + bytes.toString('base64') : null
  } catch { return null }
}

async function account(page) {
  const origin = new URL(page.url()).origin
  if (origin !== HOME) return null
  return page.evaluate(selector => {
    const state = window.__INITIAL_STATE__?.user?.userInfo
    const info = state?.value ?? state
    const id = info?.userId ?? info?.user_id
    if (typeof id === 'string' && !info.guest && /^[a-f0-9]{24}$/i.test(id)) {
      return { id, name: typeof info.nickname === 'string' ? info.nickname.slice(0, 100) : '' }
    }
    const channel = document.querySelector(selector)
    const link = channel?.closest('a') ?? channel?.querySelector('a') ?? document.querySelector('.main-container .user a[href*="/user/profile/"]')
    const match = link?.getAttribute('href')?.match(/\/user\/profile\/([a-f0-9]{24})/i)
    return match ? { id: match[1], name: '' } : null
  }, authSelector).then(user => user && { ...user, origin })
}

async function captureCards(page, { tab, boardId, noteId }) {
  const items = new Map()
  let stable = 0
  while (stable < 3) {
    const { cards, exhausted } = await page.evaluate(({ tabQuery, boardId }) => {
      const state = window.__INITIAL_STATE__
      const user = window.__INITIAL_STATE__?.user
      const value = source => source?.value ?? source
      const tabs = value(user?.notes)
      const active = value(user?.activeTab)
      const board = boardId ? value(state?.board?.boardFeedsMap)?.[boardId] : undefined
      const rows = boardId ? board?.notes : active?.query === tabQuery && tabQuery
        ? tabs?.[tabQuery === 'fav' ? 1 : 0] : null
      const output = (Array.isArray(rows) ? rows : []).map(row => {
        const card = row.noteCard ?? row.note_card ?? row
        const id = row.id ?? row.noteId ?? row.note_id ?? card.noteId ?? card.note_id ?? card.id
        const fromProfile = !boardId && /^\/user\/profile\/[a-f0-9]{24}$/i.test(location.pathname)
        const url = new URL((fromProfile ? location.pathname + '/' : '/explore/') + id, location.origin)
        const token = row.xsecToken ?? row.xsec_token ?? card.xsecToken ?? card.xsec_token
        if (token) { url.searchParams.set('xsec_token', token); url.searchParams.set('xsec_source', 'pc_user') }
        const type = card.type ?? card.noteType ?? card.note_type
        return { id, url: url.href, title: card.displayTitle ?? card.display_title ?? card.title,
          author: card.user?.nickname ?? card.user?.nick_name, body: card.desc,
          media: type === 'video' ? 'video' : ['normal', 'image'].includes(type) ? 'other' : undefined,
          cover: [card.cover?.urlDefault, card.cover?.url_default, card.cover?.urlPre, card.cover?.url,
            ...(Array.isArray(card.cover?.infoList) ? card.cover.infoList.map(image => image.url) : [])],
          published: card.time }
      })
      if (boardId) return { cards: output, exhausted: board?.hasMore === false }
      const panels = [...document.querySelectorAll('.tab-content-item')].filter(panel =>
        panel.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        Number(panel.dataset.index ?? (panel.parentElement ? [...panel.parentElement.children].indexOf(panel) : -1)) === (tabQuery === 'fav' ? 1 : 0))
      const root = tabQuery && panels.length === 1 ? panels[0] : document
      for (const link of root.querySelectorAll('section.note-item a[href], .note-item a[href], [class*="note-card"] a[href]')) {
        if (!link.getClientRects().length) continue
        const path = new URL(link.href).pathname
        if (!/^\/(?:explore|discovery\/item|search_result)\/[^/]+$|^\/user\/profile\/[^/]+\/[^/]+$/.test(path)) continue
        const id = path.split('/').at(-1)
        if (!/^[a-f0-9]{24}$/i.test(id)) continue
        const card = link.closest('section.note-item, .note-item, [class*="note-card"]') ?? link.parentElement
        const title = card?.querySelector('.title, [class*="note-title"]')?.textContent || link.title || link.textContent
        const author = card?.querySelector('.author .name, .author-wrapper .name, .author')?.textContent
        const cover = card?.querySelector('a.cover img') ?? card?.querySelector('img[src*="webpic"]')
        const media = card?.querySelector('.play-icon, a.cover svg use[href*="play"]') ? 'video' : undefined
        output.push({ id, title, author, url: link.href, cover: cover?.currentSrc || cover?.src, media })
      }
      return { cards: output }
    }, { tabQuery: tab, boardId })
    const before = items.size
    for (const raw of cards) {
      const note = normalizeNote(raw)
      if (!note) continue
      const old = items.get(note.id)
      if (!old) items.set(note.id, note)
      else {
        if (!old.cover && note.cover) old.cover = note.cover
        if (!old.url.includes('xsec_token') && note.url.includes('xsec_token')) old.url = note.url
        if (!old.media || note.media === 'video') old.media = note.media
      }
    }
    stable = before === items.size ? stable + 1 : 0
    if (items.has(noteId) || exhausted || stable >= 3) break
    await page.evaluate(() => {
      const card = [...document.querySelectorAll('section.note-item, .note-item')].filter(el => el.getClientRects().length).at(-1)
      if (card) card.scrollIntoView({ block: 'end' })
      else window.scrollTo(0, document.documentElement.scrollHeight)
      window.scrollBy(0, 800)
    })
    await wait(680)
  }
  return [...items.values()]
}

const readComments = rows => (Array.isArray(rows) ? rows : []).slice(0, 100).flatMap(row => {
  const id = clean(row?.id ?? row?.commentId, 100)
  const text = clean(row?.content ?? row?.text, 3000)
  if (!id || !text) return []
  return [{
    id, text, author: clean(row.userInfo?.nickname ?? row.user_info?.nickname ?? row.author, 120),
    replies: readComments((row.subComments ?? row.sub_comments)?.map(reply => ({
      id: reply.id, content: reply.content ?? reply.text, author: reply.author,
      userInfo: reply.userInfo, user_info: reply.user_info
    }))),
    more: Boolean(row.subCommentHasMore ?? row.sub_comment_has_more)
  }]
})

export function createBrowser(root) {
  let context
  let opening
  let closing = false
  let loginPage
  let who = null
  let restoring
  let attempt
  let setup
  let setupKind
  let setupFailure

  function beginSetup(kind = setupKind, executable) {
    const libraries = kind === librariesMissing
    const message = libraries ? librarySetupMessage : setupMessage
    if (setup !== 'browser-setup') {
      setup = 'browser-setup'
      setupKind = kind
      const prepare = libraries ? () => prepareLinuxLibraries(resolve(root), executable) : installFirefox
      void Promise.resolve().then(prepare).then(
        () => { setup = 'browser-ready' },
        error => {
          setupFailure = libraries && ['XHS_LINUX_UNSUPPORTED', 'XHS_LINUX_LINKS', 'XHS_LINUX_DOWNLOAD_TIMEOUT'].includes(error.code) ? error.message
            : libraries ? librarySetupError : setupErrorMessage
          setup = 'browser-failed'
        }
      )
    }
    return { phase: 'browser-setup', message }
  }

  function observeLogin(page) {
    page.on('response', async response => {
      const current = attempt
      if (!current || page !== loginPage) return
      const url = new URL(response.url())
      if (!/(^|\.)xiaohongshu\.com$/.test(url.hostname)) return
      if (!['/api/sns/web/v1/login/qrcode/create', '/api/sns/web/v1/login/qrcode/status', '/api/qrcode/userinfo'].includes(url.pathname)) return
      const body = await response.json().catch(() => null)
      if (attempt !== current || !body?.success) return
      if (url.pathname.endsWith('/create')) {
        const id = body.data?.qr_id ?? body.data?.qrId
        if (typeof id === 'string' || typeof id === 'number') {
          current.id = String(id)
          current.phase = 'waiting'
        }
        return
      }
      let id = url.searchParams.get('qrId') ?? url.searchParams.get('qr_id')
      try {
        if (response.request().method() === 'POST') {
          const input = response.request().postDataJSON()
          id = input?.qrId ?? input?.qr_id
        }
      }
      catch { return }
      if (!current.id || String(id) !== current.id) return
      const phase = scanPhases[body.data?.codeStatus ?? body.data?.code_status]
      if (phase && current.phase !== 'confirmed') current.phase = phase
    })
  }
  async function readQr(page) {
    if (new URL(page.url()).origin !== HOME) return null
    const candidates = page.locator(qrSelector).filter({ visible: true })
    for (const qr of (await candidates.all()).slice(0, 5)) {
      const image = await qr.evaluate(el => {
        const source = el instanceof HTMLImageElement ? [el.naturalWidth, el.naturalHeight]
          : el instanceof HTMLCanvasElement ? [el.width, el.height] : null
        if (!source || source.some(size => size < 64 || size > 1024)) return null
        const [width, height] = source
        if (el instanceof HTMLImageElement && /^data:image\/png;base64,/.test(el.currentSrc)) return el.currentSrc
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, width, height)
        ctx.drawImage(el, 0, 0)
        return canvas.toDataURL('image/png')
      }, undefined, { timeout: 1200 }).catch(() => null)
      if (image) {
        const verified = verifiedLoginQr(Buffer.from(image.split(',')[1], 'base64'))
        if (verified) return verified
      }
    }
    return null
  }
  let visible = false
  async function openBrowser(show) {
    if (context) await context.close()
    const { firefox } = await import('playwright')
    const profile = resolve(root)
    // Firefox resolves its application data separately from Playwright's explicit profile.
    const appData = join(dirname(profile), 'firefox-app-data')
    const localData = join(appData, 'local')
    try {
      await mkdir(profile, { recursive: true, mode: 0o700 })
      await mkdir(localData, { recursive: true, mode: 0o700 })
      for (const directory of [profile, appData, localData]) {
        await access(directory, constants.R_OK | constants.W_OK | constants.X_OK)
      }
    } catch (cause) {
      throw new Error(profileErrorMessage, { cause })
    }
    const env = { ...process.env, MOZ_APP_DATA: appData, MOZ_LOCAL_APP_DATA: localData }
    const withLibraries = process.platform === 'linux' && await linuxLibraryEnvironment(profile, env)
    const executable = firefox.executablePath()
    try {
      context = await firefox.launchPersistentContext(profile, {
        env: withLibraries || env,
        ...(withLibraries && { executablePath: executable }),
        headless: !show, locale: 'zh-CN', viewport: { width: 1280, height: 900 },
        timeout: 20_000
      })
    } catch (error) {
      if (/Singleton|profile.*in use/i.test(error.message)) throw new Error('工作台的浏览器配置正在使用中。请关闭另一处工作台后重试。')
      if (/Executable doesn.t exist at|browser executable does not exist/i.test(error.message)) {
        throw Object.assign(new Error('请先在工作台完成扫码登录。'), { code: browserMissing })
      }
      if (process.platform === 'linux' && !withLibraries && /missing dependencies|missing libraries|error while loading shared libraries/i.test(error.message)) {
        throw Object.assign(new Error(librarySetupMessage, { cause: error }), { code: librariesMissing, executable })
      }
      if (/profile missing|could not find profile folder|profile cannot be loaded/i.test(error.message)) {
        throw new Error(profileErrorMessage, { cause: error })
      }
      throw new Error('无法启动工作台浏览器，请重开 DSH 后重试。', { cause: error })
    }
    setup = undefined
    visible = show
    const opened = context
    context.on('close', () => {
      if (context !== opened) return
      context = loginPage = null
      who = null
      if (attempt) attempt.phase = 'closed'
    })
    context.setDefaultTimeout(6000)
    return context
  }

  async function browser(show = false) {
    while (opening) await opening
    if (closing) throw new Error('红薯笔记浏览器正在关闭。')
    if (context && (!show || visible)) return context
    opening = openBrowser(show)
    try { return await opening }
    finally { opening = undefined }
  }

  function restoreAccount() {
    restoring ??= (async () => {
      const saved = await access(join(root, 'cookies.sqlite')).then(() => true, () => false)
      if (!saved || setup || (loginPage && !loginPage.isClosed())) return who
      let ctx
      let page
      try {
        ctx = await browser()
        page = await ctx.newPage()
        await page.goto(explore, { ...firstResponse, timeout: 12_000 }).catch(cause => {
          throw new Error('暂时无法连接小红书检查登录状态，请稍后重试。', { cause })
        })
        const user = await verifyAccount(page)
        if (user && context === ctx) who = user
        return who
      } catch (error) {
        if (error.code === browserMissing || error.code === librariesMissing || (ctx && context !== ctx)) return who
        throw error
      } finally { await page?.close().catch(() => {}) }
    })().finally(() => { restoring = undefined })
    return restoring
  }

  async function startLogin(retry = false, mode = 'inline') {
    if (!retry && mode === 'inline' && restoring) {
      const restored = await restoring.catch(() => null)
      if (restored) return { account: restored }
    }
    if (setup === 'browser-setup') return beginSetup()
    if (mode === 'inline' && context && visible && (!loginPage || loginPage.isClosed())) {
      const current = await status()
      return current ? { account: current } : { phase: 'closed', message: '请先关闭工作台浏览器窗口，再刷新二维码。' }
    }
    let ctx
    try {
      ctx = await browser(mode === 'window')
    } catch (error) {
      if (error.code === browserMissing || error.code === librariesMissing) {
        if (setup === 'browser-ready' && setupKind === error.code) {
          setupFailure = setupKind === librariesMissing ? librarySetupError : setupErrorMessage
          setup = 'browser-failed'
          return { phase: setup, message: setupFailure }
        }
        return beginSetup(error.code, error.executable)
      }
      if (setup === 'browser-ready') setup = undefined
      throw error
    }
    const needsPage = !loginPage || loginPage.isClosed()
    if (needsPage) {
      loginPage = ctx.pages().find(page => page.url() === 'about:blank') ?? await ctx.newPage()
      observeLogin(loginPage)
    }
    const page = loginPage
    if (mode === 'window') await page.bringToFront()
    if (needsPage || retry) {
      attempt = { phase: 'waiting' }
      await page.goto(explore, mode === 'inline' ? firstResponse : pageOptions)
    }
    who = await account(page).catch(() => null)
    if (who) return { account: who }
    const blocked = loginBlock(page)
    if (blocked) return blocked
    if (mode === 'window') return { phase: 'waiting', message: '请在打开的浏览器窗口点击登录，用小红书 App 扫码并确认。' }
    let opened = false
    let selected = false
    const deadline = Date.now() + 9000
    while (Date.now() < deadline) {
      const blocked = loginBlock(page)
      if (blocked) return blocked
      const current = await account(page).catch(() => null)
      if (current) { who = current; return { account: who } }
      if (!selected) {
        const tab = page.getByRole('button', { name: /^(二维码|QR code)$/i }).filter({ visible: true }).first()
        if (await tab.isVisible()) selected = await tab.click({ timeout: 1200 }).then(() => true, () => false)
      }
      const qr = await readQr(page).catch(() => null)
      if (qr) return { qr, phase: 'waiting' }
      if (!opened) {
        const login = page.locator('#login-btn').or(page.getByText(/^(登录|立即登录)$/)).filter({ visible: true }).first()
        if (await login.isVisible()) opened = await login.click({ timeout: 1800 }).then(() => true, () => false)
      }
      await wait(200)
    }
    return { phase: 'waiting', message: '小红书官网暂未提供二维码，可以稍后刷新重试。' }
  }

  async function status({ restore = false } = {}) {
    if (loginPage && !loginPage.isClosed()) {
      who = await account(loginPage).catch(() => null) || who
      const current = attempt
      if (!who && context) {
        for (const page of context.pages()) {
          if (page === loginPage) continue
          who = await account(page).catch(() => null)
          if (who) break
        }
      }
      if (!who && current?.phase === 'confirmed' && !current.checking && Date.now() - (current.checkedAt ?? 0) > 5500) {
        current.checkedAt = Date.now()
        const origin = new URL(loginPage.url()).origin
        if (origin === HOME) {
          const browserContext = context
          current.checking = true
          void (async () => {
            let probe
            try {
              probe = await browserContext.newPage()
              await probe.goto(origin + '/explore', { ...pageOptions, timeout: 7500 })
              for (let step = 0; step < 5 && !who && attempt === current; step += 1) {
                const user = await account(probe)
                if (user && attempt === current) who = user
                if (!who) await wait(300)
              }
            } catch {} finally {
              await probe?.close().catch(() => {})
              current.checking = false
            }
          })()
        }
      }
    } else if (restore && !who) return restoreAccount()
    return who
  }
  async function loginCode() {
    return loginPage && !loginPage.isClosed() ? readQr(loginPage).catch(() => null) : null
  }
  function loginIssue() {
    if (setup === 'browser-failed') return setupFailure
    if (setup === 'browser-setup') return setupKind === librariesMissing ? librarySetupMessage : setupMessage
    return loginBlock(loginPage)?.message
  }
  function loginPhase() {
    if (setup) return setup
    if (loginPage?.isClosed()) return 'closed'
    return loginBlock(loginPage)?.phase ?? attempt?.phase ?? 'waiting'
  }

  async function verifyAccount(page) {
    for (let step = 0; step < 12; step += 1) {
      const blocked = loginBlock(page)
      if (blocked) throw new Error(blocked.message)
      const user = await account(page).catch(() => null)
      if (user) return user
      await wait(350)
    }
    return null
  }

  async function withAccount(operation, note, expectedAccount) {
    const previousOrigin = who?.origin
    const ctx = await browser()
    const page = await ctx.newPage()
    try {
      const home = (previousOrigin || HOME) + '/explore'
      let user = null
      if (note) {
        await openNote(page, note, expectedAccount ?? who?.id)
        user = await account(page).catch(() => null)
        if (!user) {
          const identity = await ctx.newPage()
          try {
            await identity.goto(home, firstResponse)
            user = await verifyAccount(identity)
          } finally { await identity.close().catch(() => {}) }
        }
      } else {
        await page.goto(home, pageOptions)
        user = await verifyAccount(page)
      }
      who = user
      if (!user) throw new Error('需要先扫码登录小红书。')
      return await operation(page, user)
    } finally { await page.close().catch(() => {}) }
  }

  async function withMediaPage(operation, signal) {
    const ctx = await browser()
    signal.throwIfAborted()
    const page = await ctx.newPage()
    const close = () => page.close().catch(() => {})
    signal.addEventListener('abort', close, { once: true })
    try {
      signal.throwIfAborted()
      return await operation(page)
    } finally {
      signal.removeEventListener('abort', close)
      await close()
    }
  }

  async function openProfile(page, user, scope) {
    const profilePath = '/user/profile/' + user.id
    const profile = page.locator('a[href*="' + profilePath + '"]').filter({ visible: true }).first()
    const profileUrl = await profile.getAttribute('href', { timeout: 3000 }).catch(() => null)
    const target = new URL(profileUrl || profilePath, user.origin)
    if (target.origin !== user.origin || target.pathname !== profilePath) throw new Error('无法确认自己的主页。')
    target.searchParams.set('tab', scope === 'favorites' ? 'fav' : 'note')
    if (scope === 'favorites') target.searchParams.set('subTab', 'note')
    await page.goto(target.href, pageOptions)
    const tab = page.getByText(scope === 'favorites' ? /^(收藏|Saved|Favorites)$/ : /^(笔记|Notes|Posts)$/i).filter({ visible: true }).first()
    await tab.waitFor({ state: 'visible', timeout: 8500 }).catch(() => {
      throw new Error('在个人主页找不到「' + (scope === 'favorites' ? '收藏' : '笔记') + '」入口。')
    })
    if (new URL(page.url()).searchParams.get('tab') !== target.searchParams.get('tab')) await tab.click()
    await wait(900)
    const current = new URL(page.url())
    if (current.origin !== user.origin || current.pathname !== profilePath) throw new Error('当前页面已离开账号主页。')
    return target
  }

  async function findOwnNote(noteId, expectedAccount) {
    return withAccount(async (page, user) => {
      if (expectedAccount && expectedAccount !== user.id) throw new Error('小红书账号已切换，请先在「我的笔记」同步当前账号。')
      await openProfile(page, user, 'mine')
      const notes = await captureCards(page, { tab: 'note', noteId })
      return { account: user, note: notes.find(note => note.id === noteId) }
    })
  }

  async function sync(scope) {
    return withAccount(async (page, user) => {
      const target = await openProfile(page, user, scope)
      const folders = []
      let foldersWarning
      const notes = await captureCards(page, { tab: target.searchParams.get('tab') })
      if (notes.length === 0) {
        const empty = await page.evaluate(tabQuery => {
          const raw = window.__INITIAL_STATE__?.user?.activeTab
          if ((raw?.value ?? raw)?.query !== tabQuery) return false
          const label = tabQuery === 'fav' ? /^(暂无收藏|你还没有收藏任何内容哦)$/ : /^(暂无笔记|你还没有发布笔记哦)$/
          return [...document.querySelectorAll('.empty-text')].some(el =>
            el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && label.test(el.textContent.trim()))
        }, target.searchParams.get('tab'))
        if (!empty) throw new Error('小红书页面没有返回可识别的笔记。请确认登录状态后重新同步。')
      }
      if (scope === 'favorites') {
        const boardUrl = new URL(target)
        boardUrl.searchParams.set('subTab', 'board')
        await page.goto(boardUrl.href, pageOptions)
        const cards = page.locator('a.board-card[href*="/board/"]').filter({ visible: true })
        await cards.first().waitFor({ timeout: 4500 }).catch(() => {})
        const boards = await cards.evaluateAll(links => [...new Map(links.map(link => {
          const text = link.querySelector('.board-name')?.textContent?.trim() || ''
          const suffix = text.match(/\s*笔记\s*[·・]\s*(\d+)\s*$/)
          const title = suffix ? text.slice(0, suffix.index).trim() : text
          return [link.href, { url: link.href, title, total: suffix ? Number(suffix[1]) : undefined }]
        })).values()])
        let skipped = false
        for (const [index, { url, title, total }] of boards.entries()) {
          const board = new URL(url)
          if (!title || board.origin !== user.origin || !/^\/board\/[a-f0-9]{24}$/.test(board.pathname)) continue
          const id = board.pathname.split('/').at(-1)
          try {
            if (index > 0) await page.goto(boardUrl.href, pageOptions)
            const link = page.locator('a.board-card[href^="/board/' + id + '"]').first()
            await link.evaluate(anchor => anchor.click(), { timeout: 5000 })
            await page.waitForURL(location => location.origin === user.origin && location.pathname === board.pathname, { timeout: 6500 })
            await page.waitForFunction(id => {
              const ref = window.__INITIAL_STATE__?.board?.boardFeedsMap
              return Array.isArray((ref?.value ?? ref)?.[id]?.notes)
            }, id, { timeout: 8500 })
            const members = await captureCards(page, { boardId: id })
            const incomplete = members.length < (total ?? 0)
            folders.push({ title, notes: members, incomplete })
            skipped ||= incomplete
          } catch {
            folders.push({ title, notes: [], incomplete: true })
            skipped = true
          }
        }
        if (!boards.length || skipped) foldersWarning = '部分收藏专辑暂未读取。'
      }
      return { account: user, notes, folders, foldersWarning }
    })
  }

  async function openNote(page, note, accountId) {
    await page.goto(notePageUrl(note, accountId), firstResponse)
    const accessError = () => {
      const url = new URL(page.url())
      return url.origin === HOME && url.pathname === '/website-login/error' && url.searchParams.get('error_code') === '300013'
        ? '小红书拒绝了这条笔记链接（300013），请重新同步收藏后重试。' : loginBlock(page)?.message
    }
    const blocked = accessError()
    if (blocked) throw new Error(blocked)
    await page.waitForFunction(id => {
      const state = window.__INITIAL_STATE__?.note?.noteDetailMap
      return Boolean((state?.value ?? state)?.[id]?.note) || !!document.querySelector('#detail-title, #detail-desc')
    }, note.id, { timeout: 9000 }).catch(() => {
      throw new Error(accessError() || '小红书没有返回这篇笔记，请尝试重新同步，或打开原文检查访问状态。')
    })
    const current = new URL(page.url())
    if (!isNoteSite(current.origin) || current.pathname.split('/').at(-1) !== note.id) {
      throw new Error('小红书未打开指定笔记。')
    }
  }

  function waitForNoteComments(page, noteId) {
    return page.waitForFunction(id => {
      const ref = window.__INITIAL_STATE__?.note?.noteDetailMap
      const panel = (ref?.value ?? ref)?.[id]?.comments
      return Boolean(panel?.list?.length || (panel?.firstRequestFinish === true && !panel.loading && panel.hasMore === false) ||
        [...document.querySelectorAll('.parent-comment, .no-comments, .comments-empty')].some(el => el.getClientRects().length))
    }, noteId, { timeout: 8000 }).then(async handle => {
      await handle.dispose().catch(() => {})
      return true
    }, () => false)
  }

  async function expandNoteComments(page) {
    const last = page.locator('.parent-comment').last()
    for (let step = 0; step < 4 && await last.count(); step += 1) {
      await last.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {})
      await wait(420)
    }
    const controls = page.locator('.reply-container .show-more').filter({ visible: true })
    const count = Math.min(await controls.count(), 8)
    for (let offset = count - 1; offset >= 0; offset -= 1) await controls.nth(offset).click({ timeout: 1200 }).catch(() => {})
    await wait(500)
  }

  async function detail(note, expectedAccount, expand, { includeComments = true } = {}) {
    return withAccount(async (page, user) => {
      if (expectedAccount && expectedAccount !== user.id) throw new Error('小红书账号已切换，请重新同步。')
      const commentsReady = includeComments && await waitForNoteComments(page, note.id)
      if (commentsReady && expand) await expandNoteComments(page)
      const raw = await page.evaluate(id => {
        const ref = window.__INITIAL_STATE__?.note?.noteDetailMap
        const detail = (ref?.value ?? ref)?.[id]
        const note = detail?.note
        const panel = detail?.comments
        const comments = panel?.list ?? panel
        function commentFrom(item) {
          const id = item.id?.replace(/^comment-/, '') || item.getAttribute('data-comment-id')
          const text = item.querySelector('.content')?.textContent
          return id && text ? { id, text, author: item.querySelector('.name')?.textContent } : null
        }
        const domComments = [...document.querySelectorAll('.parent-comment')].slice(0, 100).flatMap(el => {
          const item = commentFrom(el.querySelector('.comment-item') ?? el)
          if (!item) return []
          return [{ ...item, subComments: [...el.querySelectorAll('.reply-container .comment-item')].map(commentFrom).filter(Boolean),
            subCommentHasMore: !!el.querySelector('.reply-container .show-more') }]
        })
        const byId = new Map((Array.isArray(comments) ? comments : []).map(item => [item.id, item]))
        for (const item of domComments) {
          const cached = byId.get(item.id)
          if (!cached || item.subComments.length > (cached.subComments?.length || 0)) byId.set(item.id, item)
        }
        return {
          title: note?.title || document.querySelector('#detail-title')?.textContent,
          body: note?.desc || document.querySelector('#detail-desc')?.textContent,
          author: note?.user?.nickname,
          published: note?.time ?? null,
          video: note?.type === 'video' || note?.video?.media?.stream ? Object.values(note?.video?.media?.stream ?? {})
            .filter(Array.isArray).flat().map(stream => ({
              codec: stream.videoCodec, width: stream.width, height: stream.height,
              urls: [stream.masterUrl, ...(Array.isArray(stream.backupUrls) ? stream.backupUrls : [])]
            })) : null,
          images: (Array.isArray(note?.imageList) ? note.imageList : []).slice(0, 24).map(image => ({
            urls: [image.urlDefault, image.url, image.urlPre, ...(Array.isArray(image.infoList) ? image.infoList.map(item => item.url) : [])],
            width: image.width, height: image.height
          })),
          comments: [...byId.values()],
          more: Boolean(panel?.hasMore ?? panel?.has_more)
        }
      }, note.id)
      const images = raw.images.flatMap(image => {
        const url = image.urls.map(imageUrl).find(Boolean)
        return url ? [{ url, width: image.width, height: image.height }] : []
      })
      let video = null
      if (raw.video) {
        const compatible = raw.video.filter(stream => /^(h\.?264|avc1?)$/i.test(stream.codec || ''))
        const streams = compatible.length ? compatible : raw.video
        const sources = new Set()
        for (const stream of streams) {
          for (const candidate of stream.urls) {
            const url = imageUrl(candidate)
            if (url && new URL(url).pathname.toLowerCase().endsWith('.mp4')) sources.add(url)
          }
        }
        video = { sources: [...sources].slice(0, 6), width: streams[0]?.width, height: streams[0]?.height, checkedAt: Date.now() }
      }
      const comments = includeComments ? readComments(raw.comments) : []
      const commentsAvailable = commentsReady || comments.length > 0
      return { title: clean(raw.title) || note.title, body: clean(raw.body, 12000), author: clean(raw.author) || note.author,
        published: Number.isFinite(raw.published) ? raw.published : null, images, video, comments, commentsAvailable,
        ...(commentsAvailable ? { commentsCheckedAt: Date.now() } : {}), more: includeComments && raw.more }
    }, note, expectedAccount)
  }

  async function comment(note, expectedAccount, content, commentId, signal) {
    signal?.throwIfAborted()
    return withAccount(async (page, user) => {
      if (expectedAccount !== user.id) throw new Error('小红书账号已切换，请重新同步后再发送。')
      signal?.throwIfAborted()
      if (commentId) {
        if (!COMMENT_ID.test(commentId)) throw new Error('评论标识无效。')
        await waitForNoteComments(page, note.id)
        const row = page.locator('[id="comment-' + commentId + '"], [data-comment-id="' + commentId + '"]').first()
        if (!await row.count()) await expandNoteComments(page)
        const button = row.locator('.reply').filter({ visible: true }).first()
        signal?.throwIfAborted()
        await button.click({ timeout: 8000 }).catch(() => { throw new Error('没有在原文中找到可点击的回复按钮。') })
      }
      const editor = page.locator('#content-textarea, .comment-input [contenteditable="true"], .input-box [contenteditable="true"]').filter({ visible: true }).first()
      const entry = page.getByText('说点什么…', { exact: true }).filter({ visible: true }).first()
      if (!await editor.isVisible() && await entry.isVisible()) await entry.click()
      await editor.fill(content, { timeout: 4000 }).catch(() => { throw new Error('未找到可用的评论输入框，请在小红书原文检查。') })
      const send = page.locator('.interact-container button.submit, .interaction-container button.submit, button.btn.submit')
        .filter({ hasText: /^\s*(发送|发布)\s*$/, visible: true })
      await send.click({ trial: true, timeout: 5000 }).catch(() => { throw new Error('小红书评论框的发送按钮当前不可用。') })
      signal?.throwIfAborted()
      const confirmed = page.waitForResponse(response => {
        const url = new URL(response.url())
        return url.protocol === 'https:' && /\.(xiaohongshu|rednote)\.com$/.test(url.hostname) &&
          /\/comment\/post\/?$/.test(url.pathname) && response.request().method() === 'POST'
      }, { timeout: 9000 }).catch(() => null)
      // A response may still arrive if Playwright times out after dispatching the click.
      await send.click({ timeout: 5000 }).catch(() => {})
      const response = await confirmed
      const result = await response?.json().catch(() => null)
      if (!result) return { state: 'unknown' }
      if (response.ok() && (result.success === true || result.code === 0)) return { state: 'sent' }
      throw new Error(clean(result.msg || result.message) || '小红书拒绝了这次发送。')
    }, note, expectedAccount)
  }

  async function openCreatorLogin() {
    const ctx = await browser(true)
    const origin = new URL(creatorPublishUrl).origin
    const page = ctx.pages().find(candidate => new URL(candidate.url()).origin === origin) ?? await ctx.newPage()
    await page.goto(creatorPublishUrl, pageOptions)
    await page.bringToFront()
    return { state: 'opened' }
  }

  return { startLogin, status, loginCode, loginIssue, loginPhase, sync, findOwnNote, detail, comment, withMediaPage,
    publishingStatus: () => withAccount(checkCreator),
    publish: (draft, signal) => withAccount(async (page, user) => ({ ...await publishPhotoNote(page, user, draft, signal), account: user })),
    deleteNote: (note, accountId) => withAccount((page, user) => {
      if (user.id !== accountId) throw new Error('小红书账号已切换，请重新确认删除。')
      return deletePhotoOrVideoNote(page, user, note)
    }),
    openCreatorLogin, async close() {
      closing = true
      await opening?.catch(() => {})
      await context?.close()
    } }
}
