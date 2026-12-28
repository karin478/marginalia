import { createCanvas } from '@napi-rs/canvas'
import { writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
export function drawIcon() {
  mkdirSync('out/Page.iconset', { recursive: true })
  for (const base of [16, 32, 128, 256, 512])
    for (const scale of [1, 2]) {
      const n = base * scale
      const c = createCanvas(n, n)
      const g = c.getContext('2d')
      g.scale(n / 1024, n / 1024)
      const tile = g.createLinearGradient(128, 86, 826, 932)
      tile.addColorStop(0, '#4b8eea')
      tile.addColorStop(0.54, '#225bbe')
      tile.addColorStop(1, '#122f71')
      g.beginPath()
      g.roundRect(92, 92, 840, 840, 196)
      g.shadowColor = '#07132a50'
      g.shadowOffsetY = (14 * n) / 1024
      g.shadowBlur = (32 * n) / 1024
      g.fillStyle = tile
      g.fill()
      g.shadowColor = 'transparent'
      g.strokeStyle = '#ffffff44'
      g.lineWidth = 3
      g.stroke()
      g.fillStyle = '#c4d7f6'
      g.beginPath()
      g.moveTo(198, 318)
      g.quadraticCurveTo(337, 294, 493, 392)
      g.lineTo(493, 789)
      g.quadraticCurveTo(354, 692, 198, 710)
      g.closePath()
      g.fill()
      g.fillStyle = '#f5f8ff'
      g.beginPath()
      g.moveTo(221, 270)
      g.bezierCurveTo(325, 250, 421, 293, 493, 343)
      g.lineTo(493, 740)
      g.quadraticCurveTo(346, 633, 221, 672)
      g.closePath()
      g.fill()
      g.fillStyle = '#c4d7f6'
      g.beginPath()
      g.moveTo(826, 318)
      g.quadraticCurveTo(687, 294, 531, 392)
      g.lineTo(531, 789)
      g.quadraticCurveTo(670, 692, 826, 710)
      g.closePath()
      g.fill()
      g.fillStyle = '#ffffff'
      g.beginPath()
      g.moveTo(803, 270)
      g.bezierCurveTo(699, 250, 603, 293, 531, 343)
      g.lineTo(531, 740)
      g.quadraticCurveTo(678, 633, 803, 672)
      g.closePath()
      g.fill()
      g.fillStyle = '#f4b442'
      g.beginPath()
      g.moveTo(631, 228)
      g.lineTo(746, 201)
      g.lineTo(746, 520)
      g.lineTo(689, 479)
      g.lineTo(631, 551)
      g.closePath()
      g.fill()
      const bytes = c.toBuffer('image/png')
      writeFileSync('out/Page.iconset/icon_' + base + 'x' + base + (scale === 2 ? '@2x' : '') + '.png', bytes)
    }
  execFileSync('iconutil', ['-c', 'icns', 'out/Page.iconset', '-o', 'out/Page.icns'])
}
