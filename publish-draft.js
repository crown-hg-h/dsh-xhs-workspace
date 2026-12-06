import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultVisibility, validatePhotoImages, validateVisibility } from './creator.js'

export const publishSession = 'xhs-workspace-publish'
export const isPublishSession = id => typeof id === 'string' && /^xhs-workspace-publish(?:-[a-f0-9]{32})?$/.test(id)

export function describeDraft({ revision, title, body, visibility, images }) {
  return { revision, title, body, visibility, images: images.map(({ id, name }) => ({ id, name })) }
}

export function createPublishDraft(initial) {
  let draft = initial ?? { revision: 0, title: '', body: '', visibility: defaultVisibility, images: [] }

  function read(revision) {
    if (revision !== undefined && draft.revision !== revision) {
      throw Object.assign(new Error('草稿已更新，请核对最新内容后重试。'), { status: 409 })
    }
    return draft
  }

  function update(patch, revision) {
    const previous = read(revision)
    const changes = {}
    for (const [field, limit] of [['title', 20], ['body', 1000]]) {
      if (!Object.hasOwn(patch, field)) continue
      if (typeof patch[field] !== 'string' || patch[field].length > limit) {
        throw Object.assign(new Error('标题最多 20 字，正文最多 1000 字。'), { status: 400 })
      }
      if (patch[field] !== previous[field]) changes[field] = patch[field]
    }
    if (Object.hasOwn(patch, 'visibility')) {
      const visibility = validateVisibility(patch.visibility)
      if (visibility !== previous.visibility) changes.visibility = visibility
    }
    if (Object.hasOwn(patch, 'images')) {
      const entries = patch.images
      const files = validatePhotoImages(Array.isArray(entries) ? entries.map(entry => entry?.data) : null, true)
      if (files.length || previous.images.length) changes.images = files.map((file, index) => ({ ...file, id: randomUUID(),
        name: typeof entries[index]?.name === 'string' ? entries[index].name.split(/[\\/]/).at(-1).trim().slice(0, 180) || file.name : file.name }))
    }
    if (Object.keys(changes).length) draft = { ...previous, ...changes, revision: previous.revision + 1 }
    return draft
  }

  function clear(revision) {
    if (draft.revision === revision) update({ title: '', body: '', visibility: defaultVisibility, images: [] }, revision)
  }

  return { read, update, clear }
}

export function createPublishDrafts(root) {
  const directory = join(root, 'publish-drafts')
  const cached = new Map()
  const writes = new Map()

  function remember(file, value) {
    cached.delete(file)
    cached.set(file, value)
    while (cached.size > 3) cached.delete(cached.keys().next().value)
  }

  async function load(file) {
    if (cached.has(file)) {
      const stored = cached.get(file)
      remember(file, stored)
      return stored
    }
    try {
      const stored = JSON.parse(await readFile(file, 'utf8'))
      return { ...stored, images: stored.images.map(({ data, ...image }) => ({ ...image, buffer: Buffer.from(data, 'base64') })) }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return createPublishDraft().read()
    }
  }

  function forSession(id = publishSession) {
    if (!isPublishSession(id)) throw Object.assign(new Error('发笔记对话标识无效。'), { status: 400 })
    const file = join(directory, id + '.json')
    async function read(revision) {
      // A completed update must take precedence over a read that started earlier.
      await writes.get(file)?.catch(() => {})
      const stored = await load(file)
      const newest = cached.get(file) ?? stored
      if (!writes.has(file)) remember(file, newest)
      return createPublishDraft(newest).read(revision)
    }
    function change(apply) {
      const pending = writes.get(file)
      const operation = (async () => {
        await pending?.catch(() => {})
        const previous = await load(file)
        const draft = createPublishDraft(previous)
        apply(draft)
        const next = draft.read()
        if (next !== previous) {
          const stored = { ...next, images: next.images.map(({ buffer, ...image }) => ({ ...image, data: buffer.toString('base64') })) }
          const temporary = file + '.' + randomUUID()
          await mkdir(directory, { recursive: true, mode: 0o700 })
          try {
            await writeFile(temporary, JSON.stringify(stored), { flag: 'wx', mode: 0o600 })
            await rename(temporary, file)
          } finally {
            await unlink(temporary).catch(() => {})
          }
        }
        remember(file, next)
        return next
      })().finally(() => { if (writes.get(file) === operation) writes.delete(file) })
      writes.set(file, operation)
      return operation
    }
    return { read, update: (patch, revision) => change(draft => draft.update(patch, revision)),
      clear: revision => change(draft => draft.clear(revision)) }
  }

  async function savedSessions() {
    const files = await readdir(directory).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    return files.filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).filter(isPublishSession)
  }

  return { forSession, savedSessions }
}
