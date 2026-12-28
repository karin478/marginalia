// Mermaid's headless renderer runs outside the reader. SVG is displayed only
// as an image. The library never binds handlers on the application document.
import mermaid from 'mermaid'
mermaid.initialize({ securityLevel: 'strict', theme: 'neutral', startOnLoad: false })
// Some generated flowcharts use human-readable headings where the grammar
// expects a subgraph ID. Retry just those headings as literal titles. Never
// change the original Markdown, a valid graph, an explicit ID, or an edge.
function titledGroups(code: string) {
  if (!/^[ \t]*(?:flowchart|graph)\b/m.test(code)) return code
  let prefix = 'ybGroup'
  while (code.includes(prefix)) prefix += 'x'
  let group = 0
  return code.replace(
    /^([ \t]*subgraph[ \t]+)([\p{L}\p{N}\p{M} \t_.,:?!，。：、！？（）()·—–-]+?)([ \t]*\r?)$/gmu,
    (line, start: string, title: string, end: string) =>
      /[^\p{L}\p{N}\p{M}_-]/u.test(title) ? start + prefix + group++ + '["' + title + '"]' + end : line,
  )
}
async function render(code: string) {
  try {
    return await mermaid.render('readerDiagram', code)
  } catch {
    const fixed = titledGroups(code)
    if (fixed === code || fixed.length > 32000) throw Error()
    return mermaid.render('readerDiagram', fixed)
  }
}
self.onmessage = async (e: MessageEvent<string>) => {
  try {
    const code = e.data
    if (code.length > 32000 || /^\s*---|%%\s*\{/m.test(code)) throw Error()
    const { svg } = await render(code)
    if (svg.length > 3_000_000) throw Error()
    self.postMessage(svg)
  } catch {
    self.postMessage('')
  }
}
