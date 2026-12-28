import { createCanvas } from '@napi-rs/canvas'
import { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader, TextReader } from '@zip.js/zip.js'
import { mkdirSync, writeFileSync } from 'node:fs'

const titles = [
  {
    id: 'margin',
    title: '在页边读书',
    author: '页边编辑室',
    en: 'A reader’s field guide',
    chapters: [
      [
        '把疑问留在原文旁边',
        '第一次读到一个不懂的句子，你会先查词，还是先往下读两段？有时更有用的做法，是留下一个尽可能具体的问题。等到作者再次提起它时，你还有机会改变自己的答案。',
        '选中上一段的“改变自己的答案”。点「问一问」会立即把选文和附近文字送给 Claude，失败时尝试 Codex。小窗会先解释通常的含义，再联系这段话。',
        '想自己提问，点「更多 → 到对谈提问」，输入“什么情况下值得改？”。点眼睛可以先核对材料。普通文字问题默认按回车就发送。回答里的数字是一条回到书里的路。按下它，正文会移到对应段落。再点返回，接着读刚才的位置。即使引用编号有效，模型对它的解释也可能有误，值得回去看一眼。',
        '需要安静时，按 ⌘ ⇧ F 收起两侧。按 ⌘ J 随时打开对谈，按 ⌘ F 搜索书里的词。',
      ],
      [
        '给问题选一个边界',
        '问一个词的含义，可以只发选文。问一段话为什么出现在这里，可以把范围改成当前段落或本章。读悬疑小说，试试「读到这里」。它只从已经翻到的位置以前取材料，模型仍有可能知道后面的故事。',
        '想知道作者在哪里改变了立场，试试「全书检索」。用 Claude 直接提问时，先给它本书的目录摘要和允许附上的位置，再按需要取几段原文。只想和模型聊聊，选「自由对话」，书名、位置和正文都不会随问题发出。',
        '点「问一问」旁边的箭头，选「附近段落」或「本章」，把你的问题存成模板。读小说时，试试用「人性与博弈」分析人物的动机，顺手画一张关系图。',
      ],
      [
        '写下你自己的版本',
        '试着在原文下写一句能被以后推翻的话。例如，“我猜他故意隐瞒了第二封信”。继续读，等线索出现再改它。你可以给不同类型的想法选不同颜色，也可以只划一条线。',
        '打开「本书笔记」，整本书可以从头写到尾。把光标放在刚写的那段后面，插一张白板画出线索，再插一张思维导图梳理人物。点「完成」回到原来的段落。下次换到另一个版本，笔记和对谈也跟着你走。',
        '书架支持拖放文件。应用保存一份本地副本，你仍然保有自己的原文件。附赠的三本短读物随时可以移到回收站。',
      ],
    ],
  },
  {
    id: 'city',
    title: '看见一座城',
    author: '页边随笔',
    en: 'The shape of a city',
    chapters: [
      [
        '从一把长椅开始',
        '下雨的时候，广场的长椅会显出两种颜色。背后的木条湿得发黑，座位正中却留着一小块浅色。有人刚从这里起身，撑开伞走了。',
        '如果你想弄清这座广场是怎样被使用的，不妨坐到对面去。十分钟后，一位老人把购物袋放在那一小块干燥的地方。又过了十分钟，一群放学的孩子来了。他们把长椅的靠背当成了球门。',
        '从一张图纸上，你很难看出长椅的第二种用途。你得在一个恰好的时间，碰到一群恰好带着球的人。',
        '因此我给自己的散步定了一个小规矩。每到陌生的地方，先找个能看见人停下来的位置，等一刻钟再拍照。',
      ],
      [
        '一条路有多宽',
        '卖花人把水桶排在门外，修车铺把两辆自行车靠在墙边。从地图上量出来的四米人行道，到了下午只剩一米半。两个推婴儿车的人在这里相遇，总有一方需要稍等。',
        '路面新画了白线。第二天早上，花都退到了线后，孩子们沿着它走平衡木。改变一件小事，常会同时改变另一些没人量过的事。',
        '下次经过这里，我想记下十分钟里有多少次停步，其中几次是为了让路，又有几次是为了说话。',
      ],
      [
        '夜班车的地图',
        '夜里十一点，街角的商店只剩洗衣店还亮着灯。末班车到站，窗里的人同时抬起头。站牌隔着一层玻璃，挂钟却在店里。',
        '白天画的路网图上没有这些关系。要把它们画下来，也许应该用一张透明的纸，画上灯光所及的距离，再在右下角注明那天的天气和时间。',
      ],
    ],
  },
  {
    id: 'tide',
    title: '潮汐来信',
    author: '页边短篇',
    en: 'Letters at low tide',
    chapters: [
      [
        '第一封信',
        '渡船停航的第七天，旧桥北侧的邮筒里，多出一封没有邮票的信。',
        '信封上写着我的名字。笔迹很熟，最后一笔像条搁浅的小船，尾梢轻轻往上翘。父亲以前在海图背面给我写便条，也总是这样收笔。',
        '我把车靠在堤岸的栏杆上。风从海面吹来，带着铁锈和刚刚割过的青草的气味。送报的人从对岸向我挥手，他的自行车筐里装满了白色的花。',
        '信里只有一句话。',
        '“今天下午四时十七分，去看桥下的第三根柱子。”',
        '我抬头看了看钟楼。分针依然停在十二的位置，自从去年那场风暴以后，镇上的人就学会了看影子。只有一只鸽子不肯放弃，每到正午，它会飞到钟楼的檐角等那一声迟到的钟响。',
        '父亲离开这座镇子，已经十七年了。',
      ],
      [
        '水线以下',
        '下午四时，我提着手电筒从修船厂背面的石阶走下去。修船师傅正在把一块木板刨薄。看到我，他停下手，说鞋底沾上青苔会很滑。',
        '海水一点点从岩缝中退出去。最先露出来的是几个生了锈的铁环，接着是一行歪斜的小字。第三根柱子上，写着十七个日期，每一个都在九月。',
        '四时十七分，最后一个日期下面露出了一个小小的箭头，指向我脚边的一块白石。',
        '石头下压着一只玻璃罐。我拧了很久，才把它拧开。里面放着十七张明信片，每张背面都画着这座桥。第一张上，桥还没有栏杆。',
      ],
      [
        '候鸟',
        '第十七张明信片上，多了一个正在投信的人。他穿一件很宽的蓝雨衣，右手牵着一辆自行车。车筐里装满了白色的花。',
        '我回去的时候，送报人正坐在钟楼底下，把花一枝一枝分给过路的人。他递给我一枝，告诉我明天渡船就要复航。',
        '“是谁在画这些画？”我问。',
        '他没有马上回答。他把那只空信封翻过来，指给我看背面一道很浅的压痕。我顺着那道压痕折了两次，纸就变成了一条小船。',
        '钟楼上响起了久违的一声。那只鸽子吃了一惊，扑棱棱飞向了开阔的水面。',
      ],
    ],
  },
]
function cover(book) {
  const canvas = createCanvas(640, 920),
    g = canvas.getContext('2d')
  const rect = (x, y, w, h, c) => {
    g.fillStyle = c
    g.fillRect(x, y, w, h)
  }
  const circle = (x, y, r, c) => {
    g.fillStyle = c
    g.beginPath()
    g.arc(x, y, r, 0, Math.PI * 2)
    g.fill()
  }
  const text = (t, x, y, size, c, family = 'Songti SC') => {
    g.fillStyle = c
    g.font = 'bold ' + size + 'px "' + family + '"'
    g.fillText(t, x, y)
  }
  if (book.id === 'tide') {
    rect(0, 0, 640, 920, '#113A5F')
    circle(454, 398, 100, '#ffd890')
    for (let i = 0; i < 36; i++) {
      g.beginPath()
      g.moveTo(-3, 440 + i * 15)
      for (let x = 0; x <= 650; x += 5)
        g.lineTo(x, 450 + i * 15 + Math.sin((x + i * 14) / 64) * 26 + Math.sin(x / 31 + i) * 7)
      g.lineTo(650, 960)
      g.lineTo(-3, 960)
      g.closePath()
      g.fillStyle = ['#186e82', '#0e475d', '#309596', '#082c48', '#57bcb1', '#13355b'][i % 6]
      g.fill()
    }
    text(book.title, 66, 153, 111, '#fff5dc')
    text(book.en, 74, 217, 32, '#bbdfda', 'Georgia')
    text(book.author, 76, 290, 25, '#bbdfda')
  } else if (book.id === 'city') {
    rect(0, 0, 640, 920, '#f5c868')
    for (let i = 0; i < 6; i++) {
      g.save()
      g.translate(33 + 110 * i, 414 + 140 * Math.cos(i))
      g.rotate(-0.14)
      rect(-30, 0, 120, 800, ['#bf5237', '#f3ebd7', '#de6544'][i % 3])
      rect(90, 0, 26, 800, '#243344')
      for (let j = 0; j < 14; j++) rect(-7, 23 + 49 * j, 49, 23, '#203647')
      g.restore()
    }
    text(book.title, 58, 130, 98, '#1c3444')
    text(book.en, 64, 191, 32, '#293648', 'Georgia')
    text(book.author, 66, 251, 25, '#293648')
  } else {
    rect(0, 0, 640, 920, '#0d574b')
    for (let i = 0; i < 13; i++) {
      g.save()
      g.translate(170, 750 - i * 8)
      g.rotate(-0.63 + i * 0.071)
      rect(-72, -170, 428, 303, i % 2 ? '#95cbb9' : '#fbefc8')
      rect(-60, -158, 404, 279, '#145e54')
      if (i === 12) {
        rect(-72, -170, 428, 303, '#f6eccf')
        rect(240, -170, 53, 174, '#e6aa3e')
      }
      g.restore()
    }
    text(book.title, 64, 150, 97, '#f7edcf')
    text(book.en, 70, 218, 34, '#add9c8', 'Georgia')
    text(book.author, 73, 320, 28, '#fbefc8')
  }
  return canvas.toBuffer('image/png')
}
async function create(book) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  const add = (name, s) =>
    zip.add(name, typeof s === 'string' ? new TextReader(s) : new Uint8ArrayReader(s), {
      level: 0,
      lastModDate: new Date('2025-01-01T00:00:00Z'),
    })
  const html = (title, body) =>
    '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh"><head><title>' +
    title +
    '</title></head><body>' +
    body +
    '</body></html>'
  await add('mimetype', 'application/epub+zip')
  await add(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  )
  await add('cover.png', cover(book))
  const list = book.chapters.map(([t], i) => '<li><a href="c' + i + '.xhtml">' + t + '</a></li>').join('')
  await add('nav.xhtml', html('目录', '<nav epub:type="toc"><ol>' + list + '</ol></nav>'))
  for (const [i, [heading, ...ps]] of book.chapters.entries()) {
    await add(
      'c' + i + '.xhtml',
      html(heading, '<h1>' + heading + '</h1>' + ps.map((p) => '<p>' + p + '</p>').join('')),
    )
  }
  await add(
    'book.opf',
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:page:' +
      book.id +
      '</dc:identifier><dc:title>' +
      book.title +
      '</dc:title><dc:language>zh-CN</dc:language><dc:creator>' +
      book.author +
      '</dc:creator><meta name="cover" content="cover"/><meta property="dcterms:modified">2025-01-01T00:00:00Z</meta></metadata><manifest><item id="cover" href="cover.png" properties="cover-image" media-type="image/png"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
      book.chapters
        .map((_, i) => '<item id="c' + i + '" href="c' + i + '.xhtml" media-type="application/xhtml+xml"/>')
        .join('') +
      '</manifest><spine>' +
      book.chapters.map((_, i) => '<itemref idref="c' + i + '"/>').join('') +
      '</spine></package>',
  )
  writeFileSync('dist/samples/' + book.id + '.epub', await zip.close())
}
export async function samples() {
  mkdirSync('dist/samples', { recursive: true })
  for (const b of titles) await create(b)
}
