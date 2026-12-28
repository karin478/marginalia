export type QuestionForm = { id: string; title: string; body: string }
export const builtInQuestions: QuestionForm[] = [
  {
    id: 'bilingual',
    title: '双语精读',
    body: '请逐句给出英文原句与自然的中文译文。逐句标注来源，再挑一个影响理解的表达，解释它在这里的用法。若原文是中文，请先给出中文原句，再译为英文。',
  },
  {
    id: 'argument',
    title: '拆解论证',
    body: '作者想证明什么？按推理顺序列出前提、证据和结论，指出其中哪一步依赖没有明说的假设。请标明原句出处。',
  },
  {
    id: 'challenge',
    title: '寻找反证',
    body: '先给出最有说服力的解释，再找一处可能推翻它的细节。原文没有提供反证时，请明确说明还需要什么材料。',
  },
  {
    id: 'people',
    title: '人物与线索',
    body: '仅据所附片段，梳理人物之间已经显露的关系、各自知道的事和还没解开的线索。每个判断都回到原文。不要猜测后续情节。',
  },
  {
    id: 'test',
    title: '考考我',
    body: '请围绕这段材料提出一个需要用自己的话解释的问题。先别透露答案，等我回答，再用原文逐点核对。',
  },
  {
    id: 'definition',
    title: '解释概念',
    body: '用一句话解释最重要的概念，再结合作者的例子说清它的边界。保留原文术语，区分作者的定义和你的推断。',
  },
  {
    id: 'cards',
    title: '复习卡片',
    body: '提炼最多三张问答卡片。每张只考一个知识点，问题可以独立理解，答案简短，并附一处可核查的原文出处。',
  },
]
export function saveQuestion(list: QuestionForm[], item: QuestionForm) {
  const title = item.title.trim(),
    body = item.body.trim()
  if (
    !title ||
    title.length > 48 ||
    [...builtInQuestions, ...list].some(
      (q) => q.id !== item.id && q.title.toLocaleLowerCase() === title.toLocaleLowerCase(),
    )
  )
    throw Error('请选择未使用的问法名称，最多 48 个字符。')
  if (!body || body.length > 6000) throw Error('请填写问法内容，最多 6,000 个字符。')
  const rest = list.filter((q) => q.id !== item.id)
  if (rest.length >= 200) throw Error('最多保存 200 条常用问法。')
  return [{ id: item.id, title, body }, ...rest]
}
export function insertQuestion(value: string, draft: string) {
  const next = !draft.trim() || draft.trim() === value.trim() ? value : value + '\n\n' + draft
  if (next.length > 6000) throw Error('加上草稿后超过 6,000 个字符，先缩短问题再试。')
  return next
}
