import { setTimeout as pause } from 'node:timers/promises'
import { openWeb } from '../web.mjs'
import { fixture } from './fixture.mjs'
import { auditPage } from './accessibility.mjs'
import { activationKey, controlAssertions as assertion, hash, identity, observedChoice, sampleFor, samples, stateFields } from './steps.mjs'

export { hash }
export const unsafe = text => /delete|destroy|reset|erase|clear|remove|purge|refund|rename(?!d\b)|checkout|place.?order|confirm|sign.?in|sign.?out|log.?in|log.?out|buy|pay|password|upload|download|export|send|publish|share|invite|register|email|phone|auth|admin|token|secret|grant|install|删除|清除|重置|下单|付款|购买|取消订单|确认|登录|退出|口令|密码|授权|注册|支付|发送|发布|分享|邀请|手机号|邮箱|导出|下载|上传|验证码/i.test(text)
const benign = /^(?:(?:next|back|more|help|details?|info|view|show|hide|open|close|expand|collapse|search|preview|filter|sort|toggle|learn|previous|about|menu|read|settings|options|home|list|faq|tips|tab|advanced|apply|start|add|save|create|continue|done|cancel|select|check|submit|try|find|refresh|edit)\b|上一|下一|更多|帮助|详情|展开|收起|查看|显示|隐藏|打开|关闭|搜索|查询|预览|筛选|排序|切换|关于|菜单|选项|首页|列表|设置|新建|保存|添加|提交|继续|完成|取消|选择|检查|刷新|编辑)/i
const safeLabel = text => typeof text === 'string' && text.length > 0 && text.length <= 72 &&
  !unsafe(text) && !/[\p{Cc}@]|[0-9]{7}|https?:\/\/|\{\{/u.test(text)
const selector = n => n.id ? {id:n.id} : {role:n.role,name:n.name}
const hint = n => ({id:n.id,role:n.role,name:n.name})
const states = rows => hash(rows.map(n=>[n.id,n.role,n.name,n.checked,n.expanded,n.selected,n.pressed,n.currentChoice,n.invalid]))
export const defaultWaitMs = 850

// 未观察到目标时才重读。false 代表身份冲突等确定失败，不能重试操作。
async function observe(read, {waitMs=defaultWaitMs,signal,event}={}) {
  const deadline=performance.now()+waitMs
  while (true) {
    signal?.throwIfAborted()
    if (event) event.reads++
    const result=await read()
    if (result!==undefined) return result
    const left=deadline-performance.now()
    if (left<=0) return
    await pause(Math.min(left,50),undefined,{signal})
  }
}

// 只观察屏幕上可交互的控件及少量结果标记，不把正文、输入值、整棵树放进记录。
function readPage(page,onlyBusy=false) {
  return page.evaluate(onlyBusy => {
    const nodes = []
    let busy=false
    const normalize = v => (v || '').replace(/\s+/g,' ').trim()
    const referencedName=e=>normalize(e.getAttribute('aria-label')) ||
      (e.localName==='img'?e.getAttribute('alt'):normalize(e.innerText) || e.querySelector('title')?.textContent) ||
      e.getAttribute('title')
    const suppressed='[inert],[aria-hidden="true"],[hidden],[data-qa-private]'
    const privateText=e=>e.closest('[data-qa-private]') || e.querySelector('[data-qa-private]')
    const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' &&
      getComputedStyle(e).opacity !== '0' && !e.closest(suppressed)
    const candidates = 'button,input,textarea,select,a[href],[role],[data-testid],output,summary'
    const elements = new Set()
    function collect(root) {
      for (const e of root.querySelectorAll('*')) {
        if (e.getAttribute('aria-busy')==='true' && visible(e)) busy=true
        if (!onlyBusy && e.matches(candidates)) elements.add(e)
        if (e.shadowRoot && !e.closest(suppressed+',[aria-busy="true"]')) collect(e.shadowRoot)
        if (elements.size > 600 || (onlyBusy && busy)) break
      }
    }
    collect(document)
    for (const e of elements) {
      if (!visible(e) || e.matches(':disabled,[aria-disabled="true"]') || e.closest('[aria-busy="true"]')) continue
      const tag = e.localName, type = e.type
      if (tag==='select' && (e.multiple || e.size>1 || e.options.length>100)) continue
      if (tag === 'input' && !['text','checkbox','radio','search','submit','button'].includes(type)) continue
      if (e.closest('form')?.querySelector('input[type=password],input[type=file],[data-qa-private]')) continue
      const role = e.getAttribute('role') || (tag==='button' || ['submit','button'].includes(type) ? 'button' :
        tag==='a' ? 'link' : ['checkbox','radio'].includes(type) ? type : type==='search' ? 'searchbox' :
        tag==='select' ? 'combobox' : tag==='input'||tag==='textarea' ? 'textbox' : tag==='output' ? 'status' : 'generic')
      // ID 引用仅在所属文档或 ShadowRoot 内解析。名称来源触及私密内容时整项跳过。
      const root=e.getRootNode()
      const refs=[...new Set(normalize(e.getAttribute('aria-labelledby')).split(' '))]
        .filter(Boolean).map(id=>root.getElementById(id)).filter(Boolean)
      const labels=Array.from(e.labels??[])
      if (refs.some(privateText) || labels.some(privateText) || e.querySelector('[data-qa-private]')) continue
      const byRef=normalize(refs.map(referencedName).join(' '))
      const label=normalize(labels.map(l=>{
        if (!l.querySelector('select,textarea')) return l.innerText
        const copy=l.cloneNode(true)
        for (const child of copy.querySelectorAll('select,textarea')) child.remove()
        return copy.textContent
      }).join(' '))
      const name = normalize(byRef || normalize(e.getAttribute('aria-label')) || label ||
        (tag==='input' && ['button','submit'].includes(type) ? e.value : '') ||
        (['status','alert','generic','combobox','textbox','searchbox'].includes(role) ? '' : e.innerText))
      const id = e.getAttribute('data-testid') || ''
      const href = role==='link' ? e.getAttribute('href') : null
      const blocked = (role==='link' && (!href || e.target || e.download || e.hasAttribute('download') ||
        new URL(e.href || href, document.baseURI).origin !== location.origin)) ||
        !!e.closest('[contenteditable=true]') || e.readOnly || e.maxLength===0 ||
        e.getAttribute('aria-readonly')==='true' || /password|username|email|cc-|one-time|tel/.test(e.autocomplete || '')
      const aria=field=>{
        const v=e.getAttribute('aria-'+field)
        return v==='true'?true:v==='false'?false:undefined
      }
      nodes.push({role,id,name,blocked,labelled:refs.length>0,
        meta:[href,e.name,e.id,e.getAttribute('title'),e.getAttribute('formaction'),e.getAttribute('aria-label')].join(' '),
        options:tag==='select' && role==='combobox' ? Array.from(e.options)
          .filter(o=>o.value && !o.matches(':disabled') && !o.closest('[hidden],[data-qa-private]'))
          .map(o=>({index:o.index,label:o.label,value:o.value,selected:o.selected})) : undefined,
        form: e.form ? [...document.forms].indexOf(e.form) : -1, required:!!e.required,
        maxLength:e.maxLength, missing:e.validity?.valueMissing,
        invalid:e.validity ? !e.validity.valid : undefined,
        checked:['checkbox','radio','switch'].includes(role) ?
          (['radio','checkbox'].includes(type) ? e.checked : aria('checked')) : undefined,
        selected:role==='tab'?aria('selected'):undefined,
        pressed:role==='button'?aria('pressed'):undefined, expanded:aria('expanded')})
    }
    return {raw:nodes,truncated:elements.size>600,busy}
  },onlyBusy)
}

export async function snapshot(page) {
  const {raw,truncated,busy}=await readPage(page)
  const rows = [], ids=new Map(), names=new Map()
  const byName=n=>JSON.stringify([n.role,n.name])
  for (const n of raw) {
    if (n.id) ids.set(n.id,(ids.get(n.id)??0)+1)
    const key=byName(n)
    names.set(key,(names.get(key)??0)+1)
  }
  for (const {blocked,meta,options,...n} of raw) {
    if (blocked || unsafe(meta) || (n.name && !safeLabel(n.name)) || (n.id && !safeLabel(n.id))) continue
    if (n.id ? ids.get(n.id)!==1 : !n.name || names.get(byName(n))!==1) continue
    if (options) {
      const choices=options.filter(o=>safeLabel(o.label) && safeLabel(o.value))
        .map(o=>({key:hash([o.label,o.value]),index:o.index,selected:o.selected}))
      const keys=new Set(), duplicates=new Set()
      for (const {key} of choices) keys.has(key)?duplicates.add(key):keys.add(key)
      n.choices=choices.filter(o=>!duplicates.has(o.key))
      n.currentChoice=n.choices.find(o=>o.selected)?.key
      n.choice=n.choices.find(o=>!o.selected)?.key
    }
    const edit = ['textbox','searchbox'].includes(n.role)
    const allowed = edit || !!n.choice || ['checkbox','switch'].includes(n.role) ||
      (n.role==='radio' && n.checked===false) || (n.role==='tab' && n.selected!==true) ||
      (['link','button','menuitem'].includes(n.role) && benign.test(n.name))
    rows.push({...n,edit,allowed,key:hash([n.role,n.name,n.id])})
  }
  return {rows,count:raw.length,skipped:raw.length-rows.filter(n=>n.allowed).length,state:states(rows),truncated,busy}
}

export async function initialSnapshot(page,options) {
  let state
  await observe(async()=>{
    state=await snapshot(page)
    if (!state.busy && state.rows.some(n=>n.allowed)) return true
  },options)
  return state
}

export async function startWeb(browser,target,signal) {
  signal?.throwIfAborted()
  const app=await openWeb(target,target.kind==='demo'?fixture:null,{browser,explore:true,unsafe})
  const close=()=>app.close().catch(()=>{})
  signal?.addEventListener('abort',close,{once:true})
  if (signal?.aborted) { await close(); signal.throwIfAborted() }
  app.shutdown=async()=>{signal?.removeEventListener('abort',close);await close()}
  return app
}

function intentions(rows,profile) {
  const list=[]
  for (const n of rows) {
    if (!n.allowed) continue
    const emit=(kind,seq)=>{
      const checks=seq.filter(s=>assertion.has(s.action)).map(s=>s.action)
      list.push({key:n.key,kind,seq,checks:checks.length?checks:[kind]})
    }
    const step=(action,extra={})=>({action,...selector(n),...extra})
    if (n.choice) {
      emit('choice',[step('choose',{option:n.choice}),step('checkChoice',{option:n.choice})])
    } else if (n.edit) {
      const value=sampleFor(n,profile)
      if (n.required && profile==='novice')
        emit('required',n.missing?[step('nativeValid')]:[step('empty'),step('nativeValid')])
      emit('input',[step('fill',{value}),step('checkValue',{value})])
      if (profile==='keyboard') emit('focus',[step('focused')])
    } else {
      const setup=n.form < 0 ? [] : rows.filter(q=>q.form===n.form&&q.edit&&q.allowed)
        .map(q=>({action:'fill',...selector(q),value:sampleFor(q,profile)}))
      const viaKey=profile==='keyboard' && activationKey(n.role)
      const press=viaKey?step('press',{key:viaKey}):step('click')
      const seq=[...setup,press]
      for (const [action,field] of stateFields) {
        if (n[field]!==undefined) seq.push(step(action,{[field]:!n[field]}))
      }
      emit(viaKey?'keyboard':'activate',seq)
    }
  }
  return list
}

// 扫描与执行使用同一套动作规划，候选仅携带静态检查名，不暴露定位器和样本。
export function candidatesFor(rows,profile,shareTree) {
  const candidates=new Map(rows.map(n=>[n.key,{
    key:n.key,role:n.role,required:n.required,expanded:n.expanded,checks:[],
    ...(shareTree?{name:n.name}:{})
  }]))
  for (const {key,checks} of intentions(rows,profile)) candidates.get(key).checks.push(...checks)
  return [...candidates.values()]
}

// 先尊重 Pi 指定的候选。预算不足时让不同检查类型都有机会，同类保持发现顺序。
function nextIntent(queue,remaining,prefer,attempts) {
  const limited=queue.length>remaining
  function rank(item) {
    const requested=prefer.indexOf(item.key)
    if (requested>=0) return requested
    if (!limited) return prefer.length
    const type=item.checks[0]
    const priority=type==='nativeValid'?0:type==='expanded' && item.seq.some(s=>s.expanded===true)?1:2
    return prefer.length+(attempts.get(type)??0)*3+priority
  }
  let best=0,score=rank(queue[0])
  for(let i=1;i<queue.length;i++) {
    const value=rank(queue[i])
    if (value<score) {best=i;score=value}
  }
  const [chosen]=queue.splice(best,1)
  for (const check of chosen.checks) attempts.set(check,(attempts.get(check)??0)+1)
  return chosen
}

const findRow=(rows,s)=>rows.filter(n=>s.id?n.id===s.id:n.role===s.role&&n.name===s.name)
const nonLocator = new Set(['layout','tree','errors'])
async function feedback(page) {
  const text=await page.evaluate(()=>Array.from(document.querySelectorAll('output,[role=status],[role=alert],[aria-live]'))
    .filter(n=>n.getClientRects().length && !n.closest('[data-qa-private],[hidden]'))
    .slice(0,15).map(n=>n.innerText.trim().slice(0,300)).filter(Boolean))
  return text.length?hash(text):null
}
async function feedbackChanged(app) {
  const current=await feedback(app.page)
  return current && current!==app.before ? true : undefined
}
function permitted(n,s) {
  if (s.action==='expect') return true
  if (s.action==='choose' || s.action==='checkChoice') return !!n.choices
  if (stateFields.has(s.action)) return typeof s[stateFields.get(s.action)]==='boolean'
  if (!n.allowed) return false
  if (s.action==='empty') return n.edit && n.required
  if (['fill','checkValue'].includes(s.action)) return n.edit && samples.includes(s.value)
  if (s.action==='press') return ['Space','Enter'].includes(s.key)
  return ['click','nativeValid','focused'].includes(s.action)
}

async function locate(page,s,h,event) {
  delete event.state
  delete event[observedChoice]
  // 缺失和状态变化可以继续观察。确定的歧义、身份冲突或不受支持的动作立即停止。
  const stop=code=>{event.diagnostic=code;return false}
  const wait=code=>{event.diagnostic=code}
  const {rows,busy}=await snapshot(page)
  let hits=findRow(rows,s)
  let replacement
  if (!hits.length) {
    if (busy) return wait('updating')
    const original=s.id?page.getByTestId(s.id):page.getByRole(s.role,{name:s.name,exact:true})
    const count=await original.count()
    if (count>1) return stop('ambiguous')
    if (count) return wait('unavailable')
    if (!s.id || !h?.name || !h.role) return wait('missing')
    hits=rows.filter(n=>n.name===h.name && n.role===h.role)
    const matches=await page.getByRole(h.role,{name:h.name,exact:true}).count()
    if (hits.length>1 || matches>1) return stop('ambiguous')
    if (!hits.length || !matches) return wait(matches?'unavailable':'missing')
    replacement=selector(hits[0])
  }
  if (hits.length!==1) return stop('ambiguous')
  const n=hits[0]
  if (s.identity && identity(n)!==s.identity) return stop('identity-changed')
  if (h && (n.role!==h.role || n.name!==h.name)) return stop('identity-changed')
  if (!permitted(n,s)) return stop('unsupported')
  const loc=n.id?page.getByTestId(n.id):page.getByRole(n.role,{name:n.name,exact:true})
  const count=await loc.count()
  if (count>1) return stop('ambiguous')
  if (!count || !await loc.isVisible()) return wait('unavailable')
  if (n.id && n.labelled && n.role!=='generic' &&
      await loc.and(page.getByRole(n.role,{name:n.name,exact:true})).count()!==1) return stop('identity-changed')
  if (s.action==='nativeValid' && !(await loc.evaluate(e=>e.required && e.validity?.valueMissing===true))) return wait('state-mismatch')
  const field=stateFields.get(s.action)
  if (field && typeof n[field]==='boolean') event.state={expected:s[field],actual:n[field]}
  if (field && n[field]!==s[field]) return wait('state-mismatch')
  if (s.action==='choose' && !n.choices.some(o=>o.key===s.option)) return wait('option-missing')
  if (s.action==='checkChoice' && (!s.option || n.currentChoice!==s.option)) {
    if (n.currentChoice) event[observedChoice]=n.currentChoice
    return wait('state-mismatch')
  }
  if (s.action==='checkValue') {
    const value=await loc.inputValue()
    if (value!==s.value) {
      // 仅区分空值和预定义样本，不能由两个未知的错误值推断同一缺陷。
      if (value==='') event.state={empty:true}
      else if (samples.includes(value)) event.state={sample:samples.indexOf(value)}
      return wait('state-mismatch')
    }
  }
  delete event.diagnostic
  return {loc,n,replacement}
}

export async function act(app,s,h,profile,repairs,index,options={}) {
  const {page}=app
  const {event={}}=options
  if (s.action==='feedback') {
    const changed=await observe(()=>feedbackChanged(app),options)
    if (!changed) event.diagnostic='feedback-unchanged'
    return changed
  }
  if (nonLocator.has(s.action)) {
    const step={action:s.action}
    if (s.action==='layout' && Number.isSafeInteger(s.tolerance) && s.tolerance>=0) step.tolerance=s.tolerance
    const res=await app.perform(step)
    if (!res.ok && s.action==='layout') {
      app.evidence={overflowPx:res.overflow}
      event.diagnostic='layout-overflow'
    }
    if (!res.ok && s.action==='errors') app.evidence={js:res.js,console:res.console,http:res.http}
    return s.action==='tree'?res.count>0:res.ok
  }
  const found=await observe(()=>locate(page,s,h,event),options)
  if (!found) return false
  const {loc,n,replacement}=found
  if (replacement) repairs.push({step:index+1,from:s.id,to:replacement})
  if (options.learn && !h) options.learn[index]=hint(n)
  if (s.action==='focused') {
    for(let i=0;i<=15;i++) {
      if (await loc.evaluate(e=>e.matches(':focus'))) return true
      if (i<15) await page.keyboard.press('Tab')
    }
    event.diagnostic='focus-unreached'
    return false
  }
  if (assertion.has(s.action)) return true
  // 激活动作一律只执行一次，后续只等待可观察的结果。
  options.signal?.throwIfAborted()
  if (['click','press'].includes(s.action)) app.before=await feedback(page)
  // 操作使用 openWeb 的统一超时。waitMs 只控制状态观察，操作超时后不补发。
  if (s.action==='fill' || s.action==='empty') await loc.fill(s.action==='empty'?'':s.value)
  else if (s.action==='choose') await loc.selectOption({index:n.choices.find(o=>o.key===s.option).index})
  else if (s.action==='press') await loc.press(s.key)
  else if (profile==='mobile') await loc.tap()
  else await loc.click()
  // 跨过一次完整绘制，之后按实际断言等待。后台页暂停绘制时仍有上限。
  await page.evaluate(()=>new Promise(resolve=>{
    const timer=setTimeout(resolve,120)
    requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve()}))
  }))
  return true
}

