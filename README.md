# Marginalia · 页边

**English** | [简体中文](README.zh-CN.md)

A local library and reader for Apple silicon Macs. Read EPUBs and PDFs, ask Claude or Codex about the passage in front of you, and click a citation in the answer to jump back to the sentence it came from.

![The bookshelf](docs/images/shelf.png)

> **The interface is in Chinese only for now.** This page is an overview. The [Chinese README](README.zh-CN.md) is the full manual.

## What it does

- **Ask about what you are reading.** Select a sentence, use the current page or a chapter, or search the whole book. You can preview exactly what will be sent and remove any part of it. Numbers in the answer lead back to the source text.
- **Agent editions.** Turn a book, or just the chapters you pick, into a guided explanation. Read the first sections while the rest is still being written. Each section links back to the original.
- **Learning mode.** Explore a topic on a canvas where every question is a card with its own conversation. Branch from any answer without disturbing the thread you are in.
- **Notes that stay with the book.** Highlights, one long Markdown note per book, Excalidraw whiteboards and mind maps. Notes can be shared with an Obsidian vault.
- **Listen.** Read aloud with local Qwen3-TTS or Kokoro voices, or with Microsoft Edge voices online. The text is highlighted as it is read, and pages turn mid-sentence when they need to. The voices are Chinese.
- **Scanned PDFs.** Select text directly on a scanned page, or convert a scanned Chinese or English book to EPUB on your Mac. English books can be translated to Chinese offline.
- **Words.** Save a word with the sentence it came from, review it later, or export TSV.
- **Work from Claude Code or Codex.** The `connect-to-book-app` skill lets an outside session follow the page you are on.

It opens EPUB, PDF, MOBI, AZW3, TXT and Markdown files. DRM-protected books and password-protected PDFs are not supported.

![A question in Chinese about an English story, with the cited words highlighted in the book](docs/images/live-bilingual-codex.png)

![Learning mode: two groups of questions on one canvas](docs/images/learning-constitution.png)

## Install

You need an Apple silicon Mac, Node.js 25.8 or later, and the Xcode command line tools (for Swift). There is no prebuilt download, so build it from source:

```sh
git clone https://github.com/karin478/marginalia.git
cd marginalia
npm ci
npm run package
npm run install:local
```

The last command checks the built app and installs it to `~/Applications/页边.app`. It is signed locally and not notarized by Apple.

Importing, reading, highlighting and notes work right away. These features need something extra, and only that feature is affected if it is missing:

| Feature | What it needs |
| --- | --- |
| Questions, Agent editions, learning mode | [Claude Code](https://claude.com/claude-code) or the Codex CLI, installed and signed in |
| Local voices, scanned PDF to EPUB, offline English to Chinese translation | Python environments and models, set up as described in the [maintenance guide](docs/maintenance.md) (Chinese) |
| Notes shared with Obsidian | The config file of [daily-note-capture](https://github.com/karin478/daily-note-capture), with a book folder set. Learning notes go to `Marginalia/学习记录` in the vault. Create that folder first |
| DeepSeek translation, "what to learn next" | The author's own `book-translate` and `kmap` scripts, which are **not published** |

## First steps

1. Open 页边. Three short original books are already on the shelf. Open 《潮汐来信》.
2. Select a sentence and click 问一问 for a quick explanation. This sends the selection and nearby text to Claude, or to Codex if Claude is unavailable.
3. To edit the question and check the material first, press **⌘⇧J**, then click the eye icon to preview what will be sent.
4. Click a number in the answer to go to the cited sentence.
5. Drag your own books into the window, or press **⌘O**.

| Action | Shortcut |
| --- | --- |
| Import books / a folder | ⌘O / ⌘⇧O |
| Search / table of contents | ⌘F / ⌘T |
| Toggle the conversation / open notes | ⌘J / ⌘⇧N |
| Show conversation and notes together | ⌘⌥J |
| Write a thought at this spot | ⌘⇧M |
| Listen | ⌘⇧H |
| Learning mode | ⌘⇧L |
| Focus mode | ⌘⇧F |
| Settings | ⌘, |

## Privacy

- Books, notes and conversations are stored on your Mac in `~/Library/Application Support/Marginalia/`. The library and its backups are **not encrypted**.
- Importing, reading, searching, text recognition and offline translation run on your Mac.
- Text leaves your Mac when you use an online feature: asking a model, generating an Agent edition, Edge voices or DeepSeek translation. What the provider does with it depends on that service and your account.
- Edge voices ask for permission before sending any book text.
- By default, the app writes your current reading position and a little nearby text to a local file, so that Claude Code or Codex can follow along if you connect them. You can turn this off under 阅读设置 → 发送范围.

## Limits

Model answers and recognized text can be wrong. Citation matching only shows that the words appear in the book, not that the conclusion follows. Complex fixed layouts, vertical text, multi-column pages and some formulas may not display well. There is no mobile app or cross-device sync.

## Development

```sh
npm run build
npm run check
npm test
npm run test:e2e
```

`npm run test:e2e` opens real app windows with a temporary library. Tests that need a model account are skipped by default. To run the app without touching your own library, follow the [maintenance guide](docs/maintenance.md). More background, in Chinese: [research and trade-offs](docs/research.md), [design notes](docs/design.md).

## License

[MIT](LICENSE)
