import { existsSync } from 'node:fs'
import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas'

export type VoteType = 'voor' | 'tegen' | 'onthouden'
export type MotieResult = 'aangenomen' | 'verworpen' | 'ingetrokken'

export interface Voter {
  name: string
  vote: VoteType
}

export interface MotieImageOptions {
  title: string
  proposer?: string
  date?: Date | string
  voters: Voter[]
  /** Explicit result label; if omitted, computed from votes */
  result?: MotieResult
}

export interface MotieImageResult {
  buffer: Buffer
  contentType: 'image/png'
}

const FONT_STACK =
  '"FreeSans", "Segoe UI", system-ui, -apple-system, Roboto, Ubuntu, Cantarell, "Noto Sans", "Helvetica Neue", Arial, sans-serif'

const COLORS = {
  bgTop: '#1a1918',
  bgBottom: '#101012',
  rail: '#5e5d5b',
  panelBg: '#5c6064',
  panelShadow: 'rgba(0, 0, 0, 0.35)',
  textPrimary: '#ffffff',
  textMuted: '#d0d4d8',
  voor: '#66f268',
  tegen: '#eb6b60',
  onthouden: '#c5cbd1',
  badgeGlyphDark: '#1f2326',
  white: '#ffffff',
} as const

// Logical layout dimensions in CSS pixels (rendered at 2x scale for crisp vector icons and text).
const LAYOUT = {
  scale: 2,
  width: 780,
  topPadding: 28,
  railX: 118,
  statusBadgeRadius: 12,
  headerLeft: 178,
  headerRightPadding: 94,
  kebabXOffset: 64,
  titleFontSize: 22,
  titleLineHeight: 31,
  titleToResultGap: 20,
  resultFontSize: 17,
  resultLineHeight: 22,
  resultChevronGap: 18,
  resultChevronRadius: 9,
  resultToPanelGap: 22,
  panelMarginX: 20,
  panelMarginBottom: 20,
  panelRadius: 5,
  panelTopPadding: 38,
  panelBottomPadding: 36,
  panelInfoOffset: 24,
  panelInfoRadius: 10.5,
  gridLeft: 96,
  gridRightPadding: 68,
  gridColGap: 22,
  gridRowHeight: 32,
  voterFontSize: 17,
  voterBadgeRadius: 10.5,
  voterBadgeTextGap: 12,
  maxColumns: 4,
  minColumns: 2,
} as const

// On Alpine Docker images, apk installs ttf-freefont under /usr/share/fonts/freefont.
// Load it explicitly when present so rendering is deterministic without failing on Windows/macOS.
const SYSTEM_FONT_DIRS = ['/usr/share/fonts/freefont', '/usr/share/fonts/truetype/freefont']
for (const dir of SYSTEM_FONT_DIRS) {
  if (existsSync(dir)) {
    GlobalFonts.loadFontsFromDir(dir)
  }
}

/**
 * Generate a Tweede Kamer / Debat Direct style "Motie" voting card summarizing poll results.
 */
