import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const run = promisify(execFile)
let installation

export function installFirefox() {
  const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js')
  installation ??= run(process.execPath, [cli, 'install', '--no-progress', '--no-remove', 'firefox'], {
    env: { PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: '120000', ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 600_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024
  }).finally(() => { installation = undefined })
  return installation
}
