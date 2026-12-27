import { describe, expect, it } from 'vitest'
import { renderSafeReleaseNotesHtml } from '../src/shared/releaseNotesFormat'

describe('renderSafeReleaseNotesHtml', () => {
  it('renders GitHub Release Markdown headings, bold, lists, and inline code cleanly', () => {
    const md = [
      '## CineBox v1.3.1',
      '### 核心优化',
      '- **纯直连预取**：开启 `3路并发` HLS 缓存',
      '  - 子项说明支持 *斜体* 与 [项目主页](https://github.com/q43353646/CineBox)',
      '1. 修复更新日志乱码'
    ].join('\n')

    const html = renderSafeReleaseNotesHtml(md)
    expect(html).toContain('<h2>CineBox v1.3.1</h2>')
    expect(html).toContain('<h3>核心优化</h3>')
    expect(html).toContain('<strong>纯直连预取</strong>')
    expect(html).toContain('<code>3路并发</code>')
    expect(html).toContain('class="cb-rn-sub"')
    expect(html).toContain('href="https://github.com/q43353646/CineBox"')
    expect(html).toContain('<ol>')
    expect(html).not.toContain('## ')
    expect(html).not.toContain('**')
  })

  it('sanitizes HTML returned by electron-updater while preserving layout tags', () => {
    const rawHtml =
      '<h2>新版本</h2><script>alert(1)</script><ul><li><strong onclick="evil()">标题</strong>：说明 <a href="javascript:alert(2)">bad</a> <a href="https://example.com">ok</a></li></ul>'

    const html = renderSafeReleaseNotesHtml(rawHtml)
    expect(html).toContain('<h2>新版本</h2>')
    expect(html).toContain('<strong>标题</strong>')
    expect(html).toContain('href="https://example.com"')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('javascript:')
  })

  it('returns fallback paragraph when releaseNotes is empty', () => {
    expect(renderSafeReleaseNotesHtml('')).toContain('包含界面升级')
  })
})
