import test from 'node:test'
import assert from 'node:assert/strict'
import { pageTitle } from './pageTitle.js'

test('工作台与项目列表不带项目名前缀', () => {
  assert.equal(pageTitle('workbench'), '工作台 · ArchMind')
  assert.equal(pageTitle('projects', '订单演示'), '我的项目 · ArchMind')
})

test('详情/领域/记忆带项目名', () => {
  assert.equal(pageTitle('detail', '订单演示'), '订单演示 · 项目概况 · ArchMind')
  assert.equal(pageTitle('domain', '订单演示'), '订单演示 · 领域地图 · ArchMind')
  assert.equal(pageTitle('memory', '订单演示'), '订单演示 · 记忆地图 · ArchMind')
})

test('缺项目名与未知页面有兜底', () => {
  assert.equal(pageTitle('memory'), '记忆地图 · ArchMind')
  assert.equal(pageTitle('nope', 'X'), 'ArchMind')
})