export async function generateMotieImage(opts: MotieImageOptions): Promise<MotieImageResult> {
  const groups = groupVotes(opts.voters)
  const resolvedResult: MotieResult = opts.result ?? computeResult(groups)
  const orderedVoters = orderVotersForGrid(groups)

  const fullTitle = formatTitle(opts.title, opts.proposer)
  const titleFont = `700 ${LAYOUT.titleFontSize}px ${FONT_STACK}`
  const resultFont = `500 ${LAYOUT.resultFontSize}px ${FONT_STACK}`
  const voterFont = `500 ${LAYOUT.voterFontSize}px ${FONT_STACK}`

  // Measure text first on a scratch context so canvas height fits any title length and voter count.
  const measureCtx = createCanvas(1, 1).getContext('2d')

  const titleMaxWidth = LAYOUT.width - LAYOUT.headerLeft - LAYOUT.headerRightPadding
  measureCtx.font = titleFont
  const titleLines = wrapTextLines(measureCtx, fullTitle, titleMaxWidth)

  const gridWidth = LAYOUT.width - LAYOUT.gridLeft - LAYOUT.gridRightPadding
  measureCtx.font = voterFont
  const columns = chooseColumnCount(measureCtx, orderedVoters, gridWidth)
  const colWidth = (gridWidth - LAYOUT.gridColGap * (columns - 1)) / columns
  const voterNameMaxWidth = colWidth - LAYOUT.voterBadgeRadius * 2 - LAYOUT.voterBadgeTextGap

  const titleBlockHeight = titleLines.length * LAYOUT.titleLineHeight
  const resultCenterY =
    LAYOUT.topPadding + titleBlockHeight + LAYOUT.titleToResultGap + LAYOUT.resultLineHeight / 2
  const panelY = Math.round(resultCenterY + LAYOUT.resultLineHeight / 2 + LAYOUT.resultToPanelGap)

  const rowCount = orderedVoters.length > 0 ? Math.ceil(orderedVoters.length / columns) : 1
  const panelContentHeight = rowCount * LAYOUT.gridRowHeight
  const panelHeight = LAYOUT.panelTopPadding + panelContentHeight + LAYOUT.panelBottomPadding
  const height = panelY + panelHeight + LAYOUT.panelMarginBottom

  const canvas = createCanvas(LAYOUT.width * LAYOUT.scale, height * LAYOUT.scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(LAYOUT.scale, LAYOUT.scale)

  // 1. Dark backdrop
  drawBackground(ctx, LAYOUT.width, height)

  // 2. Vertical timeline rail (drawn behind status icon and votes panel)
  ctx.fillStyle = COLORS.rail
  ctx.fillRect(LAYOUT.railX - 0.75, 0, 1.5, height)

  // 3. Header: status badge, wrapped title, kebab icon, and result row
  const firstLineCenterY = LAYOUT.topPadding + LAYOUT.titleLineHeight / 2
  drawResultBadge(ctx, LAYOUT.railX, firstLineCenterY, LAYOUT.statusBadgeRadius, resolvedResult)

  ctx.font = titleFont
  ctx.fillStyle = COLORS.textPrimary
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  const titleCapOffset = measureCapHalfHeight(ctx)
  for (let i = 0; i < titleLines.length; i++) {
    const lineY = firstLineCenterY + i * LAYOUT.titleLineHeight + titleCapOffset
    ctx.fillText(titleLines[i], LAYOUT.headerLeft, lineY)
  }

  drawKebabIcon(ctx, LAYOUT.width - LAYOUT.kebabXOffset, firstLineCenterY)

  const resultLabel = resolvedResult.toUpperCase()
  const resultColor = getResultColor(resolvedResult)
  ctx.save()
  ctx.font = resultFont
  ctx.fillStyle = resultColor
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.letterSpacing = '0.8px'
  const resultCapOffset = measureCapHalfHeight(ctx)
  ctx.fillText(resultLabel, LAYOUT.headerLeft, resultCenterY + resultCapOffset)
  const resultTextWidth = ctx.measureText(resultLabel).width
  ctx.restore()

  drawChevronUpBadge(
    ctx,
    LAYOUT.headerLeft + resultTextWidth + LAYOUT.resultChevronGap,
    resultCenterY,
    LAYOUT.resultChevronRadius,
  )

  // 4. Gray votes panel
  const panelX = LAYOUT.panelMarginX
  const panelWidth = LAYOUT.width - LAYOUT.panelMarginX * 2
  drawVotesPanel(ctx, panelX, panelY, panelWidth, panelHeight)

  drawInfoBadge(
    ctx,
    panelX + panelWidth - LAYOUT.panelInfoOffset,
    panelY + LAYOUT.panelInfoOffset,
    LAYOUT.panelInfoRadius,
  )

  // 5. Voters grid (or empty-state message)
  if (orderedVoters.length === 0) {
    ctx.font = voterFont
    ctx.fillStyle = COLORS.textMuted
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'center'
    const emptyY = panelY + panelHeight / 2 + measureCapHalfHeight(ctx)
    ctx.fillText('Geen stemmen uitgebracht', panelX + panelWidth / 2, emptyY)
  } else {
    ctx.font = voterFont
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    const voterCapOffset = measureCapHalfHeight(ctx)

    const gridStartY = panelY + LAYOUT.panelTopPadding + LAYOUT.gridRowHeight / 2

    for (let index = 0; index < orderedVoters.length; index++) {
      const voter = orderedVoters[index]
      const col = index % columns
      const row = Math.floor(index / columns)

      const cellLeft = LAYOUT.gridLeft + col * (colWidth + LAYOUT.gridColGap)
      const rowCenterY = gridStartY + row * LAYOUT.gridRowHeight
      const badgeCenterX = cellLeft + LAYOUT.voterBadgeRadius
      const nameX = cellLeft + LAYOUT.voterBadgeRadius * 2 + LAYOUT.voterBadgeTextGap

      drawVoteBadge(ctx, badgeCenterX, rowCenterY, LAYOUT.voterBadgeRadius, voter.vote)

      ctx.fillStyle = COLORS.textPrimary
      const displayName = truncateWithEllipsis(ctx, voter.name, voterNameMaxWidth)
      ctx.fillText(displayName, nameX, rowCenterY + voterCapOffset)
    }
  }

  const buffer = canvas.toBuffer('image/png')
  return { buffer, contentType: 'image/png' }
}

function formatTitle(title: string, proposer?: string): string {
  const trimmedTitle = title.trim()
  if (!proposer) {
    return `de motie: ${trimmedTitle}`
  }

  // Match Tweede Kamer phrasing ("de motie-Beckerman over ...") when the title starts with "over "
  if (/^over\s/i.test(trimmedTitle)) {
    return `de motie-${proposer} ${trimmedTitle}`
  }
  return `de motie-${proposer}: ${trimmedTitle}`
}

function groupVotes(voters: Voter[]) {
  const voor: Voter[] = []
  const tegen: Voter[] = []
  const onthouden: Voter[] = []

  for (const voter of voters) {
    if (voter.vote === 'voor') {
      voor.push(voter)
    } else if (voter.vote === 'tegen') {
      tegen.push(voter)
    } else {
      onthouden.push(voter)
    }
  }

  return { voor, tegen, onthouden }
}

function compareVoterNames(a: Voter, b: Voter): number {
  return a.name.localeCompare(b.name, 'nl-NL', { sensitivity: 'base' })
}

/**
 * Matches Debat Direct ordering: all VOOR voters first, followed by TEGEN, then ONTHOUDEN,
 * sorted alphabetically within each group so the grid reads green-to-red cleanly.
 */
function orderVotersForGrid(groups: ReturnType<typeof groupVotes>): Voter[] {
  return [
    ...[...groups.voor].sort(compareVoterNames),
    ...[...groups.tegen].sort(compareVoterNames),
    ...[...groups.onthouden].sort(compareVoterNames),
  ]
}

function computeResult(groups: ReturnType<typeof groupVotes>): 'aangenomen' | 'verworpen' {
  return groups.voor.length > groups.tegen.length ? 'aangenomen' : 'verworpen'
}

function getResultColor(result: MotieResult): string {
  switch (result) {
    case 'aangenomen':
      return COLORS.voor
    case 'verworpen':
      return COLORS.tegen
    case 'ingetrokken':
      return COLORS.onthouden
  }
}

/**
 * Picks up to 4 columns (matching the Tweede Kamer card), stepping down to 3 or 2 columns
 * when longer Discord display names need more horizontal room.
 */
function chooseColumnCount(ctx: SKRSContext2D, voters: Voter[], gridWidth: number): number {
  if (voters.length === 0) {
    return LAYOUT.minColumns
  }

  let widestName = 0
  for (const voter of voters) {
    const nameWidth = ctx.measureText(voter.name).width
    if (nameWidth > widestName) {
      widestName = nameWidth
    }
  }

  const badgeAndGap = LAYOUT.voterBadgeRadius * 2 + LAYOUT.voterBadgeTextGap
  const maxAllowedCols = Math.min(LAYOUT.maxColumns, Math.max(LAYOUT.minColumns, voters.length))

  for (let cols = maxAllowedCols; cols >= LAYOUT.minColumns; cols--) {
    const colWidth = (gridWidth - LAYOUT.gridColGap * (cols - 1)) / cols
    const availableTextWidth = colWidth - badgeAndGap
    if (widestName <= availableTextWidth) {
      return cols
    }
  }

  return LAYOUT.minColumns
}

/**
 * Wraps text into lines within maxWidth, preserving explicit newlines and breaking
 * overly long single tokens so text never overflows the canvas edge.
 */
function wrapTextLines(ctx: SKRSContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split(/\r?\n/)
  const lines: string[] = []

  for (const paragraph of paragraphs) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean)
    if (words.length === 0) {
      continue
    }

    let currentLine = ''

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word

      if (ctx.measureText(candidate).width <= maxWidth) {
        currentLine = candidate
        continue
      }

      if (currentLine) {
        lines.push(currentLine)
        currentLine = ''
      }

      if (ctx.measureText(word).width <= maxWidth) {
        currentLine = word
      } else {
        const brokenChunks = breakLongToken(ctx, word, maxWidth)
        for (let i = 0; i < brokenChunks.length - 1; i++) {
          lines.push(brokenChunks[i])
        }
        currentLine = brokenChunks[brokenChunks.length - 1]
      }
    }

    if (currentLine) {
      lines.push(currentLine)
    }
  }

  return lines.length > 0 ? lines : ['']
}

