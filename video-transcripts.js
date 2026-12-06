import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { clean, ID } from './data.js'
import { generateVideoTranscript } from './video-question.js'

export function createVideoTranscripts(root, browser) {
  const pending = new Map()
  const failures = new Map()
  let active
  let batch
  let closed = false

  function fileFor(accountId, noteId) {
    if ((accountId && !ID.test(accountId)) || !ID.test(noteId)) throw new Error('无法确认文字稿对应的小红书笔记。')
    return join(root, 'transcripts', accountId || 'local', noteId + '.json')
  }

  async function read(accountId, noteId) {
    return readFile(fileFor(accountId, noteId), 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
  }

  async function save(file, transcript) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const temporary = file + '.' + randomUUID()
    try {
      await writeFile(temporary, JSON.stringify(transcript), { flag: 'wx', mode: 0o600 })
      await rename(temporary, file)
    } finally { await unlink(temporary).catch(() => {}) }
  }

  async function status(accountId, noteId) {
    const file = fileFor(accountId, noteId)
    if (active?.file === file && !active.controller.signal.aborted) return active.progress.state
    if (pending.has(file)) return pending.get(file).progress.state
    const transcript = await read(accountId, noteId)
    return transcript ? { status: 'ready', transcript } : failures.get(file)?.state ?? { status: 'idle' }
  }

  async function add(spec) {
    const file = fileFor(spec.accountId, spec.noteId)
    const transcript = await read(spec.accountId, spec.noteId)
    if (transcript) return { state: { status: 'ready', transcript } }
    const existing = active?.file === file && !active.controller.signal.aborted ? active : pending.get(file)
    if (existing) return { progress: existing.progress }
    if (closed) throw new Error('工作台已关闭。')
    const progress = { state: { status: 'queued' } }
    const job = { ...spec, file, progress }
    failures.delete(file)
    pending.set(file, job)
    return { added: true, progress }
  }

  function formatFailure(error) {
    return { status: 'failed', message: error.name === 'TimeoutError' ? '本次转译超时，可以重试。'
      : clean(error.message, 180) || '视频转译失败，可以重试。' }
  }

  async function runQueue() {
    if (active || closed) return
    for (const [file, job] of pending) {
      pending.delete(file)
      job.controller = new AbortController()
      job.progress.state = { status: 'running', stage: 'starting' }
      active = job
      const signal = job.controller.signal
      try {
        if (await read(job.accountId, job.noteId)) {
          job.progress.state = { status: 'existing' }
          continue
        }
        signal.throwIfAborted()
        const video = await job.resolveVideo(false)
        signal.throwIfAborted()
        if (!video && job.checkType) {
          job.progress.state = { status: 'other' }
          continue
        }
        const transcript = await generateVideoTranscript(browser, video, () => job.resolveVideo(true),
          job.speech, signal, progress => { job.progress.state = { status: 'running', ...progress } })
        signal.throwIfAborted()
        await save(file, transcript)
        job.progress.state = { status: 'ready' }
      } catch (error) {
        const state = formatFailure(error)
        job.progress.state = state
        if (!signal.aborted) failures.set(file, { accountId: job.accountId, state })
      } finally { active = null }
    }
  }

  async function enqueue(specs) {
    const results = await Promise.all(specs.map(async spec => {
      try {
        return (await add(spec)).added
      } catch (error) {
        if (!closed) failures.set(fileFor(spec.accountId, spec.noteId), { accountId: spec.accountId, state: formatFailure(error) })
        return null
      }
    }))
    void runQueue()
    return results.filter(Boolean).length
  }

  async function start(spec) {
    const result = await add(spec)
    void runQueue()
    return result.progress?.state ?? result.state
  }

  function batchStatus(accountId) {
    if (!batch || batch.accountId !== accountId) return { status: 'idle' }
    if (!batch.items) return { status: 'preparing' }
    const counts = { queued: 0, running: 0, ready: 0, existing: 0, other: 0, failed: 0 }
    const errors = []
    let current
    for (const { title, progress } of batch.items) {
      const state = progress.state
      counts[state.status]++
      if (state.status === 'running') current = { title, ...state }
      if (state.status === 'failed') errors.push({ title, message: state.message })
    }
    return { status: counts.running || counts.queued ? 'running' : 'done', total: batch.items.length,
      completed: counts.ready + counts.existing + counts.other + counts.failed, counts, current, errors }
  }

  async function startBatch(accountId, specs) {
    const previous = batchStatus(accountId)
    if (previous.status === 'running' || previous.status === 'preparing') return previous
    const run = { accountId }
    batch = run
    run.items = await Promise.all(specs.map(async spec => {
      let progress
      try {
        const result = await add(spec)
        progress = result.progress ?? { state: { status: 'existing' } }
      } catch (error) {
        progress = { state: formatFailure(error) }
      }
      return { title: spec.title, progress }
    }))
    void runQueue()
    return batchStatus(accountId)
  }

  function keepAccount(accountId) {
    for (const [file, job] of pending) if (job.accountId !== accountId) pending.delete(file)
    for (const [file, job] of failures) if (job.accountId !== accountId) failures.delete(file)
    if (active?.accountId !== accountId) active?.controller.abort()
    if (batch?.accountId !== accountId) batch = undefined
  }

  return { read, status, enqueue, start, batchStatus, startBatch, keepAccount, close() {
    closed = true
    pending.clear()
    active?.controller.abort()
  } }
}
