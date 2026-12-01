// 领域导航的纯函数：类 → 领域/能力索引、命令计划、提问文案。
// 组件只负责渲染与注册处理器，这里钉死「多归属怎么选、旧 rev 怎么丢、找不到怎么办」。

import { ownerUid } from '../graph/model.js'

/**
 * 同一 classUid 可能挂到多个能力：先比 depth（越浅越接近入口），
 * 再按 capabilityUid 字典序，保证同一引用两次点击落到同一能力。
 * classUid 为空的链接直接忽略。
 */
export function buildCapabilityIndex(links = []) {
  const index = new Map()
  for (const link of links || []) {
    if (!link || !link.classUid) continue
    const prev = index.get(link.classUid)
    if (!prev) {
      index.set(link.classUid, link)
      continue
    }
    const depth = Number(link.depth) || 0
    const prevDepth = Number(prev.depth) || 0
    if (depth < prevDepth) {
      index.set(link.classUid, link)
    } else if (depth === prevDepth && String(link.capabilityUid) < String(prev.capabilityUid)) {
      index.set(link.classUid, link)
    }
  }
  return index
}

/** 从索引反查类所在领域与能力对象；任一缺失返回 null。 */
export function resolveClassTarget(index, areas, classUid) {
  if (!index || typeof index.get !== 'function' || !classUid) return null
  const link = index.get(classUid)
  if (!link) return null
  const area = (areas || []).find((a) => a?.uid === link.areaUid)
  if (!area) return null
  const cap = (area.capabilities || []).find((c) => c?.uid === link.capabilityUid)
  if (!cap) return null
  return { area, cap }
}

/**
 * 把回答的 uiCommands 解析成领域页动作：
 *  - 方法 uid 先用 ownerUid 收敛成类 uid；
 *  - rev < localRev 的旧命令丢弃；
 *  - CLEAR_VIEW 置 clear=true 并继续处理其余命令；
 *  - 同一能力只保留最后一个目标（后出现的 classUid 覆盖为高亮目标）。
 */
export function planDomainCommands(commands, index, areas, localRev = 0) {
  let clear = false
  const targets = []
  for (const cmd of commands || []) {
    if (!cmd) continue
    const rev = cmd.rev
    if (Number.isFinite(rev) && rev < localRev) continue
    if (cmd.op === 'CLEAR_VIEW') {
      clear = true
      continue
    }
    const classUid = ownerUid(cmd.target?.uid)
    if (!classUid) continue
    const target = resolveClassTarget(index, areas, classUid)
    if (!target) continue
    for (let i = targets.length - 1; i >= 0; i--) {
      if (targets[i].cap.uid === target.cap.uid) targets.splice(i, 1)
    }
    targets.push({ area: target.area, cap: target.cap, classUid })
  }
  return { clear, targets }
}

export const domainQuestion = (area) =>
  `${area?.name || ''}这个领域负责什么？有哪些能力？`

export const capabilityQuestion = (cap) =>
  `${cap?.uid || ''} 这个能力是怎么实现的？入口、成员和下游分别是什么？`
