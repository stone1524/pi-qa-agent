import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sample } from '../sample.mjs'
const scratch = mkdtempSync(join(tmpdir(), 'qa-fixture-'))
const { html } = sample(scratch)
rmSync(scratch, {recursive:true, force:true})
const server = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(204).end()
  res.writeHead(200, {'Content-Type': 'text/html;charset=utf-8'})
  res.end(html)
})
server.listen(41782, '127.0.0.1', () => console.log('READY http://127.0.0.1:41782/'))
