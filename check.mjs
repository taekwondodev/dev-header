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
const piKeybindings = new URL('@earendil-works/pi-coding-agent/dist/core/keybindings.js', modules)
const piTheme = new URL('@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js', modules)
const piTui = new URL('@earendil-works/pi-tui/dist/index.js', modules)
const piTuiImage = new URL('@earendil-works/pi-tui/dist/terminal-image.js', modules)

const [pi, { KeybindingsManager }, { getThemeByName }, tui, tuiImage] = await Promise.all([
  import(piCodingAgent),
  import(piKeybindings),
  import(piTheme),
  import(piTui),
  import(piTuiImage),
])

pi.initTheme('dark', false)
const theme = getThemeByName('dark')
tui.setKeybindings(KeybindingsManager.create())
tuiImage.setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true })
tuiImage.setCellDimensions({ widthPx: 9, heightPx: 18 })

const stripAnsi = text => text.replace(/\x1b\[[0-9;]*m/g, '')

let logoReads = 0
let versionReads = 0
const originalReadFileSync = fs.readFileSync
mock.method(fs, 'readFileSync', (...args) => {
  const path = String(args[0])
  if (path.endsWith('assets/logo.png')) logoReads += 1
  if (path.endsWith('install/current-version')) versionReads += 1
  return originalReadFileSync.apply(fs, args)
})
syncBuiltinESMExports()

try {
  const jiti = createJiti(import.meta.url, {
    moduleCache: false,
    alias: {
      '@earendil-works/pi-coding-agent': piCodingAgent.pathname,
      '@earendil-works/pi-tui': piTui.pathname,
    },
  })
  const { default: devHeader } = await jiti.import('./index.js')
  assert.equal(logoReads, 0, 'importing dev-header does not read logo.png eagerly')
  assert.equal(versionReads, 0, 'importing dev-header does not read current-version eagerly')

  const handlers = new Map()
  devHeader({ on: (name, handler) => handlers.set(name, handler) })

  let headerFactory
  const makeCtx = (mode, entries = [{ type: 'custom', customType: 'dev/profile', data: { profile: 'dev' } }]) => ({
    mode,
    sessionManager: {
      getEntries: () => entries,
    },
    ui: {
      setHeader: factory => {
        headerFactory = factory
      },
    },
  })

  // Non-TUI sessions never install a header or touch disk.
  await handlers.get('session_start')({}, makeCtx('print'))
  assert.equal(headerFactory, undefined, 'non-TUI sessions do not install a header')
  assert.equal(logoReads, 0, 'non-TUI sessions never read logo.png')
  assert.equal(versionReads, 0, 'non-TUI sessions never read current-version')

  // Installing a TUI header stays lazy until first render.
  await handlers.get('session_start')({}, makeCtx('tui'))
  const kittyHeader = headerFactory({}, theme)
  assert.equal(logoReads, 0, 'installing header waits until first render to read logo.png')
  assert.equal(versionReads, 0, 'installing header waits until first render to load Pi runtime')

  // First render reads logo.png and current-version once, registers Kitty metadata in host singleton.
  const firstRender = kittyHeader.render(120)
  assert.equal(logoReads, 1, 'first render reads logo.png once')
  assert.equal(versionReads, 1, 'first render reads current-version once')
  assert.equal(firstRender.length, 4, 'renders 4 rows beside 4-row logo')
  assert.match(firstRender[0], /^\x1b_G/, 'row 0 emits Kitty image sequence')

  const firstPlacement = tuiImage.getKittyImagePlacement(firstRender[0])
  assert.ok(firstPlacement, 'host pi-tui singleton tracks Kitty metadata for placement reuse')

  const plainRow1 = stripAnsi(firstRender[1])
  const plainRow2 = stripAnsi(firstRender[2])
  assert.equal(plainRow1, `          dev dev · Pi ${pi.VERSION}`, 'row 1 matches dev identity and Pi version')
  assert.equal(
    plainRow2,
    '          escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · /hotkeys all keys',
    'row 2 renders formatted macOS key hints'
  )
  assert.equal(firstRender[3], '', 'row 3 is empty placeholder beside logo')

  // Exact same-width re-render returns cached array reference.
  assert.equal(kittyHeader.render(120), firstRender, 'same-width re-render returns cached lines')

  // Width resize re-renders text layout without bumping Kitty transmissionGeneration.
  const resized = kittyHeader.render(140)
  assert.notEqual(resized, firstRender, 'width change re-renders lines')
  assert.equal(resized[0], firstRender[0], 'width change reuses exact cached Kitty sequence')
  const resizedPlacement = tuiImage.getKittyImagePlacement(resized[0])
  assert.equal(
    resizedPlacement.transmissionGeneration,
    firstPlacement.transmissionGeneration,
    'width resize keeps Kitty transmissionGeneration stable for a=p placement reuse'
  )
  assert.equal(logoReads, 1, 'subsequent renders never re-read logo.png')

  // invalidate() with unchanged cell dimensions refreshes observable theme output without bumping transmissionGeneration.
  const lightTheme = getThemeByName('light')
  let activeTheme = theme
  const swappableTheme = {
    fg: (color, text) => activeTheme.fg(color, text),
    bold: text => activeTheme.bold(text),
  }
  const themedHeader = headerFactory({}, swappableTheme)
  const themedFirst = themedHeader.render(120)
  const themedFirstPlacement = tuiImage.getKittyImagePlacement(themedFirst[0])
  activeTheme = lightTheme
  const themedResized = themedHeader.render(140)
  assert.equal(themedResized[1], themedFirst[1], 'width resize reuses cached styled text without restyling')
  themedHeader.invalidate()
  const themedAfterInv = themedHeader.render(140)
  assert.notEqual(themedAfterInv[1], themedFirst[1], 'invalidate() picks up observable theme color change')
  assert.equal(
    tuiImage.getKittyImagePlacement(themedAfterInv[0]).transmissionGeneration,
    themedFirstPlacement.transmissionGeneration,
    'same-cell invalidate() keeps Kitty transmissionGeneration stable'
  )

  // invalidate() after a real cell-dimension change re-encodes Kitty image for the new cell aspect.
  tuiImage.setCellDimensions({ widthPx: 10, heightPx: 20 })
  themedHeader.invalidate()
  const afterCellChange = themedHeader.render(140)
  const afterCellPlacement = tuiImage.getKittyImagePlacement(afterCellChange[0])
  assert.notEqual(
    afterCellPlacement.transmissionGeneration,
    themedFirstPlacement.transmissionGeneration,
    'cell dimension change re-renders Kitty image'
  )

  // Reset cell dims back to 9x18 and test exact-fit, narrow, and ultra-narrow widths.
  tuiImage.setCellDimensions({ widthPx: 9, heightPx: 18 })
  kittyHeader.invalidate()

  const exactHintsWidth = tui.visibleWidth(firstRender[2])
  const atExactFit = kittyHeader.render(exactHintsWidth)
  assert.equal(atExactFit[2], firstRender[2], 'exact-fit width skips truncation and preserves full hints')
  assert.equal(tui.visibleWidth(atExactFit[2]), exactHintsWidth)
  const oneShort = kittyHeader.render(exactHintsWidth - 1)
  assert.ok(tui.visibleWidth(oneShort[2]) <= exactHintsWidth - 1, 'one column narrower triggers truncation')

  // Exercise identityWidth exact-fit and -1 boundaries with a long profile (beside logo) and without a profile (ultra-narrow).
  await handlers.get('session_start')(
    {},
    makeCtx('tui', [{ type: 'custom', customType: 'dev/profile', data: { profile: 'performance-profile' } }])
  )
  const longProfileHeader = headerFactory({}, theme)
  const longProfileFull = longProfileHeader.render(120)
  const exactLongIdWidth = tui.visibleWidth(longProfileFull[1])
  assert.equal(
    longProfileHeader.render(exactLongIdWidth)[1],
    longProfileFull[1],
    'exact-fit width preserves full identity row with profile'
  )
  assert.ok(
    tui.visibleWidth(longProfileHeader.render(exactLongIdWidth - 1)[1]) <= exactLongIdWidth - 1,
    'identity row with profile truncates at exact - 1'
  )

  const narrow = kittyHeader.render(50)
  assert.equal(narrow.length, 4, 'narrow width above MIN_TEXT_COLUMNS keeps logo beside truncated text')
  assert.ok(tui.visibleWidth(narrow[2]) <= 50, 'narrow hints line fits within terminal width')

  const ultraNarrow = kittyHeader.render(25)
  assert.equal(ultraNarrow.length, 2, 'ultra-narrow width (< indent + 20) falls back to 2 text rows')
  assert.ok(tui.visibleWidth(ultraNarrow[0]) <= 25 && tui.visibleWidth(ultraNarrow[1]) <= 25)

  // Missing profile omits profile label; exact-fit and -1 boundaries work in ultra-narrow 2-row layout too.
  await handlers.get('session_start')({}, makeCtx('tui', []))
  const noProfileHeader = headerFactory({}, theme)
  const noProfile = noProfileHeader.render(120)
  assert.equal(stripAnsi(noProfile[1]), `          dev · Pi ${pi.VERSION}`, 'missing profile omits profile segment')
  const noProfileTextWidth = tui.visibleWidth(noProfile[1]) - 10
  const noProfileExact = noProfileHeader.render(noProfileTextWidth)
  assert.equal(noProfileExact.length, 2)
  assert.equal(stripAnsi(noProfileExact[0]), `dev · Pi ${pi.VERSION}`, 'exact-fit ultra-narrow preserves full identity row without profile')
  assert.ok(
    tui.visibleWidth(noProfileHeader.render(noProfileTextWidth - 1)[0]) <= noProfileTextWidth - 1,
    'identity row without profile truncates at exact - 1'
  )

  await handlers.get('session_start')(
    {},
    makeCtx('tui', [{ type: 'custom', customType: 'dev/profile', data: { profile: '🥋dev' } }])
  )
  const unicodeHeader = headerFactory({}, theme)
  const unicodeNarrow = unicodeHeader.render(32)
  assert.ok(tui.visibleWidth(unicodeNarrow[1]) <= 32, 'non-ASCII profile truncates safely via truncateToWidth')

  tui.setKeybindings(new KeybindingsManager({ 'app.interrupt': 'alt+x' }))
  unicodeHeader.invalidate()
  const altRender = unicodeHeader.render(120)
  assert.match(stripAnsi(altRender[2]), /^          option\+x interrupt · /, 'alt+ formats as option+ on macOS')
  tui.setKeybindings(KeybindingsManager.create())

  // Verify logo.png is a valid 160x160 RGBA PNG.
  const png = originalReadFileSync(new URL('./assets/logo.png', import.meta.url))
  assert.equal(png.readUInt32BE(16), 160, 'logo.png width is 160px')
  assert.equal(png.readUInt32BE(20), 160, 'logo.png height is 160px')
  assert.equal(png[25], 6, 'logo.png preserves 8-bit RGBA color type (6)')

  console.log('ok - dev-header passes all lazy-load, Kitty placement reuse, resize, theme invalidation, and asset checks')
} finally {
  mock.restoreAll()
  syncBuiltinESMExports()
}