async function readyForCheck(page,options,event,notBefore) {
  // 无障碍扫描还要观察没有名称和定位器的内容，不能仅以首个可交互控件出现为准。
  const left=notBefore-performance.now()
  if (left>0) await pause(Math.ceil(left),undefined,{signal:options.signal})
  return observe(async()=>!(await readPage(page,true)).busy || undefined,{...options,event})
}

const effects=new Set(['click','press','choose','fill','empty'])
async function sequence(app,steps,hints,profile,options) {
  const repairs=[], timeline=[]
  const renderWindow=steps.some(s=>s.action==='accessibility')?(options.waitMs??defaultWaitMs):0
  let lastChange=performance.now()
  let accessibility
  for (const [i,s] of steps.entries()) {
    options.signal?.throwIfAborted()
    const start=performance.now()
    const event={action:s.action,reads:0}
    let failure
    try {
      if ((s.action==='layout' || s.action==='accessibility') &&
          !await readyForCheck(app.page,options,event,lastChange+renderWindow)) {
        event.diagnostic='updating'
        failure={status:'REVIEW',reason:'page-updating'}
      } else if (s.action==='accessibility') {
        const scan=await auditPage(app.page,options.signal)
        accessibility=scan.accessibility
        if (scan.status!=='PASS') failure=scan
      } else if (!await act(app,s,hints[i],profile,repairs,i,{...options,event}))
        failure=event.diagnostic==='updating'?{status:'REVIEW',reason:'page-updating'}:
          {status:'FAIL',reason:'failed-'+s.action,evidence:app.evidence}
    } catch (error) {
      options.signal?.throwIfAborted()
      // 未完成的浏览器指令没有可靠的断言结果。明确观察到的不符已由上面的分支处理。
      event.diagnostic=app.page.isClosed()?'page-closed':error?.name==='TimeoutError'?'action-timeout':'action-error'
      failure={status:'BLOCKED',reason:'action-'+s.action}
    }
    event.durationMs=Math.round(performance.now()-start)
    event.status=failure?.status??(repairs.at(-1)?.step===i+1?'REVIEW':'PASS')
    timeline.push(event)
    if (failure) return {...failure,step:i+1,diagnostic:event.diagnostic,repairs,timeline}
    if (effects.has(s.action) || s.action==='focused') lastChange=performance.now()
  }
  const verdict=repairs.length?{status:'REVIEW',reason:'locator-changed',step:repairs[0].step}:{status:'PASS'}
  return {...verdict,repairs,timeline,accessibility}
}