function breakLongToken(ctx: SKRSContext2D, token: string, maxWidth: number): string[] {
  const chunks: string[] = []
  let chunk = ''

  for (const char of Array.from(token)) {
    const candidate = chunk + char
    if (chunk && ctx.measureText(candidate).width > maxWidth) {
      chunks.push(chunk)
      chunk = char
    } else {
      chunk = candidate
    }
  }

  if (chunk) {
    chunks.push(chunk)
  }

  return chunks
}

function truncateWithEllipsis(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) {
    return text
  }

  const ellipsis = '…'
  const chars = Array.from(text)
  let truncated = ''

  for (const char of chars) {
    const candidate = truncated + char + ellipsis
    if (ctx.measureText(candidate).width > maxWidth) {
      break
    }
    truncated += char
  }

  return truncated ? `${truncated}${ellipsis}` : ellipsis
}

/**
 * Returns half of the current font's uppercase cap height so alphabetic-baseline text
 * aligns optically dead-center against circular badges, regardless of descenders.
 */
function measureCapHalfHeight(ctx: SKRSContext2D): number {
  const metrics = ctx.measureText('H')
  return (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
}

function drawBackground(ctx: SKRSContext2D, width: number, height: number): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, height)
  gradient.addColorStop(0, COLORS.bgTop)
  gradient.addColorStop(1, COLORS.bgBottom)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, width, height)
}

