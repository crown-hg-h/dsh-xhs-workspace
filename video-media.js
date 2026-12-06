import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm, statfs } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, FilePathSource, Input, MP4, Mp4OutputFormat, Output } from 'mediabunny'
import { HOME, imageUrl } from './data.js'

const diskReserve = 128 * 1024 * 1024
const waveChunkSeconds = 75

export class VideoSourceUnavailable extends Error {}

class VideoDiskSpaceError extends Error {
  constructor() { super('临时磁盘空间不足，无法读取这条视频。') }
}

async function downloadVideo(sources, file, diskBudget, signal) {
  let spaceError
  for (const candidate of sources.slice(0, 3)) {
    signal.throwIfAborted()
    const source = imageUrl(candidate)
    if (!source || !new URL(source).pathname.toLowerCase().endsWith('.mp4')) continue
    const idle = new AbortController()
    const transfer = AbortSignal.any([signal, idle.signal])
    const timer = setTimeout(() => idle.abort(), 50_000).unref()
    try {
      const response = await fetch(source, {
        signal: transfer,
        redirect: 'error', headers: { referer: HOME + '/' }
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {})
        continue
      }
      if (Number(response.headers.get('content-length')) > diskBudget) {
        await response.body.cancel().catch(() => {})
        throw new VideoDiskSpaceError()
      }
      timer.refresh()
      let bytes = 0
      const monitor = new Transform({
        transform(chunk, _encoding, done) {
          timer.refresh()
          bytes += chunk.length
          done(bytes > diskBudget ? new VideoDiskSpaceError() : null, chunk)
        }
      })
      await pipeline(Readable.fromWeb(response.body), monitor, createWriteStream(file, { mode: 0o600 }), { signal: transfer })
      if (bytes > 0) return bytes
    } catch (error) {
      if (error instanceof VideoDiskSpaceError || error.code === 'ENOSPC') spaceError = new VideoDiskSpaceError()
    } finally { clearTimeout(timer) }
  }
  signal.throwIfAborted()
  if (spaceError) throw spaceError
  throw new VideoSourceUnavailable('暂时无法读取视频文件。')
}

function serveVideo(request, response, file, bytes) {
  const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '')
  const start = match ? Number(match[1]) : 0
  const end = match?.[2] ? Math.min(bytes - 1, Number(match[2])) : bytes - 1
  if (request.headers.range && (!match || start > end || start >= bytes)) {
    response.writeHead(416, { 'content-range': 'bytes */' + bytes })
    return response.end()
  }
  response.writeHead(match ? 206 : 200, {
    'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': end - start + 1,
    'cache-control': 'no-store',
    ...(match ? { 'content-range': `bytes ${start}-${end}/${bytes}` } : {})
  })
  const stream = createReadStream(file, { start, end })
  stream.on('error', () => response.destroy())
  response.on('close', () => stream.destroy())
  stream.pipe(response)
}

async function captureVideoFrames(page, file, bytes) {
  const route = '/' + randomUUID() + '/'
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === route + 'clip.mp4') return serveVideo(request, response, file, bytes)
    if (request.method === 'GET' && request.url === route) {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; connect-src 'self'; media-src 'self'"
      })
      return response.end('<!doctype html><title>视频解码</title><video preload="auto"></video>')
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  try {
    await page.goto('http://127.0.0.1:' + server.address().port + route, { waitUntil: 'domcontentloaded', timeout: 8000 })
    return await page.evaluate(async () => {
      const video = document.querySelector('video')
      function onVideo(event, action) {
        return new Promise((resolve, reject) => {
          const cleanup = () => {
            video.removeEventListener('error', failed)
            video.removeEventListener(event, ready)
            clearTimeout(timer)
          }
          const ready = () => { cleanup(); resolve() }
          const failed = () => { cleanup(); reject(new Error('浏览器无法解码这条视频。')) }
          const timer = setTimeout(failed, 8000)
          video.addEventListener(event, ready, { once: true })
          video.addEventListener('error', failed, { once: true })
          action()
        })
      }
      await onVideo('loadeddata', () => { video.src = './clip.mp4' })
      const duration = video.duration
      if (!Number.isFinite(duration) || duration <= 0 || !video.videoWidth) throw new Error('无法读取视频时长或画面。')

      const timestamp = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
      const count = Math.min(12, Math.max(3, Math.ceil(duration / 12)))
      const frameWidth = Math.round(Math.min(480, 440 * video.videoWidth / video.videoHeight))
      const frameHeight = Math.round(Math.min(440, 480 * video.videoHeight / video.videoWidth))
      const tileWidth = Math.max(100, frameWidth)
      const tileHeight = frameHeight + 28
      const sheets = []
      for (let offset = 0; offset < count; offset += 6) {
        const length = Math.min(6, count - offset)
        const canvas = document.createElement('canvas')
        canvas.width = 2 * tileWidth
        canvas.height = Math.ceil(length / 2) * tileHeight
        const drawing = canvas.getContext('2d')
        drawing.fillStyle = '#171717'
        drawing.fillRect(0, 0, canvas.width, canvas.height)
        drawing.fillStyle = '#fff'
        drawing.font = '16px sans-serif'
        const times = []
        for (let index = 0; index < length; index++) {
          const time = (offset + index) / (count - 1) * Math.max(0, duration - 0.2)
          if (Math.abs(video.currentTime - time) > 0.05) await onVideo('seeked', () => { video.currentTime = time })
          const x = index % 2 * tileWidth
          const y = Math.floor(index / 2) * tileHeight
          drawing.drawImage(video, x, y, frameWidth, frameHeight)
          drawing.fillText(timestamp(time), x + 8, y + frameHeight + 19)
          times.push(time)
        }
        sheets.push({ times, image: canvas.toDataURL('image/jpeg', 0.85).split(',')[1] })
      }
      return sheets
    })
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

// Remux at packet boundaries so Firefox only has to decode the current audio segment.
async function* audioSegments(track, signal) {
  const [codec, decoderConfig] = await Promise.all([track.getCodec(), track.getDecoderConfig()])
  if (!codec || !decoderConfig) throw new Error('无法识别这条视频的音频格式。')
  const sink = new EncodedPacketSink(track)
  let segment
  async function finish() {
    await segment.output.finalize()
    return { index: segment.index, start: Math.max(0, segment.start), end: segment.end, data: segment.target.buffer }
  }
  for await (const packet of sink.packets()) {
    signal.throwIfAborted()
    if (packet.timestamp + packet.duration <= 0) continue
    const index = Math.floor(Math.max(0, packet.timestamp) / waveChunkSeconds)
    if (segment && segment.index !== index) {
      yield await finish()
      signal.throwIfAborted()
      segment = undefined
    }
    const firstPacket = !segment
    if (firstPacket) {
      const target = new BufferTarget()
      const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: 'in-memory' }) })
      const source = new EncodedAudioPacketSource(codec)
      output.addAudioTrack(source)
      await output.start()
      segment = { index, start: packet.timestamp, target, output, source }
    }
    await segment.source.add(packet.clone({ timestamp: packet.timestamp - segment.start }), firstPacket ? { decoderConfig } : undefined)
    segment.end = packet.timestamp + packet.duration
  }
  if (segment) yield await finish()
}

