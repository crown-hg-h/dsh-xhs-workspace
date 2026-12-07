export const HOME = 'https://www.xiaohongshu.com'
export const REDNOTE = 'https://www.rednote.com'
export const isNoteSite = origin => origin === HOME || origin === REDNOTE
export const ID = /^[a-f0-9]{24}$/i
export const COMMENT_ID = /^[a-zA-Z0-9_-]{1,100}$/
export const SCOPES = ['favorites', 'mine']
export const clean = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : ''

export function notePageUrl(note, accountId) {
  const url = new URL(note.url, HOME)
  // Earlier versions normalized links from the account's profile to /explore.
  if (isNoteSite(url.origin) && ID.test(accountId ?? '') && ID.test(note.id) &&
      url.pathname === '/explore/' + note.id && url.searchParams.get('xsec_source') === 'pc_user' &&
      url.searchParams.get('xsec_token')) {
    url.pathname = '/user/profile/' + accountId + '/' + note.id
  }
  return url.href
}

export function imageUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) return ''
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return ''
    if (!/(^|\.)xhscdn\.com$/.test(url.hostname)) return ''
    url.protocol = 'https:'
    return url.href
  } catch { return '' }
}

export function normalizeNote(row) {
  const id = String(row?.id ?? row?.item_id ?? '')
  if (!ID.test(id)) return null
  const url = new URL('/explore/' + id, HOME)
  try {
    const source = new URL(row.url, HOME)
    if (isNoteSite(source.origin) && source.pathname.split('/').at(-1) === id) {
      url.hostname = source.hostname
      if (/^\/user\/profile\/[a-f0-9]{24}\/[a-f0-9]{24}$/i.test(source.pathname)) url.pathname = source.pathname
      for (const key of ['xsec_token', 'xsec_source']) {
        if (source.searchParams.has(key)) url.searchParams.set(key, source.searchParams.get(key))
      }
    }
  } catch {}
  const cover = (Array.isArray(row.cover) ? row.cover : [row.cover]).map(imageUrl).find(Boolean) || ''
  return {
    id, url: url.href, cover, title: clean(row.title) || '未命名笔记',
    author: clean(row.author, 100), body: clean(row.body ?? row.extra?.desc, 12000),
    folder: clean(row.folder, 100),
    ...(['video', 'other'].includes(row.media) ? { media: row.media } : {}),
    published: Number.isFinite(row.published) && row.published > 0 && row.published < 1e14 ? row.published : null
  }
}

// Accept the documented favorites-digest export format. Douyin is ignored.
export function importFavorites(value) {
  const platforms = value?.platforms
  if (!Array.isArray(platforms)) throw new Error('请选择 dsh-favorites-digest 导出的 JSON。')
  const xhs = platforms.find(row => row.platform === 'xiaohongshu')
  if (!Array.isArray(xhs?.items)) throw new Error('这份导出文件不包含小红书收藏。')
  return xhs.items.map(normalizeNote).filter(Boolean)
}

export function importReport(value) {
  if (value?.platform !== 'xiaohongshu' || value.version !== 1 || !SCOPES.includes(value.scope) || !Array.isArray(value.notes)) {
    return { scope: 'favorites', notes: importFavorites(value), folders: [], details: {} }
  }
  const folders = new Map()
  const details = {}
  const notes = []
  const comments = (rows, nested = false) => (Array.isArray(rows) ? rows : []).slice(0, 100).flatMap(item => {
    const id = clean(item?.id, 100)
    const text = clean(item?.text, 3000)
    if (!id || !text) return []
    return [{ id, text, author: clean(item.author, 120), replies: nested ? [] : comments(item.replies, true), more: Boolean(item.more) }]
  })
  for (const raw of value.notes) {
    const note = normalizeNote(raw)
    if (!note) continue
    notes.push(note)
    const saved = comments(raw.comments)
    if (saved.length) details[note.id] = {
      title: note.title, body: note.body, author: note.author, published: note.published,
      comments: saved, commentsAvailable: true, more: false
    }
    if (value.scope !== 'favorites') continue
    for (const name of Array.isArray(raw.folders) ? raw.folders : []) {
      const title = clean(name, 100)
      if (!title) continue
      if (!folders.has(title)) folders.set(title, new Set())
      folders.get(title).add(note.id)
    }
  }
  return { scope: value.scope, notes, details, folders: [...folders].map(([title, ids]) => ({ title, ids: [...ids] })) }
}

export function queryNotes(notes, details, query) {
  const terms = clean(query, 180).normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
  return notes.filter(note => {
    const detail = details[note.id]
    const text = [detail?.title || note.title, note.author, note.folder, detail?.body || note.body,
      ...((detail?.comments || []).flatMap(comment => [comment.text, ...(comment.replies ?? []).map(reply => reply.text)]))]
      .join(' ').normalize('NFKC').toLowerCase()
    return terms.every(term => text.includes(term))
  })
}
