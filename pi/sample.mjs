import pngjs from 'pngjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 小型本地测试夹具。绘制一个固定的完成标记，独立核对页面上实际渲染的像素。
export function sample(dir) {
  const png = new pngjs.PNG({ width: 32, height: 32 })
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const tick = (x >= 6 && x <= 14 && Math.abs(y - x - 7) < 3) ||
      (x >= 13 && x <= 26 && Math.abs(x + y - 34) < 3)
    png.data.set(tick ? [255,255,255,255] : [0,117,89,255], (y * 32 + x) * 4)
  }
  const data = pngjs.PNG.sync.write(png)
  writeFileSync(join(dir, 'done.png'), data)
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
  <style>body{margin:40px;font:24px Arial;background:white;color:#112e44}
  button,input{font:24px Arial;padding:8px}input{width:180px}img{vertical-align:middle}
  canvas{display:block;margin-top:20px}</style>
  <main><h1>Task list</h1>
  <form><label>Task <input required></label> <button>Save</button></form>
  <p data-testid="state" role="status">Ready</p>
  <img hidden alt="" width="32" height="32" src="data:image/png;base64,${data.toString('base64')}">
  <canvas width="420" height="100"></canvas></main>
  <script>document.querySelector('form').onsubmit = event => {
    event.preventDefault()
    document.querySelector('[role=status]').textContent = document.querySelector('input').value + ' saved'
    document.querySelector('img').hidden = false
    const c = document.querySelector('canvas').getContext('2d')
    c.fillStyle = '#112e44'
    c.font = 'bold 50px Arial'
    c.fillText('TEST PASSED', 12, 66)
  }</script></html>`
  return { target: { kind: 'web', width: 720, height: 600 }, html, steps: [
    { action: 'tree' },
    { action: 'fill', role: 'textbox', name: 'Task', value: 'Report' },
    { action: 'click', role: 'button', name: 'Save' },
    { action: 'expect', id: 'state', text: 'Report saved' },
    { action: 'ocr', text: 'TEST PASSED', language: 'en-US' },
    { action: 'image', template: 'done.png', threshold: 0.99 },
    { action: 'layout' },
    { action: 'errors' }
  ] }
}
