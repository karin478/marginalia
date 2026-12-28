import { clamp } from './types'
export type Side = 'chat' | 'notes' | 'both' | ''
export type DockPrefs = {
  width: number
  dualWidth?: number
  ratio: number
  stackRatio: number
  zoom: number
  notesZoom: number
  chatSize: number
  notesSize: number
  chatFont: 'sans' | 'serif'
  notesFont: 'sans' | 'serif'
  chatLeading: number
  notesLeading: number
  split: boolean
}
const numeric = (v: unknown, backup: number) => (typeof v === 'number' && Number.isFinite(v) ? v : backup)
export function dockPreferences(s: Record<string, unknown>): DockPrefs {
  const v = s.dock && typeof s.dock === 'object' ? (s.dock as Partial<DockPrefs>) : {}
  const zoom = (n: unknown, fallback = 100) => clamp(Math.round(numeric(n, fallback) / 10) * 10, 80, 250)
  const font = (n: unknown) => clamp(Math.round(numeric(n, 16)), 12, 36)
  const leading = (n: unknown) => clamp(numeric(n, 1.8), 1.3, 2.4)
  return {
    width: Math.max(308, numeric(v.width, numeric(s.panelWidth, 372))),
    dualWidth:
      typeof v.dualWidth === 'number' && Number.isFinite(v.dualWidth)
        ? Math.max(308, v.dualWidth)
        : undefined,
    ratio: clamp(numeric(v.ratio, 0.52), 0.12, 0.88),
    stackRatio: clamp(numeric(v.stackRatio, 0.65), 0.2, 0.86),
    zoom: zoom(v.zoom),
    notesZoom: zoom(v.notesZoom, zoom(v.zoom)),
    chatSize: font(v.chatSize),
    notesSize: font(v.notesSize),
    chatFont: v.chatFont === 'serif' ? 'serif' : 'sans',
    notesFont: v.notesFont === 'serif' ? 'serif' : 'sans',
    chatLeading: leading(v.chatLeading),
    notesLeading: leading(v.notesLeading),
    split: v.split === true,
  }
}
// Compute the split in physical CSS pixels before each pane applies its own zoom.
// At the edge, the panel overlays the last bit of the book rather than
// forcing the reading engine to lay out paragraphs at nearly zero width.
export function dockLayout(
  w: number,
  h: number,
  p: DockPrefs,
  dual: boolean,
  maximized: boolean,
  notesOnly = false,
) {
  const chatScale = p.zoom / 100
  const notesScale = p.notesZoom / 100
  const scale = dual ? Math.max(chatScale, notesScale) : notesOnly ? notesScale : chatScale
  const compactSplit = dual && w < 1070
  const min = compactSplit ? 308 : Math.max(308, Math.ceil(302 * scale) + 2)
  const chatMin = Math.ceil(302 * chatScale)
  const notesMin = Math.ceil(302 * notesScale)
  const two = chatMin + notesMin + 10
  const stackedWidth = Math.min(w - 300, Math.round(w * 0.45))
  const defaultDual =
    w >= two + 314
      ? clamp(Math.max(p.width, Math.round(w * 0.56)), Math.max(two, 704), w - 315)
      : stackedWidth
  const normalWidth = p.width === 372 ? Math.min(p.width, Math.round(w * 0.4)) : p.width
  const preferred = dual ? (p.dualWidth ?? defaultDual) : normalWidth
  // A width from a larger display stays in preferences. Restore it when the window grows.
  const fit =
    preferred >= w ? Math.min(w - 300, dual ? defaultDual : Math.max(min, Math.round(w * 0.46))) : preferred
  const normal = clamp(Math.round(fit), min, compactSplit ? stackedWidth : w)
  const width = maximized ? w : normal
  const reserve = Math.min(normal, w - 300)
  const stacked = dual && width < two
  const span = Math.max(0, (stacked ? h - 104 : width - 1) - 7)
  const minSecond = stacked ? Math.min(Math.round(132 * notesScale), Math.floor(span * 0.29)) : notesMin
  const minFirst = stacked ? Math.min(Math.round(296 * chatScale), Math.floor(span * 0.66)) : chatMin
  const first = clamp(Math.round(span * (stacked ? p.stackRatio : p.ratio)), minFirst, span - minSecond)
  return { width, normal, reserve, scale, stacked, first, span, min, minFirst, minSecond }
}
