import test from 'node:test'
import assert from 'node:assert/strict'
import { exploreNative, replayNative } from '../auto/native.mjs'

// All platform calls are simulated, including invalid targets and failure paths.
const windows = { kind: 'windows', pid: 2147483647, title: 'Mock', dedicated: true }
const android = { kind: 'android', serial: 'mock', packageName: 'org.example.qa', dedicated: true }
const btn = (name, id, extra) => ({ role: 'Button', name, id, width: 70, height: 22, ...extra })
const droid = (name, id) => btn(name, 'org.example.qa:id/' + id,
  {role: 'android.widget.Button', clickable: true, enabled: true})
function mock(...pages) {
  const calls = []
  let index = 0
  return { calls, async run(target, step) {
    calls.push(step)
    if (step.action === 'tree') return { nodes: pages[index] }
    assert.equal(step.action, 'click')
    index++
    return { clicked: true }
  } }
}
const home = [btn('About', 'openInfo'), btn('Save', 'save'), btn('user@example.invalid', '')]
const info = [btn('Help', 'help'), btn('user@example.invalid', 'emailField')]
const help = [btn('Overview', 'overviewLink')]

test('only configured, dedicated targets and bounded case counts may start observations', async () => {
  const env = mock(home)
  for (const t of [{}, {...windows, dedicated: false}, {...android, kind: 'web'}])
    assert.equal((await exploreNative(t, {}, env.run)).status, 'BLOCKED')
  for (const maxCases of [0, 31, 1.5, '2'])
    assert.equal((await exploreNative(windows, {maxCases}, env.run)).status, 'BLOCKED')
  assert.equal(env.calls.length, 0)
})

test('observations generate deterministic, replayable assertions and keep arbitrary labels private', async () => {
  const env = mock(home)
  const result = await exploreNative(windows, {}, env.run)
  assert.equal(result.status, 'PASS')
  assert.equal(result.clicks, 0)
  assert.ok(env.calls.length >= 2 && env.calls.every(s => s.action === 'tree'))
  assert.equal(result.cases.length, 2)
  assert.doesNotMatch(JSON.stringify(result), /example.invalid/)
  const [c] = result.cases
  assert.deepEqual(c.steps, [{action:'tree'}, {action:'expect',id:'openInfo'}])
  assert.deepEqual(c.hints[1], {role:'Button', name:'About'})
  assert.equal((await exploreNative(windows, {}, env.run)).cases[0].id, c.id)
  assert.equal((await replayNative(windows, c.steps, {}, env.run)).status, 'PASS')
})

test('observations re-check existence and never accept empty coverage', async () => {
  const env = mock([btn('user@example.invalid','')])
  assert.equal((await exploreNative(windows, {}, env.run)).status, 'BLOCKED')
  let reads = 0
  const gone = await exploreNative(windows, {}, async () => ({nodes: ++reads === 1 ? home : info}))
  assert.equal(gone.status, 'FAIL')
  assert.equal(gone.cases[0].status, 'FAIL')
  const limited = mock(Array.from({length: 38}, (_,i) => btn('Synthetic', 'control' + i)))
  assert.equal((await exploreNative(windows, {}, limited.run)).cases.length, 6)
  assert.equal((await exploreNative(windows, { maxCases: 30 }, limited.run)).cases.length, 30)
})

test('interactive exploration follows newly observed navigation and replays from the initial state', async () => {
  const env = mock(home, info, help)
  const options = {interact:true, maxCases:2}
  const result = await exploreNative(windows, options, env.run)
  assert.equal(result.status, 'PASS')
  assert.equal(result.clicks, 2)
  const c = result.cases[1]
  assert.deepEqual(c.steps.filter(s => s.action === 'click').map(s => s.id), ['openInfo','help'])
  assert.deepEqual(c.steps.at(-1), {action:'expect',id:'overviewLink'})
  assert.doesNotMatch(JSON.stringify(result), /example.invalid|emailField/)
  const replay = mock(home, info, help)
  assert.equal((await replayNative(windows, c.steps, {}, replay.run)).status, 'BLOCKED')
  assert.equal(replay.calls.length, 0)
  assert.equal((await replayNative(windows, c.steps, { ...options,hints:c.hints }, replay.run)).status, 'PASS')
  const missing = mock(home,info,info)
  assert.equal((await replayNative(windows, c.steps, options, missing.run)).status, 'FAIL')
})

