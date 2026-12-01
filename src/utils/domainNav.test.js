import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCapabilityIndex, resolveClassTarget, planDomainCommands,
  domainQuestion, capabilityQuestion
} from './domainNav.js'

const areas = [{
  uid: 'order', name: '订单', capabilities: [
    { uid: 'POST /orders', name: 'POST /orders', entryUid: 'o.C#create()' }
  ]
}]
const links = [
  { classUid: 'o.S', areaUid: 'order', areaName: '订单', capabilityUid: 'POST /orders', capabilityName: 'POST /orders', depth: 2 },
  { classUid: 'o.S', areaUid: 'pay', areaName: '支付', capabilityUid: 'POST /pay', capabilityName: 'POST /pay', depth: 1 },
  { classUid: 'o.C', areaUid: 'order', areaName: '订单', capabilityUid: 'POST /orders', capabilityName: 'POST /orders', depth: 0 }
]

test('多归属时选 depth 最小，再按 capabilityUid', () => {
  const index = buildCapabilityIndex(links)
  assert.equal(index.get('o.S').capabilityUid, 'POST /pay')
  assert.equal(index.get('o.C').depth, 0)
})

test('已知类解析到领域与能力对象', () => {
  const index = buildCapabilityIndex(links)
  const target = resolveClassTarget(index, areas, 'o.C')
  assert.equal(target.area.uid, 'order')
  assert.equal(target.cap.uid, 'POST /orders')
})

test('未知类或缺失领域返回 null', () => {
  const index = buildCapabilityIndex(links)
  assert.equal(resolveClassTarget(index, areas, 'x.Nope'), null)
  assert.equal(resolveClassTarget(index, [], 'o.C'), null)
  assert.equal(resolveClassTarget(null, areas, 'o.C'), null)
})

test('命令计划忽略旧 rev、未知类，识别 CLEAR_VIEW', () => {
  const index = buildCapabilityIndex(links)
  const plan = planDomainCommands([
    { op: 'FOCUS_NODE', rev: 1, target: { uid: 'o.C' } },
    { op: 'FOCUS_NODE', rev: 9, target: { uid: 'o.C#create()' } },
    { op: 'FOCUS_NODE', rev: 9, target: { uid: 'x.Nope' } },
    { op: 'CLEAR_VIEW', rev: 9 }
  ], index, areas, 5)
  assert.equal(plan.clear, true)
  assert.equal(plan.targets.length, 1)
  assert.equal(plan.targets[0].classUid, 'o.C')
})

test('同一能力的多个命令只保留最后一个目标', () => {
  const index = buildCapabilityIndex(links)
  const plan = planDomainCommands([
    { op: 'FOCUS_NODE', rev: 9, target: { uid: 'o.C' } },
    { op: 'SHOW_PATH', rev: 9, target: { uid: 'o.C#create()' } }
  ], index, areas, 0)
  assert.equal(plan.targets.length, 1)
  assert.equal(plan.targets[0].classUid, 'o.C')
})

test('提问文案包含领域/能力名称', () => {
  assert.match(domainQuestion({ name: '订单' }), /订单/)
  assert.match(capabilityQuestion({ uid: 'POST /orders', name: 'POST /orders' }), /POST \/orders/)
})

test('旧 rev 命令单独出现时被丢弃，不置 clear', () => {
  const index = buildCapabilityIndex(links)
  const plan = planDomainCommands([
    { op: 'FOCUS_NODE', rev: 1, target: { uid: 'o.C' } }
  ], index, areas, 5)
  assert.equal(plan.clear, false)
  assert.equal(plan.targets.length, 0)
})

test('同 depth 按 capabilityUid 字典序选最小', () => {
  const tied = [
    { classUid: 'o.T', areaUid: 'x', areaName: 'x', capabilityUid: 'POST /z', capabilityName: 'POST /z', depth: 1 },
    { classUid: 'o.T', areaUid: 'y', areaName: 'y', capabilityUid: 'POST /a', capabilityName: 'POST /a', depth: 1 }
  ]
  const index = buildCapabilityIndex(tied)
  assert.equal(index.get('o.T').capabilityUid, 'POST /a')
})

test('领域存在但能力缺失返回 null', () => {
  const gone = [
    { classUid: 'o.G', areaUid: 'order', areaName: '订单', capabilityUid: 'POST /gone', capabilityName: 'POST /gone', depth: 0 }
  ]
  const index = buildCapabilityIndex(gone)
  assert.equal(resolveClassTarget(index, areas, 'o.G'), null)
})