function drawVotesPanel(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  ctx.save()
  ctx.shadowColor = COLORS.panelShadow
  ctx.shadowBlur = 12
  ctx.shadowOffsetY = 2
  drawRoundRectPath(ctx, x, y, width, height, LAYOUT.panelRadius)
  ctx.fillStyle = COLORS.panelBg
  ctx.fill()
  ctx.restore()
}

function drawResultBadge(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  radius: number,
  result: MotieResult,
): void {
  if (result === 'aangenomen') {
    drawCheckCircle(ctx, cx, cy, radius, COLORS.voor)
  } else if (result === 'verworpen') {
    drawCrossCircle(ctx, cx, cy, radius, COLORS.tegen)
  } else {
    drawDashCircle(ctx, cx, cy, radius, COLORS.onthouden)
  }
}

function drawVoteBadge(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  radius: number,
  vote: VoteType,
): void {
  if (vote === 'voor') {
    drawCheckCircle(ctx, cx, cy, radius, COLORS.voor)
  } else if (vote === 'tegen') {
    drawCrossCircle(ctx, cx, cy, radius, COLORS.tegen)
  } else {
    drawDashCircle(ctx, cx, cy, radius, COLORS.onthouden)
  }
}

function drawCheckCircle(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  r: number,
  fillColor: string,
): void {
  ctx.save()

  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = fillColor
  ctx.fill()

  ctx.beginPath()
  ctx.moveTo(cx - r * 0.42, cy + r * 0.04)
  ctx.lineTo(cx - r * 0.1, cy + r * 0.36)
  ctx.lineTo(cx + r * 0.44, cy - r * 0.3)
  ctx.strokeStyle = COLORS.badgeGlyphDark
  ctx.lineWidth = Math.max(1.6, r * 0.16)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke()

  ctx.restore()
}

