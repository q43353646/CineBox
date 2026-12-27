function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function sanitizeSafeUrl(raw: string): string {
  const trimmed = raw.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return ''
}

function renderInlineMarkdown(line: string): string {
  // 先保存行内代码避免内部星号被误解析
  const codeTokens: string[] = []
  let s = line.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeTokens.push(`<code>${escapeHtml(String(code))}</code>`) - 1
    return `\u0000CODE${idx}\u0000`
  })

  // 保存链接 [label](https://...)
  const linkTokens: string[] = []
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const safeUrl = sanitizeSafeUrl(String(url))
    if (!safeUrl) return escapeHtml(String(label))
    const idx =
      linkTokens.push(
        `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(String(label))}</a>`
      ) - 1
    return `\u0000LINK${idx}\u0000`
  })

  s = escapeHtml(s)
  // **bold** / __bold__
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  // *italic*
  s = s.replace(/(^|[^\w*])\*([^*\n]+)\*(?=[^\w*]|$)/g, '$1<em>$2</em>')

  // 还原代码与链接令牌
  s = s.replace(/\u0000LINK(\d+)\u0000/g, (_m, idx) => linkTokens[Number(idx)] || '')
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeTokens[Number(idx)] || '')
  return s
}

const ALLOWED_HTML_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'p',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'code',
  'pre',
  'br',
  'hr',
  'blockquote',
  'a'
])

/**
 * 净化 electron-updater 等渠道直接返回的 HTML 更新日志（白名单标签、严格防 XSS）。
 */
function sanitizeIncomingHtml(rawHtml: string): string {
  // 移除危险标签及其内容
  let cleaned = rawHtml
    .replace(/<(script|style|iframe|object|embed|svg|math)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')

  // 逐标签过滤白名单与安全属性
  cleaned = cleaned.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (full, tagRaw, attrsRaw) => {
    const tag = String(tagRaw).toLowerCase()
    const isClosing = full.startsWith('</')
    if (!ALLOWED_HTML_TAGS.has(tag)) {
      return ''
    }
    if (isClosing) {
      return tag === 'br' || tag === 'hr' ? '' : `</${tag}>`
    }
    if (tag === 'br' || tag === 'hr') {
      return `<${tag} />`
    }
    if (tag === 'a') {
      const hrefMatch = String(attrsRaw).match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
      const safeHref = sanitizeSafeUrl(hrefMatch?.[1] || hrefMatch?.[2] || hrefMatch?.[3] || '')
      if (!safeHref) return '<span>'
      return `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">`
    }
    return `<${tag}>`
  })

  return cleaned.trim()
}

function markdownToSafeHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let inUl = false
  let inOl = false
  let inCodeBlock = false
  let codeLines: string[] = []

  const closeLists = () => {
    if (inUl) {
      out.push('</ul>')
      inUl = false
    }
    if (inOl) {
      out.push('</ol>')
      inOl = false
    }
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()

    if (trimmed.startsWith('```')) {
      closeLists()
      if (!inCodeBlock) {
        inCodeBlock = true
        codeLines = []
      } else {
        out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
        inCodeBlock = false
        codeLines = []
      }
      continue
    }

    if (inCodeBlock) {
      codeLines.push(rawLine)
      continue
    }

    if (!trimmed) {
      closeLists()
      continue
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      closeLists()
      out.push('<hr />')
      continue
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (headingMatch) {
      closeLists()
      const level = Math.min(4, Math.max(2, headingMatch[1].length))
      out.push(`<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`)
      continue
    }

    const quoteMatch = trimmed.match(/^>\s?(.*)$/)
    if (quoteMatch) {
      closeLists()
      out.push(`<blockquote>${renderInlineMarkdown(quoteMatch[1])}</blockquote>`)
      continue
    }

    const ulMatch = rawLine.match(/^(\s*)[-*•]\s+(.+)$/)
    if (ulMatch) {
      if (inOl) {
        out.push('</ol>')
        inOl = false
      }
      if (!inUl) {
        out.push('<ul>')
        inUl = true
      }
      const nestedClass = ulMatch[1].length >= 2 ? ' class="cb-rn-sub"' : ''
      out.push(`<li${nestedClass}>${renderInlineMarkdown(ulMatch[2])}</li>`)
      continue
    }

    const olMatch = rawLine.match(/^\s*\d+\.\s+(.+)$/)
    if (olMatch) {
      if (inUl) {
        out.push('</ul>')
        inUl = false
      }
      if (!inOl) {
        out.push('<ol>')
        inOl = true
      }
      out.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`)
      continue
    }

    closeLists()
    out.push(`<p>${renderInlineMarkdown(trimmed)}</p>`)
  }

  if (inCodeBlock && codeLines.length > 0) {
    out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
  }
  closeLists()

  return out.join('\n')
}

/**
 * 将 GitHub Releases 的更新日志（兼容原始 Markdown 与 electron-updater 返回的 HTML）
 * 统一转换为安全、清晰、可直接渲染的富文本 HTML。
 */
export function renderSafeReleaseNotesHtml(raw?: string | null): string {
  const text = String(raw || '').trim()
  if (!text) {
    return '<p>包含界面升级、新增功能与稳定性修复。</p>'
  }

  // 检测是否已是 HTML 形态（如 electron-updater 从 GitHub Releases 解析得到的 <h2>/<ul>/<li>/<p>）
  const looksLikeHtml = /<(?:h[1-6]|p|ul|ol|li|div|br|strong)\b[^>]*>/i.test(text)
  if (looksLikeHtml) {
    const sanitized = sanitizeIncomingHtml(text)
    if (sanitized) return sanitized
  }

  return markdownToSafeHtml(text)
}
