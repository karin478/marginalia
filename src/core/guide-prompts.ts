import type { GuideChoice } from './guide'
type Provider = GuideChoice['provider']

// Editorial instructions are distinct from the fixed interchange format.
// The latter is enforced again on the local copy of each original passage.
export const teaching =
  '把这轮写成读者能接着往下读的书页。紧扣标题，挑一个会让读者改口的细节，讲清它怎样改变结论。用短句说人话，删掉复述题目、空泛感想和“作者通过…说明…”的套话。'
export const shortFormat =
  '格式 {"rounds":[{"topic":"照录","title":"照录","blocks":[{"text":"讲解","refs":[{"n":1,"quote":"连续原文"}]}],"concepts":[]}]}。\n每轮至少一段有依据的讲解。每段作者观点要有 1 到 8 个 refs，对应本批 sources 的 n。每个证据取一段可唯一定位的连续原文，通常 10 到 60 字，最多 300 字。保留原语言、简繁与标点，不翻译、不拼接。多处论述分别引用。额外解释另起一段标 extra:true，不得冒充原意。\n只为确有必要的术语附 concepts，每项 {"name":"原词","meaning":"白话释义","kind":"new"}，新主干概念最多6个，顺带提到用 mentioned，已讲过用 known。叙事无需硬凑。标题和正文均用纯文本。'
const coaching = {
  论点式: '把争论双方最容易混淆的前提分开，用书里的一个对照把推论走完。指出换了哪个条件，答案就可能不同。',
  阶梯式:
    '选书里最易算错的一步，用原文数字带读者动手算一遍。每个数都要说清单位和分母，结果要说明适用范围。没有数字就用具体例子讲清机制。',
  陪读式:
    '停在人物做选择的一刻。用前后两个可见或可听的细节，让读者读出变化。原文没解释的动机、身份与结局要留白。不要代人物回答或给道具硬添象征。',
  故事线:
    '沿原书的转折讲因果，把最初的说法和后来发现的依据放在一起。分清记录、推测与仍无法确定的部分，数字核对口径。小说不提前揭底。',
  问题式: '从一个会犯错的决定讲起。用书里的动作、限制和结果解释改法，点明换个条件时哪些做法未必能照搬。',
}
const conditions =
  '从首段读到末段，选择最能解释标题的转折和它的限制。重点教读者“为什么”。保留原文的有时、可能、只在等限定词。不要给具体事物硬贴术语。论述讲清两个标准哪里不同。史料、教材用阿拉伯数字和准确单位，指出比较基准和无法推出的因果。小说让动作和物件说话，未明的动机不要猜。英文引文必须从英文原句中逐字复制。'
const prose = '保留有分量的原文细节，优先把条件说准。只给读者成稿，不写读后感、导读腔或延伸讨论。'
function genre(style: string): keyof typeof coaching | undefined {
  if (/陪读|小说|文学/.test(style)) return '陪读式'
  if (/故事|历史|传记|纪实|叙事/.test(style)) return '故事线'
  if (/阶梯|教材|教科|科学|数学|技术/.test(style)) return '阶梯式'
  if (/问题式|实用|实务|管理/.test(style)) return '问题式'
  if (/论点|理论|哲学|论证/.test(style)) return '论点式'
}
export function editorial(provider: Provider, style: string) {
  const key = genre(style)
  if (provider === 'deepseek' && key !== '陪读式') return [conditions]
  if (provider === 'claude' && key && key !== '陪读式') return [coaching[key], prose]
  return []
}
export function trialLength(target: number, count: number) {
  return (
    '正文总目标 ' +
    target +
    ' 个中文字符，含标点，不算 refs。每轮仅一个短段落，约 ' +
    Math.max(1, Math.round(target / count)) +
    ' 字。合计至多 ' +
    Math.max(60, Math.ceil(target * 1.2)) +
    ' 字。用几句流畅的白话串起关键对照，删掉重复句和凑数的概念。每段 text 后紧接 refs，覆盖开头和结论的依据。输出前检查每个 n 与 quote 一一对应。'
  )
}
const answer =
  '先用一句话回应读者真正问的事，若前提有误先纠正。接着用最能说明问题的一两处原文解释原因，分别就近标 [n]，让读者能回去核对。算式说清分母和单位。事实、推断和未知分开说，小说只答到所问情节。除非要求展开，控制在两小段，不重复问题、不列泛泛建议、不在结尾另起提问。'