function drawCrossCircle(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  r: number,
  fillColor: string,
): void {
  ctx.save()

  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = fillColor
  ctx.fill()

  const arm = r * 0.33
  ctx.beginPath()
  ctx.moveTo(cx - arm, cy - arm)
  ctx.lineTo(cx + arm, cy + arm)
  ctx.moveTo(cx + arm, cy - arm)
  ctx.lineTo(cx - arm, cy + arm)
  ctx.strokeStyle = COLORS.badgeGlyphDark
  ctx.lineWidth = Math.max(1.6, r * 0.16)
  ctx.lineCap = 'round'
  ctx.stroke()

  ctx.restore()
}

function drawDashCircle(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  r: number,
  fillColor: string,
): void {
  ctx.save()

  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = fillColor
  ctx.fill()

  const arm = r * 0.4
  ctx.beginPath()
  ctx.moveTo(cx - arm, cy)
  ctx.lineTo(cx + arm, cy)
  ctx.strokeStyle = COLORS.badgeGlyphDark
  ctx.lineWidth = Math.max(1.8, r * 0.19)
  ctx.lineCap = 'round'
  ctx.stroke()

  ctx.restore()
}

function drawChevronUpBadge(ctx: SKRSContext2D, cx: number, cy: number, r: number): void {
  ctx.save()

  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = COLORS.white
  ctx.fill()

  ctx.beginPath()
  ctx.moveTo(cx - r * 0.42, cy + r * 0.16)
  ctx.lineTo(cx, cy - r * 0.24)
  ctx.lineTo(cx + r * 0.42, cy + r * 0.16)
  ctx.strokeStyle = COLORS.badgeGlyphDark
  ctx.lineWidth = 2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke()

  ctx.restore()
}

function drawInfoBadge(ctx: SKRSContext2D, cx: number, cy: number, r: number): void {
  ctx.save()

  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = COLORS.white
  ctx.fill()

  // Draw the "i" dot and stem as shapes so it renders identically across all system fonts.
  ctx.fillStyle = COLORS.panelBg
  ctx.beginPath()
  ctx.arc(cx, cy - r * 0.36, r * 0.14, 0, Math.PI * 2)
  ctx.fill()

  const stemWidth = r * 0.24
  const stemHeight = r * 0.56
  ctx.fillRect(cx - stemWidth / 2, cy - r * 0.06, stemWidth, stemHeight)

  ctx.restore()
}

function drawKebabIcon(ctx: SKRSContext2D, cx: number, cy: number): void {
  ctx.save()
  ctx.fillStyle = COLORS.white
  const dotRadius = 2.2
  const spacing = 7

  for (const offset of [-spacing, 0, spacing]) {
    ctx.beginPath()
    ctx.arc(cx, cy + offset, dotRadius, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.restore()
}

function drawRoundRectPath(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + width, y, x + width, y + height, radius)
  ctx.arcTo(x + width, y + height, x, y + height, radius)
  ctx.arcTo(x, y + height, x, y, radius)
  ctx.arcTo(x, y, x + width, y, radius)
  ctx.closePath()
}
