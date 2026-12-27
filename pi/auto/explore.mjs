import { createHash } from 'node:crypto'
import { openWeb } from '../web.mjs'
import { fixture } from './fixture.mjs'

export const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,16)
export const unsafe = text => /delete|destroy|reset|erase|clear|remove|purge|refund|rename(?!d\b)|checkout|place.?order|confirm|sign.?in|sign.?out|log.?in|log.?out|buy|pay|password|upload|download|export|send|publish|share|invite|register|email|phone|auth|admin|token|secret|grant|install|删除|清除|重置|下单|付款|购买|取消订单|确认|登录|退出|口令|密码|授权|注册|支付|发送|发布|分享|邀请|手机号|邮箱|导出|下载|上传|验证码/i.test(text)
const benign = /^(?:(?:next|back|more|help|details?|info|view|show|hide|open|close|expand|collapse|search|preview|filter|sort|toggle|learn|previous|about|menu|read|settings|options|home|list|faq|tips|tab|advanced|apply|start|add|save|create|continue|done|cancel|select|check|submit|try|find|refresh|edit)\b|上一|下一|更多|帮助|详情|展开|收起|查看|显示|隐藏|打开|关闭|搜索|查询|预览|筛选|排序|切换|关于|菜单|选项|首页|列表|设置|新建|保存|添加|提交|继续|完成|取消|选择|检查|刷新|编辑)/i
const safeLabel = text => typeof text === 'string' && text.length > 0 && text.length <= 72 &&
  !unsafe(text) && !/[\p{Cc}@]|[0-9]{7}|https?:\/\/|\{\{/u.test(text)
const selector = n => n.id ? {id:n.id} : {role:n.role,name:n.name}
const hint = n => ({id:n.id,role:n.role,name:n.name})
const states = rows => hash(rows.map(n=>[n.id,n.role,n.name,n.checked,n.expanded,n.invalid]))
const pause = ms => new Promise(r=>setTimeout(r,ms))

// 只观察屏幕上可交互的控件及少量结果标记，不把正文、输入值、整棵树放进记录。
export async function snapshot(page) {
  const raw = await page.evaluate(() => {
    const nodes = []
    const normalize = v => (v || '').replace(/\s+/g,' ').trim()
    const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' &&
      getComputedStyle(e).opacity !== '0' && !e.closest('[inert],[aria-hidden="true"],[hidden],[data-qa-private]')
    const candidates = 'button,input,textarea,a[href],[role],[data-testid],output,summary'
    const elements = new Set()
    function collect(root) {
      for (const e of root.querySelectorAll('*')) {
        if (e.matches(candidates)) elements.add(e)
        if (e.shadowRoot) collect(e.shadowRoot)
        if (elements.size > 600) break
      }
    }
    collect(document)
    for (const e of elements) {
      if (!visible(e) || e.matches(':disabled,[aria-disabled="true"]')) continue
      const tag = e.localName, type = e.type
      if (tag === 'input' && !['text','checkbox','search','submit','button'].includes(type)) continue
      if (e.closest('form')?.querySelector('input[type=password],input[type=file],[data-qa-private]')) continue
      const role = e.getAttribute('role') || (tag==='button' || ['submit','button'].includes(type) ? 'button' :
        tag==='a' ? 'link' : type==='checkbox' ? 'checkbox' : type==='search' ? 'searchbox' :
        tag==='input'||tag==='textarea' ? 'textbox' : tag==='output' ? 'status' : 'generic')
      const byRef = (e.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>document.getElementById(id)?.innerText).join(' ')
      const name = normalize(e.getAttribute('aria-label') || normalize(byRef) || e.labels?.[0]?.innerText ||
        (tag==='input' && ['button','submit'].includes(type) ? e.value : '') ||
        (['status','alert','generic'].includes(role) ? '' : e.innerText))
      const id = e.getAttribute('data-testid') || ''
      const href = role==='link' ? e.getAttribute('href') : null
      const blocked = (role==='link' && (!href || e.target || e.download || e.hasAttribute('download') ||
        new URL(e.href || href, document.baseURI).origin !== location.origin)) ||
        !!e.closest('[contenteditable=true]') || /password|username|email|cc-|one-time|tel/.test(e.autocomplete || '')
      nodes.push({role,id,name,blocked, meta:[href,e.name,e.id,e.getAttribute('title'),e.getAttribute('formaction')].join(' '),
        form: e.form ? [...document.forms].indexOf(e.form) : -1, required:!!e.required,
        invalid:e.validity ? !e.validity.valid : undefined,
        checked: role==='checkbox' ? (e.checked ?? e.getAttribute('aria-checked')==='true') : undefined,
        expanded:e.hasAttribute('aria-expanded') ? e.getAttribute('aria-expanded')==='true' : undefined})
    }
    return nodes
  })
  const rows = []
  for (const {blocked,meta,...n} of raw) {
    if (blocked || unsafe(meta) || (n.name && !safeLabel(n.name)) || (n.id && !safeLabel(n.id))) continue
    if (n.id && raw.filter(c=>c.id===n.id).length !== 1) continue
    if (!n.id && (!n.name || raw.filter(c=>c.name===n.name && c.role===n.role).length !== 1)) continue
    const edit = ['textbox','searchbox'].includes(n.role)
    const allowed = edit || ['checkbox','tab','switch'].includes(n.role) ||
      (['link','button','menuitem'].includes(n.role) && benign.test(n.name))
    rows.push({...n,edit,allowed,key:hash([n.role,n.name,n.id])})
  }
  return {rows,count:raw.length,skipped:raw.length-rows.filter(n=>n.allowed).length,state:states(rows)}
}

export async function startWeb(browser,target,signal) {
  const app=await openWeb(target,target.kind==='demo'?fixture:null,{browser,explore:true,unsafe})
  const close=()=>app.close().catch(()=>{})
  signal?.addEventListener('abort',close,{once:true})
  app.shutdown=async()=>{signal?.removeEventListener('abort',close);await close()}
  return app
}

function intentions(rows, profile, prefer=[]) {
  const list=[]
  for (const n of rows) {
    if (!n.allowed) continue
    const emit=(kind,seq)=>list.push({key:n.key,kind,seq})
    const step=(action,extra={})=>({action,...selector(n),...extra})
    const value=profile==='expert'?'QA 42':'QA Sample'
    if (n.edit) {
      if (n.required && profile==='novice') emit('required',[step('nativeValid')])
      emit('input',[step('fill',{value}),step('checkValue',{value})])
      if (profile==='keyboard') emit('focus',[step('focused')])
    } else {
      const setup=n.form < 0 ? [] : rows.filter(q=>q.form===n.form&&q.edit&&q.allowed)
        .map(q=>({action:'fill',...selector(q),value}))
      const viaKey=profile==='keyboard' && ['button','link','checkbox','tab'].includes(n.role)
      const press=viaKey?step('press',{key:n.role==='checkbox'?'Space':'Enter'}):step('click')
      const seq=[...setup,press]
      if (n.role==='checkbox') seq.push(step('toggle',{checked:!n.checked}))
      if (n.expanded!==undefined) seq.push(step('expanded',{expanded:!n.expanded}))
      emit(viaKey?'keyboard':'activate',seq)
    }
  }
  return list.sort((a,b)=>Number(prefer.includes(b.key))-Number(prefer.includes(a.key)))
}

const findRow=(rows,s)=>rows.filter(n=>s.id?n.id===s.id:n.role===s.role&&n.name===s.name)
const nonLocator = new Set(['layout','tree','errors','feedback'])
async function feedback(page) {
  const text=await page.evaluate(()=>Array.from(document.querySelectorAll('output,[role=status],[role=alert],[aria-live]'))
    .filter(n=>n.getClientRects().length && !n.closest('[data-qa-private],[hidden]'))
    .slice(0,15).map(n=>n.innerText.trim().slice(0,300)).filter(Boolean))
  return text.length?hash(text):null
}
async function changedFeedback(app,timeout=650) {
  const end=performance.now()+timeout
  do {
    const current=await feedback(app.page)
    if(current && current!==app.before) return true
    await pause(60)
  }while(performance.now()<end)
  return false
}
const assertion = new Set(['nativeValid','checkValue','toggle','expanded','expect','focused'])
function permitted(n,s) {
  if (s.action==='expect') return true
  if (!n.allowed) return false
  if (['fill','checkValue'].includes(s.action)) return n.edit && ['QA Sample','QA 42'].includes(s.value)
  if (s.action==='press') return ['Space','Enter'].includes(s.key)
  return ['click','toggle','expanded','nativeValid','focused'].includes(s.action)
}

export async function act(app,s,h,profile,repairs,index) {
  const {page} = app
  if (s.action==='feedback') return changedFeedback(app)
  if (nonLocator.has(s.action)) {
    const res=await app.perform({action:s.action})
    return s.action==='tree'?res.count>0:res.ok
  }
  const {rows}=await snapshot(page)
  let hits=findRow(rows,s)
  if (!hits.length && h?.name && h.role && s.id && !(await page.getByTestId(s.id).count())) {
    const alt=rows.filter(n=>n.name===h.name&&n.role===h.role)
    if (alt.length===1 && permitted(alt[0],s) && await page.getByRole(h.role,{name:h.name,exact:true}).count()===1) {
      hits=alt
      repairs.push({step:index+1,from:s.id,to:selector(alt[0])})
    }
  }
  if (hits.length!==1) return false
  const n=hits[0]
  if (h && (n.role!==h.role || n.name!==h.name)) return false
  if (!permitted(n,s)) return false
  const loc=n.id?page.getByTestId(n.id):page.getByRole(n.role,{name:n.name,exact:true})
  if (await loc.count()!==1 || !await loc.isVisible()) return false
  if (s.action==='expect') return true
  if (s.action==='nativeValid') return loc.evaluate(e=>e.required && e.validity?.valueMissing===true)
  if (s.action==='toggle') return n.checked===s.checked
  if (s.action==='expanded') return n.expanded===s.expanded
  if (s.action==='checkValue') return (await loc.inputValue())===s.value
  if (s.action==='focused') {
    for(let i=0;i<15;i++) {
      if (await loc.evaluate(e=>e.matches(':focus'))) return true
      await page.keyboard.press('Tab')
    }
    return false
  }
  if (['click','press'].includes(s.action)) app.before=await feedback(page)
  if (s.action==='fill') await loc.fill(s.value,{timeout:1800})
  else if (s.action==='press') await loc.press(s.key,{timeout:1800})
  else if (profile==='mobile') await loc.tap({timeout:1800})
  else await loc.click({timeout:1800})
  await pause(profile==='novice'?115:45)
  return true
}

async function sequence(app,steps,hints,profile,signal,learn=false) {
  const repairs=[]
  for (const [i,s] of steps.entries()) {
    signal?.throwIfAborted()
    try {
      if (learn && !nonLocator.has(s.action)) {
        const row=findRow((await snapshot(app.page)).rows,s)[0]
        if(row) hints[i]=hint(row)
      }
      if (!await act(app,s,hints[i],profile,repairs,i))
        return {status:'FAIL',reason:'failed-'+s.action,step:i+1,repairs}
    } catch {
      return {status:app.page.isClosed()?'BLOCKED':'FAIL',reason:'action-'+s.action,step:i+1,repairs}
    }
  }
  return {status:repairs.length?'REVIEW':'PASS',repairs}
}

export async function replayWeb(browser,target,c,profile,signal) {
  const start=performance.now()
  const app=await startWeb(browser,target,signal)
  try {
    const result=await sequence(app,c.steps,c.hints??{},profile,signal)
    if (result.status==='PASS' && c.pending) Object.assign(result,{status:'REVIEW',reason:'no-observable-result'})
    return {...result,durationMs:Math.round(performance.now()-start)}
  } finally { await app.shutdown() }
}

export async function discover(browser,target,{profile='novice',maxCases=10,maxDepth=3,prefer=[],signal}) {
  const cases=[],seen=new Set(),edges=[],queue=[{path:[],depth:0}],done=new Set()
  let skipped=0
  const add=(steps,hints,kind,extra={})=> {
    const id='auto-'+hash(steps).slice(0,12)
    if (!cases.some(c=>c.id===id)) cases.push({id,kind,steps,hints,...extra})
  }
  add([{action:'layout'},{action:'errors'}],{},'page')
  while(queue.length && cases.length<maxCases) {
    const {path,depth}=queue.shift()
    const app=await startWeb(browser,target,signal)
    let state
    try {
      const first=await sequence(app,path,{},profile,signal)
      if(first.status!=='PASS') continue
      state=await snapshot(app.page)
    } finally {await app.shutdown()}
    if(seen.has(state.state)) continue
    seen.add(state.state)
    skipped+=state.skipped
    // 新出现的控件继续排队；相同控件和动作只试一次，限制状态组合数。
    for(const {key,kind,seq} of intentions(state.rows,profile,prefer)) {
      if(cases.length>=maxCases) break
      const mark=key+kind
      if(done.has(mark)) continue
      done.add(mark)
      const steps=[...path,...seq],hints={}
      const probe=await startWeb(browser,target,signal)
      try {
        const trial=await sequence(probe,steps,hints,profile,signal,true)
        let pending=false, learned=false
        if(trial.status==='PASS') {
          // 等待页面自身的同步事件及短时异步渲染，避免只采集点击当帧。
          let next=await snapshot(probe.page)
          if(['keyboard','activate'].includes(kind)&&next.state===state.state) {
            await pause(220)
            next=await snapshot(probe.page)
          }
          const novel=next.rows.find(n=>!state.rows.some(old=>old.key===n.key))
          if (next.state!==state.state) {
            edges.push({from:state.state,to:next.state,kind})
            if(depth+1<maxDepth && !seen.has(next.state) && novel)
              queue.push({path:[...steps],depth:depth+1})
          }
          if(novel) {
            hints[steps.length]=hint(novel)
            steps.push({action:'expect',...selector(novel)})
            learned=true
          }
          if(!novel && !seq.some(s=>assertion.has(s.action))) {
            if(await changedFeedback(probe,300)) {
              steps.push({action:'feedback'})
              learned=true
            } else pending=true
          }
        }
        steps.push({action:'layout'},{action:'errors'})
        add(steps,hints,kind,{learned,pending,probeStatus:trial.status,probeReason:trial.reason})
      } finally { await probe.shutdown() }
    }
  }
  return {cases,states:new Set([...seen,...edges.map(e=>e.to)]).size,edges,skipped,
    capped:cases.length>=maxCases || queue.length>0}
}