async function decodeWave(page, segment) {
  try {
    return await page.evaluate(async encoded => {
      const sampleRate = 16000
      const data = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) : Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
      let timer
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Audio decoding timed out')), 30_000)
      })
      let audio
      try { audio = await Promise.race([new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(data.buffer), timeout]) }
      finally { clearTimeout(timer) }
      const left = audio.getChannelData(0)
      const right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left
      const bytes = new Uint8Array(44 + 2 * left.length)
      const header = new DataView(bytes.buffer)
      bytes.set([82, 73, 70, 70], 0)
      bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8)
      bytes.set([100, 97, 116, 97], 36)
      header.setUint32(4, bytes.length - 8, true)
      header.setUint32(16, 16, true)
      header.setUint16(20, 1, true)
      header.setUint16(22, 1, true)
      header.setUint32(24, sampleRate, true)
      header.setUint32(28, 2 * sampleRate, true)
      header.setUint16(32, 2, true)
      header.setUint16(34, 16, true)
      header.setUint32(40, 2 * left.length, true)
      let peak = 0
      for (let index = 0; index < left.length; index++) {
        const value = Math.max(-1, Math.min(1, (left[index] + right[index]) / 2))
        peak = Math.max(peak, Math.abs(value))
        header.setInt16(44 + 2 * index, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      }
      if (peak < 0.002) return null
      if (bytes.toBase64) return bytes.toBase64()
      const parts = []
      for (let index = 0; index < bytes.length; index += 16384) parts.push(String.fromCharCode(...bytes.subarray(index, index + 16384)))
      return btoa(parts.join(''))
    }, Buffer.from(segment.data).toString('base64'))
  } catch (cause) {
    throw new Error('浏览器未能解码这条视频的音轨。', { cause })
  }
}

export async function inspectVideoFile(page, file, bytes, { includeFrames, onClip, signal }) {
  const input = new Input({ source: new FilePathSource(file), formats: [MP4] })
  try {
    const duration = await input.computeDuration()
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取视频时长。')
    const sheets = includeFrames ? await captureVideoFrames(page, file, bytes).catch(() => []) : []
    let audioError
    if (onClip) {
      try {
        const track = await input.getPrimaryAudioTrack()
        if (track) {
          for await (const segment of audioSegments(track, signal)) {
            const wave = await decodeWave(page, segment)
            signal.throwIfAborted()
            const total = Math.max(segment.index + 1, Math.ceil(duration / waveChunkSeconds))
            await onClip({ start: segment.start, end: segment.end, index: segment.index, total, wave })
          }
        }
      } catch (error) {
        signal.throwIfAborted()
        audioError = error
      }
    }
    return { duration, sheets, audioError }
  } finally { input.dispose() }
}

export async function readVideo(browser, sources, signal, options) {
  const root = await mkdtemp(join(tmpdir(), 'xhs-video-'))
  const file = join(root, 'note.mp4')
  try {
    const space = await statfs(root)
    const diskBudget = space.bavail * space.bsize - diskReserve
    if (diskBudget <= 0) throw new VideoDiskSpaceError()
    const bytes = await downloadVideo(sources, file, diskBudget, signal)
    return await browser.withMediaPage(page => inspectVideoFile(page, file, bytes, { ...options, signal }), signal)
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }) }
}
