// Run on Windows with Node 22+, Pi 1.5.0 and Chrome. Optional first argument: Pi's installed CLI JS file.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const here = dirname(fileURLToPath(import.meta.url))
const cli = process.argv[2] ? resolve(process.argv[2]) :
  join(process.env.USERPROFILE, '.pi/agent/install/releases/1.5.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
assert.ok(existsSync(cli), 'Missing Pi CLI. Pass the absolute path of the installed dist/bundle/cli.js')
const scratch = mkdtempSync(join(here, 'temp-rpc-'))
const agent = join(scratch,'agent')
const project = join(scratch,'project')
const home = join(scratch,'home')
for (const f of [agent, project, home,join(home,'AppData'),join(home,'AppData/Local'),join(home,'AppData/Roaming')]) mkdirSync(f)
const env = {
  HOME:home, USERPROFILE:home, LOCALAPPDATA:join(home,'AppData/Local'), APPDATA:join(home,'AppData/Roaming'),
  TEMP:scratch, TMP:scratch, PI_CODING_AGENT_DIR:agent, PI_OFFLINE:'1',
  PI_SKIP_VERSION_CHECK:'1', PI_TELEMETRY:'0', PI_QA_FIXTURE:'local-integration',
  PATH:[dirname(process.execPath),process.env.SystemRoot,join(process.env.SystemRoot,'System32')].join(';')
}
for (const key of ['SystemRoot','windir','ComSpec','ProgramFiles','ProgramFiles(x86)','ProgramW6432','SystemDrive','PATHEXT','ProgramData','ALLUSERSPROFILE','CommonProgramFiles','CommonProgramW6432','PROCESSOR_ARCHITECTURE','OS'])
  if (process.env[key]) env[key] = process.env[key]
const args = [cli,'--mode','rpc','--no-session','--no-extensions','--no-builtin-tools','--no-mcp',
  '--no-skills','--no-prompt-templates','--no-themes','--no-context-files','--no-approve',
  '-e',join(here,'offline-provider.ts'),'-e',join(here,'../extension.ts'),
  '--append-system-prompt',join(here,'../agent.md'),'--provider','qa-local-fixture','--model','fixture-vision']
const proc = spawn(process.execPath,args,{env,cwd:project,windowsHide:true})
const done = new Promise(resolve => proc.once('close', resolve))
let stderr = '', calls = 0, toolOK = 0
const receipts = []
proc.stderr.on('data', d => stderr = (stderr + d).slice(-500))
proc.stdin.on('error', () => {})
function send(type, data={}) { proc.stdin.write(JSON.stringify({type,...data}) + '\n') }

const timeout = setTimeout(() => proc.kill(), 45000)
try {
  const lines = createInterface({input:proc.stdout})
  send('get_state')
  for await (const line of lines) {
    if (!line.startsWith('{')) continue
    const ev = JSON.parse(line)
    if (ev.type === 'response') {
      assert.ok(ev.success, String(ev.error).slice(0,200))
      if (ev.command === 'get_state') {
        assert.equal(ev.data.model?.provider,'qa-local-fixture')
        assert.equal(ev.data.model.id,'fixture-vision')
        console.log('Pi RPC ready with isolated in-memory fixture')
        send('prompt',{message:'OFFLINE_SCAN'})
      }
    }
    if (ev.type === 'extension_ui_request' && ev.notifyType === 'error') throw Error(ev.message.slice(0,160))
    if (ev.type === 'tool_execution_start') {
      assert.equal(ev.toolName,'qa_auto')
      if (!calls) assert.deepEqual(ev.args,{action:'scan',ref:'demo'})
      else {
        assert.equal(ev.args.action,'explore')
        assert.equal(ev.args.prefer.length,1)
      }
      calls++
    }
    if (ev.type === 'tool_execution_end') {
      assert.equal(ev.toolName,'qa_auto')
      assert.ok(!ev.isError,ev.result?.content?.[0]?.text?.slice(0,180))
      assert.equal(ev.result.details.status,'PASS',ev.result.details.reason)
      if (!toolOK) assert.ok(ev.result.details.candidates.length > 0)
      else {
        const details=ev.result.details
        const suite=JSON.parse(readFileSync(join(dirname(details.file),'suite.json'),'utf8'))
        assert.equal(details.generated,3)
        assert.equal(suite.cases[1].steps[0].id,'panel')
      }
      toolOK++
    }
    if (ev.type === 'message_end' && ev.message.role === 'assistant') {
      if (ev.message.stopReason === 'error') throw Error(String(ev.message.errorMessage).slice(0,200))
      const text = ev.message.content.find(c => c.type === 'text')?.text
      if (text) receipts.push(text)
    }
    if (ev.type === 'agent_end') {
      if (receipts.length === 1) {
        assert.equal(receipts[0],'REPLAYED 3')
        assert.equal(calls,2)
        assert.equal(toolOK,2)
        console.log(receipts[0])
        await sleep(150)
        send('prompt',{message:'/qa vision demo'})
      } else if (receipts.length === 2) {
        assert.match(receipts[1],/^PNG_RECEIVED [1-9]\d*x[1-9]\d* [1-9]\d*$/)
        console.log(receipts[1])
        break
      } else throw Error('Expected one fixture response per turn')
    }
  }
  assert.equal(receipts.length,2,'Incomplete RPC check. ' + stderr)
  assert.equal(toolOK,2)
  console.log('PASS · real Pi tool round trip and vision payload, no live model')
} finally {
  clearTimeout(timeout)
  proc.stdin.end()
  if (proc.exitCode === null) proc.kill()
  await done
  assert.equal(dirname(scratch),here)
  rmSync(scratch,{recursive:true,force:true,maxRetries:5})
}
