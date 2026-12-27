import http from 'http'
import { describe, expect, it } from 'vitest'
import { LocalStreamProxy } from '../src/main/proxy/streamProxy'

describe('LocalStreamProxy fast shutdown', () => {
  it('closes immediately even when keep-alive client sockets remain open', async () => {
    const proxy = new LocalStreamProxy()
    const port = await proxy.start()

    // 模拟浏览器/播放器持续保持的 Keep-Alive 连接（不主动关闭）
    const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 4 })
    try {
      const statusCode = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/health-probe',
            method: 'GET',
            agent: keepAliveAgent,
            headers: { Connection: 'keep-alive' }
          },
          (res) => {
            res.resume()
            res.once('end', () => resolve(res.statusCode || 0))
          }
        )
        req.once('error', reject)
        req.end()
      })
      expect(statusCode).toBe(400)

      // 此时 Keep-Alive socket 仍挂在代理服务器上；调用 stop() 必须在极短时间内瞬断返回
      const startedAt = Date.now()
      await proxy.stop()
      const elapsedMs = Date.now() - startedAt
      expect(elapsedMs).toBeLessThan(250)

      // 确认端口已释放，后续连接无法再连通
      await expect(
        new Promise<void>((resolve, reject) => {
          const req = http.get(`http://127.0.0.1:${port}/health-probe`, (res) => {
            res.resume()
            resolve()
          })
          req.once('error', reject)
        })
      ).rejects.toThrow()
    } finally {
      keepAliveAgent.destroy()
      proxy.forceStop()
    }
  })
})
