import { messages } from './messages.mjs'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
export { writeJSON } from './storage.mjs'
import { localOrigin } from '../web.mjs'
import { hash, startWeb, unsafe } from './explore.mjs'
import { windowsStep } from '../windows/windows.mjs'
import { androidStep } from '../android.mjs'

const isId=s=>typeof s==='string' && /^[A-Za-z0-9][\w-]{0,63}$/.test(s)
export function folder(parent,name) {
  const path=join(parent,name)
  try {mkdirSync(path)} catch (e) {if (e.code!=='EEXIST') throw e}
  if (!lstatSync(path).isDirectory()) throw Error(messages.directory)
  return path
}
export function readJSON(file) {
  const stat=lstatSync(file)
  if(!stat.isFile()||stat.size>2*1024*1024) throw Error(messages.jsonFile)
  try{return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))}
  catch{throw Error(messages.parse)}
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
    if(url.search||url.hash||unsafe(decodeURIComponent(url.pathname))) throw Error(messages.url)
    if(!['chrome','msedge','chromium'].includes(t.channel??'chrome')) throw Error(messages.browser)
    for(const v of [t.width,t.height]) if(v!==undefined && (!Number.isInteger(v)||v<240||v>3000)) throw Error(messages.viewport)
  } else if(t?.kind!=='demo') {
    if(t?.dedicated!==true || !(t.kind==='windows' && Number.isSafeInteger(t.pid) && t.title ||
        t.kind==='android' && t.serial && t.packageName)) throw Error(messages.target)
  }
  return t
}
export function resolveTarget(root,ref) {
  if(typeof ref!=='string'||!ref.trim()) throw Error(messages.reference)
  let config
  if(ref==='demo') config={target:{kind:'demo'},shareTree:true,allowVisual:true,allowModelImages:true}
  else if(/^https?:\/\//i.test(ref)) config={target:{kind:'web',url:new URL(ref).href}}
  else {
    if(!isId(ref)) throw Error(messages.name)
    const dir=join(root,'qa-targets')
    if(!existsSync(dir)||!lstatSync(dir).isDirectory()||!existsSync(join(dir,ref+'.json'))) throw Error(messages.missing)
    config=readJSON(join(dir,ref+'.json'))
  }
  const target=validateTarget(config.target)
  const web=target.kind==='demo'||target.kind==='web'
  if (config.devices!==undefined && (!Array.isArray(config.devices)||!config.devices.length||config.devices.length>8)) throw Error(messages.deviceCount)
  const defaults=web?[{name:'desktop'},{name:'phone',width:390,height:844,touch:true},{name:'tablet',width:768,height:1024,touch:true}]:[{name:'device'}]
  const devices=(config.devices??defaults).map((d,i)=>{
    const {name='device-'+i,...overrides}=d
    if (!isId(name) || !Object.keys(overrides).every(k=>(web?['width','height','touch']:target.kind==='windows'?['pid','title']:['serial']).includes(k))) throw Error(messages.device)
    return {name,target:validateTarget({...target,...overrides})}
  })
  if (new Set(devices.map(d=>d.name)).size!==devices.length) throw Error(messages.duplicateDevice)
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
