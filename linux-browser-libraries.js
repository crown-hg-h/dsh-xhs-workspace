import { execFile } from 'node:child_process'
import { access, link, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const triples = { arm64: 'aarch64-linux-gnu', x64: 'x86_64-linux-gnu' }
const packages = ['libgtk-3-0', 'libasound2', 'libdbus-glib-1-2', 'libx11-xcb1', 'libxtst6', 'libavcodec59']
const systemLibraries = new Set(['libc6', 'libgcc-s1', 'libstdc++6'])
const available = path => access(path).then(() => true, () => false)

async function reuseArchives(source, target) {
  const files = await readdir(source)
  for (const file of files) {
    if (!file.endsWith('.deb')) continue
    await link(join(source, file), join(target, file)).catch(error => {
      if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error
    })
  }
}

function libraryEnvironment(root, env) {
  const paths = ['usr/lib', 'lib'].map(directory => join(root, directory, triples[process.arch]))
  return { ...env, LD_LIBRARY_PATH: [...paths, env.LD_LIBRARY_PATH].filter(Boolean).join(':') }
}

function runtimeDirectory(profile) {
  return join(dirname(profile), `firefox-linux-debian12-${process.arch}-v1`)
}

export async function linuxLibraryEnvironment(profile, env) {
  const directory = runtimeDirectory(profile)
  if (await available(directory)) return libraryEnvironment(directory, env)
}

export async function prepareLinuxLibraries(profile, executable) {
  const release = await readFile('/etc/os-release', 'utf8')
  if (!/^ID="?debian"?$/m.test(release) || !/^VERSION_ID="?12"?$/m.test(release) || !triples[process.arch]) {
    throw Object.assign(new Error('此 Linux 版本目前无法自动补齐工作台浏览器运行库。'), { code: 'XHS_LINUX_UNSUPPORTED' })
  }
  const directory = runtimeDirectory(profile)
  if (await available(directory)) return
  const cachedArchives = directory + '-archives'
  const stage = await mkdtemp(directory + '-')
  const lists = join(stage, 'lists')
  const archives = join(stage, 'archives')
  const libraries = join(stage, 'libraries')
  const sources = join(stage, 'debian.list')
  const config = join(stage, 'apt.conf')
  const options = { env: { ...process.env, APT_CONFIG: config, LC_ALL: 'C' }, timeout: 600_000, maxBuffer: 2 * 1024 * 1024 }
  const apt = [
    '-o', 'Dir::Etc::sourcelist=' + sources, '-o', 'Dir::Etc::sourceparts=/nonexistent',
    '-o', 'Dir::State::lists=' + lists, '-o', 'Dir::Cache::archives=' + archives,
    '-o', 'Dir::Cache::pkgcache=', '-o', 'Dir::Cache::srcpkgcache=', '-o', 'Debug::NoLocking=1',
    '-o', 'Acquire::Retries=1', '-o', 'Acquire::https::Timeout=35'
  ]
  try {
    await mkdir(cachedArchives, { recursive: true, mode: 0o700 })
    await mkdir(join(lists, 'partial'), { recursive: true })
    await mkdir(join(archives, 'partial'), { recursive: true })
    await mkdir(libraries)
    await reuseArchives(cachedArchives, archives)
    await writeFile(config, 'Dir::Etc::parts "/nonexistent";\nDir::Etc::main "/dev/null";\n')
    const key = '[signed-by=/usr/share/keyrings/debian-archive-keyring.gpg]'
    await writeFile(sources, `deb ${key} https://deb.debian.org/debian bookworm main\ndeb ${key} https://deb.debian.org/debian-security bookworm-security main\n`)
    await run('apt-get', [...apt, '-o', 'APT::Update::Error-Mode=any', 'update'], options)
    await run('apt-get', [...apt, '--download-only', '-y', '--no-install-recommends', '--no-remove', 'install', ...packages], options)
    // Extract only file data from APT's authenticated downloads.
    for (const file of (await readdir(archives)).sort()) {
      if (file.endsWith('.deb') && !systemLibraries.has(file.split('_', 1)[0])) {
        await run('dpkg-deb', ['--extract', join(archives, file), libraries], options)
      }
    }
    const browserDirectory = dirname(executable)
    const env = libraryEnvironment(libraries, options.env)
    env.LD_LIBRARY_PATH = browserDirectory + ':' + env.LD_LIBRARY_PATH
    for (const file of [executable, join(browserDirectory, 'libxul.so')]) {
      const { stdout, stderr } = await run('ldd', [file], { ...options, env })
      const missing = [...new Set(Array.from((stdout + stderr).matchAll(/^\s*(\S+\.so(?:\.\S+)?)\s+=>\s+not found$/gm), match => match[1]))]
      if (missing.length) throw Object.assign(new Error('浏览器运行库仍缺少 ' + missing.join('、') + '。'), { code: 'XHS_LINUX_LINKS' })
      if (/not found/i.test(stdout + stderr)) throw new Error('浏览器运行库与系统版本不兼容。')
    }
    await rename(libraries, directory).catch(async error => {
      if (error.code !== 'ENOTEMPTY' || !await available(directory)) throw error
    })
    await rm(cachedArchives, { recursive: true, force: true })
  } catch (error) {
    await reuseArchives(archives, cachedArchives).catch(() => {})
    if (error.killed) {
      throw Object.assign(new Error('下载运行库超时。刷新二维码可继续准备，已下载的包会保留。', { cause: error }), { code: 'XHS_LINUX_DOWNLOAD_TIMEOUT' })
    }
    throw error
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