export async function replayWeb(browser,target,c,profile,signal,waitMs) {
  const start=performance.now()
  const app=await startWeb(browser,target,signal)
  try {
    const result=await sequence(app,c.steps,c.hints??{},profile,{signal,waitMs})
    const lastAction=c.steps.findLastIndex(s=>effects.has(s.action))
    const unverified=lastAction>=0 && !c.steps.slice(lastAction+1).some(s=>assertion.has(s.action)||s.action==='feedback')
    if (result.status==='PASS' && (c.pending || unverified))
      Object.assign(result,{status:'REVIEW',reason:'no-observable-result',step:lastAction+1})
    return {...result,durationMs:Math.round(performance.now()-start)}
  } finally { await app.shutdown() }
}

async function outcome(app,state,seq,options) {
  const known=new Set(state.rows.map(n=>n.key))
  const hasAssertion=seq.some(s=>assertion.has(s.action))
  const opens=seq.some(s=>s.action==='expanded' && s.expanded)
  const activated=seq.some(s=>['click','press','choose'].includes(s.action))
  const settleUntil=performance.now()+300
  let next,novel,feedbackSeen,truncated=false
  await observe(async()=>{
    next=await snapshot(app.page)
    truncated ||= next.truncated
    if (next.busy) {
      novel=feedbackSeen=undefined
      return
    }
    const added=next.rows.filter(n=>!known.has(n.key))
    novel=added.find(n=>n.allowed)??added[0]
    if (novel?.allowed || !activated) return true
    // “加载中”之类的即时反馈不能遮蔽后续可操作控件。只在初探给界面留出稳定时间。
    feedbackSeen=!hasAssertion && !novel && await feedbackChanged(app)
    if ((novel || feedbackSeen || (hasAssertion && !opens)) && performance.now()>=settleUntil) return true
  },options)
  return {next,novel,truncated,feedback:feedbackSeen,pending:!hasAssertion && !novel && !feedbackSeen}
}