test('Android clicks require enabled clickable buttons with explicit navigation labels', async () => {
  const env = mock([droid('提交','commit'), {...droid('About','about'), enabled:false},
    {...droid('Help','help'), clickable:false}, droid('详情','details')], [droid('预览','preview')])
  const result = await exploreNative(android,{interact:true,maxCases:1},env.run)
  assert.equal(result.status, 'PASS')
  assert.deepEqual(env.calls.filter(s => s.action === 'click'), [
    { action:'click', id:'org.example.qa:id/details' }
  ])
})

test('a save button can be asserted but never invoked by autonomous exploration', async () => {
  const env = mock([btn('Save','saveTask')])
  const result = await exploreNative(windows, {interact:true}, env.run)
  assert.equal(result.status,'PASS')
  assert.equal(result.clicks,0)
  assert.deepEqual(result.cases[0].steps.at(-1), {action:'expect',id:'saveTask'})
  assert.ok(env.calls.every(s => s.action === 'tree'))
})

test('ambiguous labels, changed identities, hidden and unsafe buttons are not clicked', async () => {
  const env = mock([btn('Help',''), btn('Help',''), btn('About','deleteFile'),
    btn('购买','button'), btn('Details','hidden',{width:0}), btn('Next','next')])
  await exploreNative(windows, {interact:true}, env.run)
  assert.ok(env.calls.every(s => s.action === 'tree'))
  const drift = mock([btn('Delete','openInfo')])
  const result = await replayNative(windows,[{action:'click',id:'openInfo'},
    {action:'expect',id:'details'}],{interact:true},drift.run)
  assert.equal(result.status, 'BLOCKED')
  assert.ok(drift.calls.every(s => s.action === 'tree'))
  const unchanged = mock(home,home)
  assert.equal((await exploreNative(windows, {interact:true}, unchanged.run)).status, 'BLOCKED')
})

test('unique alternative suggests a repair without executing it, ambiguity yields no suggestion', async () => {
  const env = mock(home)
  const [c] = (await exploreNative(windows,{},env.run)).cases
  const changed = mock([btn('About','otherInfo')])
  const outcome = await replayNative(windows,c.steps,{hints:c.hints},changed.run)
  assert.equal(outcome.status, 'FAIL')
  assert.equal(outcome.step, 2)
  assert.deepEqual(outcome.suggestion, {index:1,selector:{role:'Button',name:'About'}})
  const replaced = mock([btn('Help','openInfo')])
  const drift = await replayNative(windows,c.steps,{hints:c.hints},replaced.run)
  assert.equal(drift.status,'FAIL')
  assert.equal(drift.step,2)
  assert.equal(drift.suggestion,undefined)
  const duplicate = mock([btn('About','infoA'),btn('About','infoB')])
  assert.equal((await replayNative(windows,c.steps,{hints:c.hints},duplicate.run)).suggestion,undefined)
})

test('invalid later steps, cancellation and adapter failure cannot silently pass or echo UI data', async () => {
  const env = mock(home)
  const steps = [{action:'click',id:'openInfo'}, {action:'click',x:0,y:5}, {action:'expect',id:'help'}]
  assert.equal((await replayNative(windows, steps,{interact:true},env.run)).status, 'BLOCKED')
  assert.equal((await exploreNative(windows, {signal:AbortSignal.abort()},env.run)).status, 'BLOCKED')
  assert.equal(env.calls.length,0)
  const failure = await exploreNative(windows, {}, async () => { throw Error('private@example.invalid') })
  assert.equal(failure.status,'BLOCKED')
  assert.doesNotMatch(JSON.stringify(failure), /private@example/)
})