export function answerGuide(provider: Provider) {
  if (provider === 'deepseek') return ''
  return answer + (provider === 'claude' ? '不逐条复述材料。' : '合并同义句。')
}
export const crossCheck =
  '复核有时、可能、仅在等限定词。逐个判断检查引文能否支撑，尤其复算数字、单位和分母，不能把先后关系写成因果。小说中不要替人物确定没有写明的动机。'

export const shortOutline =
  '全文很短。只拟一个短主题和一个读者看完能回答的具体问题，把开头的疑问与结尾的转折接起来。主旨说明中间哪一步最容易被漏掉。标题最多 18 字，勿在标题塞入答案。小说不猜动机、不解释象征。'
export const shortVoice =
  '把这一段写成能独立读懂的书页。紧扣小节标题，让第一次接触这本书的人也能顺着读下来。保留关键条件和一个具体细节，最后落回开头的问题。小说靠前后两个动作推进，不替人物下结论。'
export const shortReview =
  '先核对标题所问，再核对正文有没有交代转折所需的那一步。逐项核实时间、数量、条件。正文须自然连贯，不要将分散的事实硬挤成短句。小说不替作者解释未点明的动机。'

// The streaming format names immutable, local source spans. The old format
// above is retained for exact matching against earlier chapter checkpoints.
export const streamFormat = [
  '只输出 {"rounds":[{"blocks":[{"text":"讲解正文","refs":[2,7]}]}]}。按 outline 顺序逐轮填写，章名、轮次标题与主题由本地补全。可按需在段落加 title、在主题首轮加 topicIntro，确需说明省略内容可在根对象加 skipped。',
  '每段作者观点的 refs 写本批 sources 中支持该段的 id 正整数数组，1 到 8 项。n 仅是旧版段号。多处论述分别给出对应 id，无须抄写原文。识别不清的内容不要猜。每轮至少一段有依据的原文讲解。',
  '自举例子、推论、批评或补充说明须另起一段，用 extra:true 标明，只有补充段可用空 refs。标题和正文用纯文本，不写开场白、外链、HTML 或追问提示。',
  '理论类在各轮附 concepts 数组，每项 {"name":"术语","meaning":"原意的简短白话解释","kind":"new"}。主干概念 new 每轮至多 6 个，顺带提及用 mentioned，已讲过用 known，自行补充用 extra。每词只列一次，释义力求 25 字内。叙事材料无需凑概念。',
].join('\n')

export const streamEdit = [
  '全部通过只输出 {"ok":true}。需要修订时只给改动的段落，例如 {"ok":false,"patches":[{"round":1,"block":2,"text":"修改后的完整段落","refs":[4,8]}]}。',
  'round 是本稿内轮次，block 是该轮段落，均从 1 起。修订段落须同时给出 text 和 refs，可改 title 或 extra。refs 填支持该段的 sources 的 id。旧稿中的 quote 对照段号 n 核查。每段最多修订一次。',
  '术语或引言改动可另给一项 {"round":1,"concepts":[],"topicIntro":"新的引言"}，仅写要改的字段。若大幅调整段落才给 {"ok":false,"rounds":[...]} 完整修订稿。不要输出评语。',
].join('\n')

export const pairedEdit = [
  '本批有两份独立稿件 manuscripts，共同依据同一组 sources。仅引用本批 sources 的 id，旧稿带 quote 时按段号 n 核查原文。检查每份稿件各段、术语、篇幅及两稿衔接，不能把另一稿当作事实依据。',
  '每稿按各自的 outline、target 字数和 coverage 取舍。作者观点每段有依据，每轮至少一段有出处的讲解，补充解释独立标 extra:true。不得把一句话或评语作为完整修订。保留正文、主题与次序。',
  '只输出 {"reviews":[{"id":1,"ok":true},{"id":2,"ok":true}]}。分别核对两份稿件，各出一份独立的判定，id 对应稿件。',
  '需修订的稿件改用 {"id":2,"ok":false,"patches":[{"round":1,"block":2,"text":"修改后完整段落","refs":[4,8]}]}。轮和段从每份稿件的 1 重新计数。修订段落须同时给出 text、refs，可改 title 或 extra。术语与引言可另用 {"round":1,"concepts":[],"topicIntro":"新的引言"}，仅写改动的字段。',
].join('\n')