export async function discover(browser,target,{profile='novice',maxCases=10,maxDepth=3,prefer=[],signal,waitMs,accessibility=false,onProbeFailure}) {
  const cases=[],seen=new Set(),edges=[],queue=[],scheduled=new Set(),limited=new Map()
  const probes=new Map()
  const attempts=new Map()
  const checks=[{action:'layout'},{action:'errors'}]
  if (accessibility) checks.push({action:'accessibility'})
  const options={signal,waitMs}
  let skipped=0, truncated=false, attempted=0, busy=false
  function add(steps,hints,kind,extra={},timeline) {
    const id='auto-'+hash(steps).slice(0,12)
    if (cases.some(c=>c.id===id)) return
    cases.push({id,kind,steps,hints,...extra})
    if (timeline) probes.set(id,timeline)
    if (extra?.probeStatus==='FAIL') onProbeFailure?.(cases.at(-1),timeline)
  }

  // 仅统计已观察到的唯一控件动作。发现更短的可行路径后可解除先前的限制。
  function plan(state,path=[],prefix={},depth=0) {
    busy ||= state.busy
    if (seen.has(state.state)) return
    seen.add(state.state)
    skipped+=state.skipped
    truncated ||= state.truncated
    for (const {key,kind,seq,checks:types} of intentions(state.rows,profile)) {
      const mark=key+kind
      if(scheduled.has(mark)) continue
      if(depth>=maxDepth || path.length+seq.length+checks.length+1>40) {
        if(!limited.has(mark)) limited.set(mark,depth>=maxDepth?'depth':'steps')
        continue
      }
      limited.delete(mark)
      scheduled.add(mark)
      queue.push({state,path,prefix,depth,key,kind,seq,checks:types})
    }
  }

  add(checks,{},'page')
  const initial=await startWeb(browser,target,signal)
  try {
    plan(await initialSnapshot(initial.page,options))
  } finally {await initial.shutdown()}
  while(queue.length && cases.length<maxCases) {
    const {state,path,prefix,depth,kind,seq}=nextIntent(queue,maxCases-cases.length,prefer,attempts)
    const steps=[...path,...seq],hints={...prefix}
    for (const [i,s] of seq.entries()) {
      const [row]=findRow(state.rows,s)
      if(row) hints[path.length+i]=hint(row)
    }
    const probe=await startWeb(browser,target,signal)
    try {
      attempted++
      const trial=await sequence(probe,steps,hints,profile,{...options,learn:hints})
      let pending=false, learned=false
      if(trial.status==='PASS') {
        const result=await outcome(probe,state,seq,options)
        const {next,novel}=result
        busy ||= next.busy
        truncated ||= result.truncated
        pending=result.pending
        if(novel) {
          hints[steps.length]=hint(novel)
          steps.push({action:'expect',...selector(novel)})
          learned=true
        } else if(result.feedback) {
          steps.push({action:'feedback'})
          learned=true
        }
        if (next.state!==state.state) {
          edges.push({from:state.state,to:next.state,kind})
          // 只复用观察结果做规划，每条子路径仍在全新的浏览器上下文逐步验证。
          plan(next,[...steps],hints,depth+1)
        }
      }
      steps.push(...checks)
      add(steps,hints,kind,{learned,pending,probeStatus:trial.status,probeReason:trial.reason,probeStep:trial.step,
        probeRepairs:trial.repairs.length?trial.repairs:undefined},trial.timeline)
    } finally { await probe.shutdown() }
  }
  const limits={cases:queue.length,depth:0,steps:0}
  for (const reason of limited.values()) limits[reason]++
  const remaining=queue.length+limited.size
  const coverage={discovered:attempted+remaining,attempted,remaining,limits,truncated,...(busy?{busy}: {})}
  return {cases,probes,states:seen.size,edges,skipped,coverage,capped:remaining>0||truncated||busy}
}
