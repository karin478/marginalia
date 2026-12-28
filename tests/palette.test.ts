import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { themeIds, isNight } from '../src/core/types'

test('all fixed palettes have legible prose, muted captions, emphasis and primary actions', () => {
  const dom = new JSDOM(
    '<style>' + readFileSync('src/ui/style.css', 'utf8') + '</style><div class="application"></div>',
  )
  const el = dom.window.document.querySelector('.application')!
  for (const name of themeIds.filter((x) => x !== 'auto')) {
    el.setAttribute('data-theme', name)
    el.toggleAttribute('data-night', isNight(name))
    const style = dom.window.getComputedStyle(el)
    const l = (k: string) => {
      let hex = style
        .getPropertyValue('--' + k)
        .trim()
        .slice(1)
      if (hex.length === 3)
        hex = Array.from(hex)
          .map((x) => x + x)
          .join('')
      assert.match(hex, /^[a-f0-9]{6}$/iu)
      return hex.match(/../gu)!.reduce((sum, c, i) => {
        const v = parseInt(c, 16) / 255
        return sum + (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]
      }, 0.05)
    }
    for (const [a, b] of [
      ['body', 'paper'],
      ['ink', 'card'],
      ['accent', 'tint'],
      ['muted', 'panel'],
      ['solid', 'bright'],
    ]) {
      const ratio = l(a) / l(b)
      assert.ok(Math.max(ratio, 1 / ratio) >= 4.5, [name, a, b].join(' · '))
    }
  }
  dom.window.close()
})

test('neutral default bases and the Agent learning view have consistent release metadata', () => {
  const dom = new JSDOM(
    '<style>' + readFileSync('src/ui/style.css', 'utf8') + '</style><div class="application"></div>',
  )
  const el = dom.window.document.querySelector('.application')!
  for (const name of ['light', 'dark']) {
    el.setAttribute('data-theme', name)
    el.toggleAttribute('data-night', name === 'dark')
    const s = dom.window.getComputedStyle(el)
    assert.equal(s.getPropertyValue('--paper').trim().toLowerCase(), name === 'dark' ? '#181818' : '#ffffff')
  }
  dom.window.close()
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  assert.equal(pkg.version, lock.version)
  assert.equal(pkg.version, lock.packages[''].version)
  assert.ok(Number(pkg.version.split('.')[0]) > 0 || Number(pkg.version.split('.')[1]) >= 19)
})

test('learning text and actions remain legible for every accent on both neutral bases', () => {
  const css = ['style.css', 'learning.css']
    .map((f) => readFileSync('src/ui/' + f, 'utf8').replace(/^@import.*$/gm, ''))
    .join('\n')
  const dom = new JSDOM('<style>' + css + '</style><div class="application"></div>')
  const el = dom.window.document.querySelector('.application')!
  for (const name of ['light', 'dark'])
    for (const accent of ['blue', 'violet', 'clay', 'slate']) {
      el.setAttribute('data-theme', name)
      el.toggleAttribute('data-night', name === 'dark')
      el.setAttribute('data-learn-accent', accent)
      const style = dom.window.getComputedStyle(el)
      const luminance = (key: string) => {
        const hex = style
          .getPropertyValue('--' + key)
          .trim()
          .replace('#', '')
        assert.match(hex, /^[a-f0-9]{6}$/iu)
        return hex.match(/../gu)!.reduce((sum, c, i) => {
          const v = parseInt(c, 16) / 255
          return sum + (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]
        }, 0.05)
      }
      for (const [a, b] of [
        ['accent', 'soft-key'],
        ['accent', 'select'],
        ['muted', 'panel'],
        ['solid', 'bright'],
        ['body', 'paper'],
      ]) {
        const contrast = luminance(a) / luminance(b)
        assert.ok(Math.max(contrast, 1 / contrast) >= 4.5, [name, accent, a, b].join(' · '))
      }
    }
  dom.window.close()
})
test('white and charcoal swatches match the actual paper and neutral toast', () => {
  const raw = readFileSync('src/ui/style.css', 'utf8')
  for (const [name, color] of [
    ['light', 'ffffff'],
    ['dark', '181818'],
  ]) {
    assert.match(raw, new RegExp('swatch-' + name + '\\s*\\{\\s*background:\\s*#' + color, 'iu'))
  }
  assert.ok(!raw.includes('background: #203938'))
})

test('the macOS book glyph uses the same cool palette as the shelf', () => {
  const palette = readFileSync('tools/icon.mjs', 'utf8')
  const stops = [...palette.matchAll(/tile\.addColorStop\([^,]+, '(#[a-f0-9]{6})'/g)].map((m) => m[1])
  assert.equal(stops.length, 3)
  for (const color of stops) {
    const [r, g, b] = color
      .slice(1)
      .match(/../g)!
      .map((hex) => parseInt(hex, 16))
    assert.ok(b > g && b > r && b - g >= 15, color)
  }
})

test('default sidebars use calm ink, distinct action and annotation tokens in both modes', () => {
  const dom = new JSDOM(
    '<style>' + readFileSync('src/ui/style.css', 'utf8') + '</style><div class="application"></div>',
  )
  const el = dom.window.document.querySelector('.application')!
  for (const name of ['light', 'dark']) {
    el.setAttribute('data-theme', name)
    el.toggleAttribute('data-night', name === 'dark')
    const s = dom.window.getComputedStyle(el)
    const color = (k: string) =>
      s
        .getPropertyValue('--' + k)
        .trim()
        .toLowerCase()
    assert.match(color('mark-ink'), /^#[a-f0-9]{6}$/)
    assert.notEqual(color('mark-ink'), color('accent'))
    assert.notEqual(color('panel'), color('paper'))
    assert.notEqual(color('mark-fill'), color('select'))
  }
  dom.window.close()
})
