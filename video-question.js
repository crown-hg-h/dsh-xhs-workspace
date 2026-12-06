import { setTimeout as delay } from 'node:timers/promises'
import { readVideo, VideoSourceUnavailable } from './video-media.js'
import { clean } from './data.js'

const providerId = 'sensevoice-local'
const isReady = phase => phase === 'ready' || phase === 'standby'
const timestamp = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')

async function prepareSpeech(speech, signal) {
  const phase = () => speech?.snapshot().providers.find(item => item.id === providerId)?.preparation?.phase
  let started = false
  for (let state = phase(); !isReady(state); state = phase()) {
    if (!state) throw new Error('本地口播识别组件不可用。')
    if (['unprepared', 'failed', 'cancelled'].includes(state)) {
      if (started) throw new Error('本地语音模型准备失败。')
      speech.prepare(providerId)
      started = true
    }
    await delay(800, undefined, { signal })
  }
}

function collectSpeech(speech, signal, progress) {
  const segments = []
  let prepared = false
  return { segments, async onClip({ start, end, wave, index, total }) {
    if (wave && !prepared) {
      progress?.({ stage: 'preparing' })
      await prepareSpeech(speech, AbortSignal.any([signal, AbortSignal.timeout(600_000)]))
      prepared = true
    }
    progress?.({ stage: 'transcribing', completed: index, total })
    if (!wave) return
    const audio = Buffer.from(wave, 'base64')
    const request = speech.resolve({ audio, providerId, language: 'auto' })
    const clipSignal = AbortSignal.any([signal, AbortSignal.timeout(120_000)])
    const result = await speech.transcribe(request, clipSignal)
    clipSignal.throwIfAborted()
    const text = clean(result.text, 5500)
    if (text) segments.push({ start: timestamp(start), end: timestamp(end), text })
  } }
}

async function captureVideo(browser, video, refresh, signal, options) {
  const capture = media => {
    if (!media?.sources?.length) throw new VideoSourceUnavailable('小红书没有返回可播放的视频地址。')
    return readVideo(browser, media.sources, signal, options)
  }
  try { return await capture(video) }
  catch (error) {
    if (!(error instanceof VideoSourceUnavailable)) throw error
    signal.throwIfAborted()
    return capture(await refresh())
  }
}

export async function generateVideoTranscript(browser, video, refresh, speech, signal, progress) {
  if (!video) throw new Error('当前笔记没有视频。')
  progress({ stage: 'downloading' })
  const { segments, onClip } = collectSpeech(speech, signal, progress)
  const media = await captureVideo(browser, video, refresh, signal, { onClip })
  if (media.audioError) throw media.audioError
  return { createdAt: new Date().toISOString(), durationSeconds: Math.floor(media.duration), segments }
}

export async function modelCanSeeImages(ctx, exec, signal) {
  const route = exec?.agent?.session?.requestHeader?.()?.config
  const provider = route?.provider ?? exec?.agent?.options?.provider
  const model = route?.model ?? exec?.agent?.options?.model
  if (!provider || !model) return false
  const llm = ctx.get('llm')
  const info = await llm?.resolveModelInfo?.(provider, model, signal).catch(() => null)
  return info?.inputModalities?.includes('image') === true
}

export function renderVideoQuestion(_args, result) {
  const { images = [], ...text } = result
  return [{ type: 'text', text: JSON.stringify(text) },
    ...images.flatMap(image => [
      { type: 'text', text: '按从左到右、从上到下排列的视频截图时间：' + image.times.join('、') },
      { type: 'image', attachment: image.attachment }
    ])]
}

export function createVideoQuestion(workspace, browser, ctx) {
  const cache = new Map()
  return async (scope, noteId, exec, includeFrames = false) => {
    const signal = AbortSignal.any([exec?.signal ?? new AbortController().signal, AbortSignal.timeout(330_000)])
    try {
      const selection = await workspace.selectedVideo(scope, noteId)
      const saved = selection.transcript
      if (saved && !includeFrames) return {
        state: 'ready', source: 'saved-transcript', title: selection.title,
        durationSeconds: saved.durationSeconds, transcript: saved.segments,
        audioStatus: saved.segments.length ? 'transcribed' : 'no-recognizable-speech'
      }
      const source = selection.video || (saved ? (await workspace.selectedVideo(scope, noteId, true)).video : null)
      if (!source) return { state: 'no-video', message: '当前笔记没有可读取的视频。' }
      const key = JSON.stringify([selection.accountId, noteId, source.sources?.map(url => url.split('?')[0])])
      let analyzed = cache.get(key)
      if (!analyzed) {
        const speech = saved ? null : collectSpeech(ctx.get('speechToText'), signal)
        const media = await captureVideo(browser, source,
          async () => (await workspace.selectedVideo(scope, noteId, true)).video, signal, { includeFrames: true, onClip: speech?.onClip })
        const audioError = media.audioError?.name === 'TimeoutError' ? '本地视频转译超时，可稍后重新提问。'
          : clean(media.audioError?.message, 150)
        analyzed = { duration: media.duration, sheets: media.sheets, transcript: speech?.segments ?? [], audioError }
        if (!media.audioError && media.sheets.length) {
          if (cache.size >= 6) cache.delete(cache.keys().next().value)
          cache.set(key, analyzed)
        }
      }
      if (!selection.isCurrent()) return { state: 'unavailable', message: '你已切换笔记，请重新提问。' }
      const transcript = saved?.segments ?? analyzed.transcript
      const audioError = saved ? undefined : analyzed.audioError
      const warnings = audioError ? [audioError] : []
      const images = []
      const attachments = ctx.get('attachments')
      if (!analyzed.sheets.length) warnings.push('未能提取视频画面。')
      else if (!attachments || !await modelCanSeeImages(ctx, exec, signal)) warnings.push('当前 DSH 模型或附件服务无法接收视频画面。')
      else {
        try {
          for (const [index, sheet] of analyzed.sheets.entries()) {
            signal.throwIfAborted()
            const attachment = await attachments.saveImage({
              name: `xhs-${noteId}-${index + 1}.jpg`, mediaType: 'image/jpeg', data: Buffer.from(sheet.image, 'base64')
            })
            images.push({ times: sheet.times.map(timestamp), attachment })
          }
        } catch {
          signal.throwIfAborted()
          warnings.push('部分视频画面未能加入 DSH 问答。')
        }
      }
      if (!selection.isCurrent()) return { state: 'unavailable', message: '你已切换笔记，请重新提问。' }
      return {
        state: images.length || transcript.length ? 'ready' : 'unavailable',
        durationSeconds: Math.floor(analyzed.duration),
        title: selection.title,
        transcript,
        audioStatus: audioError ? 'unavailable' : transcript.length ? 'transcribed' : 'no-recognizable-speech',
        warnings, images
      }
    } catch (error) {
      exec?.signal?.throwIfAborted()
      return { state: 'unavailable', message: clean(error.message, 220) || '暂时无法读取这条视频。' }
    }
  }
}
