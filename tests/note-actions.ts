import { expect, type Locator } from '@playwright/test'
// CodeMirror virtualizes long documents. Copy through a synthetic DataTransfer
// to check the whole Markdown, including off-screen lines, without touching
// the system clipboard or reaching into editor internals.
export async function sourceText(pad: Locator) {
  await pad.focus()
  await pad.press('Meta+a')
  return pad.evaluate((el) => {
    const data = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
    return data.getData('text/plain')
  })
}
export async function assertNote(pad: Locator, expected: string | RegExp, options?: { timeout: number }) {
  const check = expect.poll(() => sourceText(pad), options)
  if (typeof expected === 'string') await check.toBe(expected)
  else await check.toMatch(expected)
}
export async function pasteNote(pad: Locator, value: string) {
  await pad.focus()
  await pad.press('Meta+a')
  if (!value) {
    await pad.press('Backspace')
    return
  }
  await pad.evaluate((el, text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
  }, value)
}
export async function moveCaret(pad: Locator, at: number) {
  await pad.press('Meta+ArrowUp')
  for (let i = 0; i < at; i++) await pad.press('ArrowRight')
}
