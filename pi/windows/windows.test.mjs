import { test } from 'node:test'
import assert from 'node:assert/strict'
import { windowsStep } from './windows.mjs'

// All cases must fail local validation before a Windows process is started.
const target = { pid: 2147483647, title: 'Synthetic QA' }

test('requires a configured PID and exact non-credential title', async () => {
  for (const pid of [undefined, 0, 4, -1, 5.1, '42', 2147483648])
    await assert.rejects(windowsStep({ ...target, pid }, { action: 'tree' }), /PID/)
  for (const title of ['', '  ', 'Invalid\nTitle', '密码', 'Windows Security', 'Credential Prompt'])
    await assert.rejects(windowsStep({ ...target, title }, { action: 'tree' }), /窗口/)
})

test('rejects coordinates, ambiguous selectors, non-buttons and protected labels', async () => {
  for (const fields of [
    {}, { x: 1, y: 2 }, { id: 'save', x: 1 }, { role: 'Button' }, { role: 'Edit', name: 'Name' },
    { id: 'save', role: 'Button', name: 'Save' }, { id: 'PasswordBox' }, { role: 'Button', name: '登录' },
  ])
    await assert.rejects(windowsStep(target, { action: 'click', ...fields }), /选择器|凭证/)
  await assert.rejects(windowsStep(target, { action: 'type' }), /仅支持/)
})

test('rejects relative paths, network paths, alternate streams and non-PNG files', async () => {
  for (const path of ['a.png', '/a.png', '//server/share/file.png', 'C:/../a.png', 'C:/a:b.png', 'C:/a.jpg'])
    await assert.rejects(windowsStep(target, { action: 'capture', path }), /PNG/)
})
