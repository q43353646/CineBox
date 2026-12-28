import { describe, expect, it } from 'vitest'
import {
  resolveRenderablePosterUrl,
  stripLocalImageProxyUrl,
  unwrapLocalImageProxyUrl
} from '../src/shared/posterUrl'

describe('posterUrl persistence & dynamic local proxy rewrite', () => {
  it('strips stale 127.0.0.1 random-port proxy wrapper back to original URL', () => {
    const stale =
      'http://127.0.0.1:41823/proxy/image?url=https%3A%2F%2Fimg9.doubanio.com%2Fview%2Fphoto%2Fs_ratio_poster%2Fpublic%2Fp12345.jpg&referer=https%3A%2F%2Fmovie.douban.com%2F'
    expect(stripLocalImageProxyUrl(stale)).toBe(
      'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p12345.jpg'
    )
    const parsed = unwrapLocalImageProxyUrl(stale)
    expect(parsed.wasProxied).toBe(true)
    expect(parsed.referer).toBe('https://movie.douban.com/')
  })

  it('rebinds stale local proxy URL to current active proxy port after app restart', () => {
    const stale =
      'http://127.0.0.1:38291/proxy/image?url=https%3A%2F%2Fimg1.doubanio.com%2Fposter.webp&referer=https%3A%2F%2Fmovie.douban.com%2F'
    const rebound = resolveRenderablePosterUrl(stale, 'http://127.0.0.1:52019')
    expect(rebound.startsWith('http://127.0.0.1:52019/proxy/image?')).toBe(true)
    expect(stripLocalImageProxyUrl(rebound)).toBe('https://img1.doubanio.com/poster.webp')
  })

  it('proxies raw douban image URLs while keeping ordinary CDN URLs direct unless forced', () => {
    const douban = 'https://img2.doubanio.com/view/subject/l/public/s123.jpg'
    const proxiedDouban = resolveRenderablePosterUrl(douban, 'http://127.0.0.1:55555')
    expect(proxiedDouban.startsWith('http://127.0.0.1:55555/proxy/image?')).toBe(true)

    const ordinary = 'https://cdn.example.com/cover/demo.jpg'
    expect(resolveRenderablePosterUrl(ordinary, 'http://127.0.0.1:55555')).toBe(ordinary)
    expect(
      resolveRenderablePosterUrl(ordinary, 'http://127.0.0.1:55555', { forceProxyAll: true }).startsWith(
        'http://127.0.0.1:55555/proxy/image?'
      )
    ).toBe(true)
  })
})
