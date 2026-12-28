import { chromium } from 'playwright-core'

export function localOrigin(url) {
  const u = new URL(url)
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw Error('仅支持本机测试站点')
  return u.origin
}

export const viewport = target => ({ width: target.width ?? 1100, height: target.height ?? 720 })

export async function openWeb(target, html, auto = {}) {
  const origin = html ? null : localOrigin(target.url)
  const channel = target.channel ?? 'chrome'
  if (!['chrome', 'msedge', 'chromium'].includes(channel)) throw Error('未知浏览器')
  const browser = auto.browser ?? await chromium.launch({ channel, headless: true, timeout: 15000 })
  let context
  const close = () => auto.browser ? context?.close() : browser.close()
  try {
    context = await browser.newContext({
      viewport: viewport(target),
      deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false,
      reducedMotion: 'reduce', hasTouch: !!target.touch, isMobile: !!target.touch
    })
    await context.route('**/*', route => {
      const u = new URL(route.request().url())
      if (origin && u.origin === origin && (!auto.explore ||
          (['GET','HEAD'].includes(route.request().method()) && !auto.unsafe?.(u.pathname)))) return route.continue()
      return route.abort()
    })
    await context.routeWebSocket('**/*', socket => socket.close())
    const page = await context.newPage()
    const errors = { js: 0, console: 0, http: 0 }
    page.on('pageerror', () => errors.js++)
    page.on('console', event => { if (event.type() === 'error') errors.console++ })
    page.on('response', r => { if (r.status() >= 400) errors.http++ })
    page.setDefaultTimeout(4000)
    if (html) await page.setContent(html)
    else await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 12000 })

    async function perform(step) {
      if (origin && new URL(page.url()).origin !== origin) throw Error('测试页面偏离目标源')
      if (step.action === 'tree') {
        const markup = await page.locator('body').ariaSnapshot()
        return { count: markup.split('\n').filter(s => s.trim().startsWith('-')).length, tree: markup }
      }
      if (step.action === 'capture') {
        await page.screenshot({ path: step.path, animations: 'disabled',
          mask: [page.locator('input[type=password],[data-qa-private]')] })
        return {}
      }
      if (step.action === 'layout') {
        const overflow = await page.evaluate(() => {
          const root = document.documentElement
          // 移动浏览器可能将 innerWidth 扩至溢出的文档宽度。
          return Math.max(0, root.scrollWidth - (root.clientWidth || innerWidth))
        })
        return { ok: overflow <= (step.tolerance ?? 0), overflow }
      }
      if (step.action === 'errors') {
        return { ok: !Object.values(errors).some(Boolean), ...errors }
      }
      const loc = step.id ? page.getByTestId(step.id) :
        page.getByRole(step.role, { name: step.name, exact: true })
      try {
        await loc.waitFor({ state: 'visible' })
        if (await loc.count() !== 1) return { ok: false, reason: '控件不唯一' }
        if (step.action === 'expect') {
          if (step.text === undefined) return { ok: true }
          const until = performance.now() + 3500
          do {
            if ((await loc.innerText()).trim() === step.text) return { ok: true }
            await new Promise(resolve => setTimeout(resolve, 90))
          } while (performance.now() < until)
          return { ok: false, reason: '可见文字不符' }
        }
        if (step.action === 'click') await loc.click()
        if (step.action === 'fill') {
          if (await loc.evaluate(el => el.matches('input[type=password],[data-qa-private]'))) throw Error()
          await loc.fill(step.value)
        }
        if (step.action === 'press') await loc.press(step.key)
        return { ok: true }
      } catch {
        return { ok: false, reason: '控件缺失、非唯一或无法完成操作' }
      }
    }
    return { perform, close, page, errors }
  } catch (err) {
    await close()
    throw err
  }
}
