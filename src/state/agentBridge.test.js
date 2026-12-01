import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentBridge } from './agentBridge.js'

test('无处理器时引用进入 pending，注册后消费', () => {
  const b = createAgentBridge()
  assert.equal(b.requestFocus('a.C'), false)
  let got = null
  b.registerFocusHandler((uid) => { got = uid; return true })
  assert.equal(got, 'a.C')
})

test('处理器返回 false 时引用重新排队', () => {
  const b = createAgentBridge()
  b.registerFocusHandler(() => false)
  assert.equal(b.requestFocus('a.C'), false)
  let got = null
  b.registerFocusHandler((uid) => { got = uid; return true })
  assert.equal(got, 'a.C')
})

test('处理不了的回答延后，换处理器后重放', async () => {
  const b = createAgentBridge()
  await b.applyGraphResponse({ uiCommands: [{ op: 'FOCUS_NODE' }] })
  let seen = 0
  b.registerGraphHandler((response) => { seen += response.uiCommands.length; return true })
  assert.equal(seen, 1)
})

test('处理器返回 false 时回答重新入队', async () => {
  const b = createAgentBridge()
  b.registerGraphHandler(() => false)
  await b.applyGraphResponse({ uiCommands: [{ op: 'CLEAR_VIEW' }] })
  let seen = 0
  b.registerGraphHandler(() => { seen += 1; return true })
  assert.equal(seen, 1)
})
