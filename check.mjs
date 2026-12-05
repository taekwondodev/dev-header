import assert from 'node:assert/strict'
import fs, { readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'

const agentDir = new URL(`file://${process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi/agent')}/`)
const release = readFileSync(new URL('install/current-version', agentDir), 'utf8').trim()
const modules = new URL(`install/releases/${release}/node_modules/`, agentDir)
const { createJiti } = await import(new URL('jiti/lib/jiti.mjs', modules))
const piCodingAgent = new URL('@earendil-works/pi-coding-agent/dist/index.js', modules)
const piTheme = new URL('@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js', modules)
const piTui = new URL('@earendil-works/pi-tui/dist/index.js', modules)
const piTuiImage = new URL('@earendil-works/pi-tui/dist/terminal-image.js', modules)

const [pi, { getThemeByName }, { setCapabilities }] = await Promise.all([
  import(piCodingAgent),
  import(piTheme),
  import(piTuiImage),
])
pi.initTheme('dark', false)
const theme = getThemeByName('dark')

let logoReads = 0
const originalReadFileSync = fs.readFileSync
mock.method(fs, 'readFileSync', (...args) => {
  if (String(args[0]).endsWith('assets/logo.png')) logoReads += 1
  return originalReadFileSync.apply(fs, args)
})
syncBuiltinESMExports()

try {
  const jiti = createJiti(import.meta.url, {
    alias: {
      '@earendil-works/pi-coding-agent': piCodingAgent.pathname,
      '@earendil-works/pi-tui': piTui.pathname,
    },
  })
  const { default: devHeader } = await jiti.import('./index.ts')
  assert.equal(logoReads, 0, 'importing dev-header does not read logo.png eagerly')

  const handlers = new Map()
  devHeader({ on: (name, handler) => handlers.set(name, handler) })

  let headerFactory
  const makeCtx = mode => ({
    mode,
    sessionManager: {
      getEntries: () => [{ type: 'custom', customType: 'dev/profile', data: { profile: 'dev' } }],
    },
    ui: {
      setHeader: factory => {
        headerFactory = factory
      },
    },
  })

  await handlers.get('session_start')({}, makeCtx('print'))
  assert.equal(headerFactory, undefined, 'non-TUI sessions do not install a header')
  assert.equal(logoReads, 0, 'non-TUI sessions never read logo.png')

  setCapabilities({ images: null, trueColor: true, hyperlinks: true })
  await handlers.get('session_start')({}, makeCtx('tui'))
  const textOnly = headerFactory({}, theme)
  const textLines = textOnly.render(100)
  assert.equal(textLines.length, 2, 'non-Kitty terminals render the two text rows')
  assert.equal(logoReads, 0, 'non-Kitty terminals never read logo.png')

  setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
  await handlers.get('session_start')({}, makeCtx('tui'))
  const kittyHeader = headerFactory({}, theme)
  assert.equal(logoReads, 0, 'installing the Kitty header waits until first render to read logo.png')
  const firstRender = kittyHeader.render(100)
  assert.equal(logoReads, 1, 'first Kitty render reads logo.png once')
  assert.match(firstRender[0], /\x1b_G/, 'Kitty render emits image sequence on row 0')
  assert.equal(kittyHeader.render(100), firstRender, 'same-width re-render returns cached lines')
  const resized = kittyHeader.render(120)
  assert.notEqual(resized, firstRender, 'width change re-renders lines')
  assert.equal(logoReads, 1, 'subsequent renders reuse the cached logo without re-reading disk')

  console.log('ok - dev-header loads logo.png lazily on first Kitty TUI render and caches rendered rows by width')
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
}
