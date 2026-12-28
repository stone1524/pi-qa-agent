import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { campaign } from '../auto/engine.mjs'

// 每次使用新的项目和随机本地端口，测试过程中只替换同一页面的合成内容。
export async function fixture(t, html, {delayMs=0}={}) {
  const base = resolve(tmpdir())
  const root = mkdtempSync(join(base, 'pi campaign '))
  const requests = []
  let peak=0, active=0
  const server = createServer((req, res) => {
    requests.push(req.url)
    if (req.url !== '/') return res.writeHead(204).end()
    peak=Math.max(peak, ++active)
    res.once('close', () => { active-- })
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    const content=typeof html==='function'?html(requests):html
    const send=()=>res.end('<!doctype html><html lang="en"><meta charset="utf-8"><link rel="icon" href="data:,">' + content + '</html>')
    if (delayMs) setTimeout(send, delayMs)
    else send()
  })
  t.after(async () => {
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
    assert.equal(dirname(resolve(root)), base)
    rmSync(root, { recursive:true, force:true, maxRetries:3 })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const ref = 'http://127.0.0.1:' + server.address().port + '/'
  return {
    root, requests, ref, get peak() { return peak },
    replace(next) { html = next; requests.length = 0 },
    run:(action,options={},signal) => campaign(root, { action, ref, ...options }, signal)
  }
}

export function artifact(result, name = 'report.json') {
  return JSON.parse(readFileSync(join(dirname(result.file), name), 'utf8'))
}
