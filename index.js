// dev-header: replaces Pi's startup banner with the dev logo beside the name, version and key
// hints for dev on macOS + Rex. CommonJS with zero top-level external imports so Pi's jiti
// skips Babel; Pi's managed pi-tui singleton and logo.png are loaded lazily on first TUI render.
'use strict'

const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { join } = require('node:path')

const LOGO_ROWS = 4
const LOGO_GAP = 2
const MIN_TEXT_COLUMNS = 20
// Rose in rose-pine-moon: beside the iris `dev` and apart from the footer's pine, foam and gold.
const PROFILE = 'syntaxNumber'
const HINTS_FIXED_WIDTH = 66 // ' interrupt ·  clear/exit · / commands · ! bash · /hotkeys all keys'
const NON_PRINTABLE_ASCII = /[^\x20-\x7e]/

const nativeRequire = createRequire(__filename)

let runtime
let logo

const loadRuntime = () => {
  if (runtime === undefined) {
    const agentDir =
      process.env.PI_CODING_AGENT_DIR || join(process.env.HOME || '', '.pi', 'agent')
    const version = readFileSync(join(agentDir, 'install', 'current-version'), 'utf8').trim()
    const tui = nativeRequire(
      join(agentDir, 'install', 'releases', version, 'node_modules', '@earendil-works', 'pi-tui', 'dist', 'index.js')
    )
    runtime = {
      version,
      allocateImageId: tui.allocateImageId,
      getCellDimensions: tui.getCellDimensions,
      getKeybindings: tui.getKeybindings,
      renderImage: tui.renderImage,
      truncateToWidth: tui.truncateToWidth,
    }
  }
  return runtime
}

const loadLogo = () => {
  if (logo === undefined) {
    const buffer = readFileSync(join(__dirname, 'assets', 'logo.png'))
    logo = {
      base64: buffer.toString('base64'),
      size: {
        widthPx: buffer.readUInt32BE(16),
        heightPx: buffer.readUInt32BE(20),
      },
    }
  }
  return logo
}

const formatMacKey = key => key.replace(/(^|[+/])alt(?=[+/]|$)/gi, '$1option')

const devProfile = ctx => {
  const entries = ctx.sessionManager.getEntries()
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry.type === 'custom' && entry.customType === 'dev/profile') {
      const data = entry.data
      return typeof data === 'object' && data !== null && typeof data.profile === 'string'
        ? data.profile
        : undefined
    }
  }
  return undefined
}

const buildText = (theme, profile, rt) => {
  const dim = text => theme.fg('dim', text)
  const muted = text => theme.fg('muted', text)
  const identity =
    theme.bold(theme.fg('accent', 'dev')) +
    (profile === undefined ? '' : theme.fg(PROFILE, ` ${profile}`)) +
    dim(` · Pi ${rt.version}`)
  const identityWidth =
    profile === undefined
      ? 9 + rt.version.length
      : NON_PRINTABLE_ASCII.test(profile)
        ? Infinity
        : 10 + profile.length + rt.version.length

  const kb = rt.getKeybindings()
  const interrupt = formatMacKey(kb.getKeys('app.interrupt').join('/'))
  const clearExit = `${formatMacKey(kb.getKeys('app.clear').join('/'))}/${formatMacKey(kb.getKeys('app.exit').join('/'))}`
  const hints =
    dim(interrupt) +
    muted(' interrupt · ') +
    dim(clearExit) +
    muted(' clear/exit · ') +
    dim('/') +
    muted(' commands · ') +
    dim('!') +
    muted(' bash · ') +
    dim('/hotkeys') +
    muted(' all keys')
  const hintsWidth =
    NON_PRINTABLE_ASCII.test(interrupt) || NON_PRINTABLE_ASCII.test(clearExit)
      ? Infinity
      : HINTS_FIXED_WIDTH + interrupt.length + clearExit.length

  return {
    line0: identity,
    line1: hints,
    width0: identityWidth,
    width1: hintsWidth,
  }
}

const fitLine = (line, lineWidth, avail, pad, rt) =>
  avail >= lineWidth ? pad + line : pad + rt.truncateToWidth(line, avail)

const header = (theme, profile) => {
  let imageId
  let imageCache
  let textCache
  let cached

  const render = width => {
    const rt = loadRuntime()
    if (textCache === undefined) textCache = buildText(theme, profile, rt)

    const cell = rt.getCellDimensions()
    if (
      imageCache === undefined ||
      imageCache.widthPx !== cell.widthPx ||
      imageCache.heightPx !== cell.heightPx
    ) {
      if (imageId === undefined) imageId = rt.allocateImageId()
      const asset = loadLogo()
      const image = rt.renderImage(asset.base64, asset.size, {
        maxHeightCells: LOGO_ROWS,
        maxWidthCells: LOGO_ROWS * 2,
        moveCursor: false,
        imageId,
      })
      const indent = image.columns + LOGO_GAP
      const top = Math.max(1, (image.rows - 2) >> 1)
      imageCache = {
        widthPx: cell.widthPx,
        heightPx: cell.heightPx,
        sequence: image.sequence,
        indent,
        pad: ' '.repeat(indent),
        top,
        totalRows: Math.max(image.rows, top + 2),
      }
    }

    const avail = width - imageCache.indent
    if (avail < MIN_TEXT_COLUMNS) {
      return [
        fitLine(textCache.line0, textCache.width0, width, '', rt),
        fitLine(textCache.line1, textCache.width1, width, '', rt),
      ]
    }

    const rowA = fitLine(textCache.line0, textCache.width0, avail, imageCache.pad, rt)
    const rowB = fitLine(textCache.line1, textCache.width1, avail, imageCache.pad, rt)
    if (imageCache.totalRows === 4 && imageCache.top === 1) {
      return [imageCache.sequence, rowA, rowB, '']
    }
    const rows = new Array(imageCache.totalRows).fill('')
    rows[0] = imageCache.sequence
    rows[imageCache.top] = rowA
    rows[imageCache.top + 1] = rowB
    return rows
  }

  return {
    render: width => {
      if (cached === undefined || cached.width !== width) cached = { width, lines: render(width) }
      return cached.lines
    },
    invalidate: () => {
      cached = undefined
      textCache = undefined
    },
  }
}

module.exports = function (pi) {
  pi.on('session_start', (_event, ctx) => {
    if (ctx.mode !== 'tui') return
    const profile = devProfile(ctx)
    ctx.ui.setHeader((_tui, theme) => header(theme, profile))
  })
}
