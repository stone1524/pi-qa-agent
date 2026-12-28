import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { fixture } from './web-fixture.mjs'

function junit(result) {
  assert.equal(result.junit,join(dirname(result.file),'junit.xml'))
  const xml=readFileSync(result.junit,'utf8')
  assert.equal(XMLValidator.validate(xml),true)
  assert.doesNotMatch(xml,/PRIVATE_|http:|script>|NaN|undefined/)
  assert.match(readFileSync(result.file,'utf8'),/href="\.\/junit.xml"/)
  const parser=new XMLParser({ignoreAttributes:false,attributeNamePrefix:'',isArray:name=>name==='testcase'})
  const suite=parser.parse(xml).testsuites.testsuite
  assert.equal(Number(suite.tests),suite.testcase.length)
  assert.equal(new Set(suite.testcase.map(c=>c.name)).size,suite.testcase.length)
  return suite
}

test('JUnit 区分失败、待复核和阻塞，跨设备同名用例可独立展示', async t=>{
  const app=await fixture(t,`<button data-testid="noop">Help</button>
    <input data-testid="flag" type="checkbox" aria-label="PRIVATE_NAME" onclick="event.preventDefault()">`)
  const result=await app.run('matrix',{waitMs:130,replayConcurrency:2})
  const suite=junit(result)
  assert.equal(suite.tests,'11')
  assert.equal(suite.failures,'4')
  assert.equal(suite.skipped,'4')
  assert.equal(suite.errors,'0')
  assert.equal(suite.testcase.filter(c=>c.failure).length,4)
  assert.ok(suite.testcase.some(c=>c.failure?.message.includes('第 2 步') && c.failure.message.includes('状态未达到预期')))
  assert.ok(suite.testcase.some(c=>c.skipped?.message.includes('独立核对')))
  assert.ok(suite.testcase.every(c=>Number(c.time)>=0))
  app.replace('<input data-testid="flag" type="checkbox" aria-label="PRIVATE_NAME">')
  const fixed=await app.run('retest')
  const pass=junit(fixed)
  assert.equal(pass.tests,'4')
  assert.equal(pass.failures,'0')
  assert.equal(pass.errors,'0')
  assert.ok(pass.testcase.every(c=>suite.testcase.some(first=>first.name===c.name)))
  const none=junit(await app.run('retest'))
  assert.equal(none.errors,'1')
  assert.equal(none.testcase[0].classname,'pi-qa.run')
  assert.match(none.testcase[0].error.message,/未解决/)
  const welcome=await fixture(t,'<h1>Welcome</h1>')
  const plain=await welcome.run('explore',{waitMs:100})
  assert.equal(plain.status,'REVIEW')
  const mixed=junit(plain)
  assert.ok(mixed.testcase.some(c=>c.classname==='pi-qa.run' && c.skipped))
})
