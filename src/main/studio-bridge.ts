/** Studio 按需工作台与原生常驻壳之间的轻量 Unix Socket 客户端（纯 Node，便于单测） */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

export function nativeControlSocketPath(): string {
  const envSock = String(process.env.IMROCKET_SOCKET || '').trim()
  if (envSock) return envSock
  const userData = process.env.IMROCKET_USER_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'iMrocket')
  return path.join(userData, 'imrocket-control.sock')
}

export interface NativeControlReply {
  status: number
  json: Record<string, any> | null
  text: string
}

/** 向原生壳控制通道发送请求；form 用 application/x-www-form-urlencoded（与 MCP/CLI 一致） */
export function nativeControlRequest(
  apiPath: string,
  method: 'GET' | 'POST' = 'GET',
  form?: Record<string, string> | null,
  timeoutMs = 45000
): Promise<NativeControlReply> {
  return new Promise((resolve) => {
    const body = form && Object.keys(form).length ? new URLSearchParams(form).toString() : ''
    const headers: Record<string, any> = { Host: 'localhost', Connection: 'close' }
    if (body) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
      headers['Content-Length'] = Buffer.byteLength(body)
    }
    const req = http.request({ socketPath: nativeControlSocketPath(), method, path: apiPath, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(Buffer.from(c)))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json: Record<string, any> | null = null
        try { json = text ? JSON.parse(text) : null } catch { json = null }
        resolve({ status: Number(res.statusCode) || 0, json, text })
      })
    })
    req.on('error', (e) => resolve({ status: 0, json: null, text: String((e && e.message) || e) }))
    req.setTimeout(Math.max(1000, timeoutMs), () => { try { req.destroy(new Error('native control timeout')) } catch { /* ignore */ } })
    if (body) req.write(body)
    req.end()
  })
}

/** 调用原生壳动作接口；未运行或返回 ok:false 时抛错（调用方负责向用户展示原因） */
export async function callNativeAction(apiPath: string, form?: Record<string, string> | null, timeoutMs = 45000): Promise<Record<string, any>> {
  const r = await nativeControlRequest(apiPath, 'POST', form || null, timeoutMs)
  if (r.status === 0 || !r.json) throw new Error('无法连接原生控制壳（' + r.text + '），请确认 iMrocket 已在菜单栏运行')
  if (r.json.ok === false) throw new Error(String(r.json.message || r.json.error || '原生壳执行失败'))
  return r.json
}
