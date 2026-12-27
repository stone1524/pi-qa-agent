import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { localOrigin } from '../web.mjs'
import { hash, startWeb, unsafe } from './explore.mjs'
import { windowsStep } from '../windows/windows.mjs'
import { androidStep } from '../android.mjs'

const isId=s=>typeof s==='string' && /^[A-Za-z0-9][\w-]{0,63}$/.test(s)
export function folder(parent,name) {
  const path=join(parent,name)
  if (!existsSync(path)) mkdirSync(path)
  if (!lstatSync(path).isDirectory()) throw Error('仅接受普通目录')
  return path
}
export function readJSON(file) {
  const stat=lstatSync(file)
  if(!stat.isFile()||stat.size>2*1024*1024) throw Error('配置必须是本地小型 JSON')
  try{return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))}
  catch{throw Error('无法解析 JSON 配置')}
}
export function writeJSON(file,value) {
  const temp=file+'.'+randomUUID()+'.tmp'
  writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx'})
  renameSync(temp,file)
}
export function storeDir(root) {
  const dir=folder(root,'.qa-auto')
  try{writeFileSync(join(dir,'.gitignore'), '*\n',{flag:'wx'})}catch(e){if(e.code!=='EEXIST')throw e}
  return dir
}
function validateTarget(t) {
  if (t?.kind==='web') {
    localOrigin(t.url)
    const url=new URL(t.url)
    if(url.search||url.hash||unsafe(decodeURIComponent(url.pathname))) throw Error('请使用无查询参数、无片段的本机普通测试页面')
    if(!['chrome','msedge','chromium'].includes(t.channel??'chrome')) throw Error('不支持此浏览器')
    for(const v of [t.width,t.height]) if(v!==undefined && (!Number.isInteger(v)||v<240||v>3000)) throw Error('视口尺寸超出 240 到 3000')
  } else if(t?.kind!=='demo') {
    if(t?.dedicated!==true || !(t.kind==='windows' && Number.isSafeInteger(t.pid) && t.title ||
        t.kind==='android' && t.serial && t.packageName)) throw Error('仅支持已登记的专用原生应用或本机网页')
  }
  return t
}
export function resolveTarget(root,ref) {
  if(typeof ref!=='string'||!ref.trim()) throw Error('请提供 demo、本机 URL 或目标名称')
  let config
  if(ref==='demo') config={target:{kind:'demo'},shareTree:true,allowVisual:true,allowModelImages:true}
  else if(/^https?:\/\//i.test(ref)) config={target:{kind:'web',url:new URL(ref).href}}
  else {
    if(!isId(ref)) throw Error('目标名无效')
    const dir=join(root,'qa-targets')
    if(!existsSync(dir)||!lstatSync(dir).isDirectory()||!existsSync(join(dir,ref+'.json'))) throw Error('未找到目标配置，请直接提供本机测试网址，或在 qa-targets 中登记目标')
    config=readJSON(join(dir,ref+'.json'))
  }
  const target=validateTarget(config.target)
  const web=target.kind==='demo'||target.kind==='web'
  if (config.devices!==undefined && (!Array.isArray(config.devices)||!config.devices.length||config.devices.length>8)) throw Error('设备数须在 1 到 8 之间')
  const defaults=web?[{name:'desktop'},{name:'phone',width:390,height:844,touch:true},{name:'tablet',width:768,height:1024,touch:true}]:[{name:'device'}]
  const devices=(config.devices??defaults).map((d,i)=>{
    const {name='device-'+i,...overrides}=d
    if (!isId(name) || !Object.keys(overrides).every(k=>(web?['width','height','touch']:target.kind==='windows'?['pid','title']:['serial']).includes(k))) throw Error('设备标识或覆盖字段出错')
    return {name,target:validateTarget({...target,...overrides})}
  })
  if (new Set(devices.map(d=>d.name)).size!==devices.length) throw Error('设备名称重复')
  // 命名目标可以在重启进程后继续重放旧套件。
  const targetId=hash([target.kind,ref==='demo'?'fixture':target.url??ref])
  return {config,target,devices,targetId,web}
}

export async function capture(browser,target,signal) {
  if (['web','demo'].includes(target.kind)) {
    const app=await startWeb(browser,target,signal)
    try {
      const page=app.page
      await page.evaluate(()=>document.fonts.ready)
      return await page.screenshot({animations:'disabled',mask:[page.locator('input,textarea,[contenteditable],[data-qa-private]')]})
    } finally {await app.shutdown()}
  }
  const temp=mkdtempSync(join(tmpdir(),'pi-visual-'))
  try {
    const path=join(temp,'frame.png')
    await (target.kind==='android'?androidStep:windowsStep)(target,{action:'capture',path})
    return readFileSync(path)
  } finally {rmSync(temp,{recursive:true,force:true})}
}
