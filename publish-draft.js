import { randomUUID } from 'node:crypto'
import { defaultVisibility, validatePhotoImages, validateVisibility } from './creator.js'

export const publishSession = 'xhs-workspace-publish'

export function describeDraft({ revision, title, body, visibility, images }) {
  return { revision, title, body, visibility, images: images.map(({ id, name }) => ({ id, name })) }
}

export function createPublishDraft() {
  let draft = { revision: 0, title: '', body: '', visibility: defaultVisibility, images: [] }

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
