/**
 * Agent 与画布之间的桥。
 *
 * 对话面板现在常驻在每个页面，但只有记忆地图有画布。回答里带的图 patch 和视图命令
 * 不能丢：画布在就立刻执行，画布不在就先存着，等回到记忆地图再补上。
 * 引用跳转同理——在别的页面点了引用，先记下 uid，回到地图再定位。
 *
 * 领域页和记忆地图都可能接管同一条回答，所以处理器允许返回 false 表示「我处理不了」：
 * 回答回到队列/待办里，留给下一个页面接手，而不是被静默吞掉。
 * 单例被拆成工厂 + 默认实例；命名导出保持原样，调用方不用改。
 */

// 画布不在时最多攒这么多轮，超出就丢最旧的：旧结果对当前图意义已经不大
const MAX_DEFERRED = 6

const isRelevant = (response) =>
  Boolean(response?.graph) || (response?.uiCommands || []).length > 0

export function createAgentBridge() {
  let graphHandler = null
  let focusHandler = null
  let flushHandler = null

  let deferred = []
  let pendingFocus = null

  const enqueue = (response) => {
    if (!isRelevant(response)) return
    deferred.push(response)
    if (deferred.length > MAX_DEFERRED) deferred.shift()
  }

  function registerGraphHandler(fn) {
    graphHandler = fn
    if (!fn || deferred.length === 0) return
    // 本次注册只重放一轮，避免处理器持续返回 false 时无限重试
    const queue = deferred
    deferred = []
    for (const response of queue) {
      let result
      try {
        result = fn(response)
      } catch {
        continue
      }
      if (result === false) {
        deferred.push(response)
      } else if (result && typeof result.then === 'function') {
        Promise.resolve(result)
          .then((ok) => {
            if (ok === false) enqueue(response)
          })
          .catch(() => {})
      }
    }
    if (deferred.length > MAX_DEFERRED) deferred = deferred.slice(-MAX_DEFERRED)
  }

  function applyGraphResponse(response) {
    if (!graphHandler) {
      enqueue(response)
      return Promise.resolve()
    }
    let result
    try {
      result = graphHandler(response)
    } catch {
      return Promise.resolve(false)
    }
    return Promise.resolve(result)
      .then((ok) => {
        if (ok === false) enqueue(response)
        return ok
      })
      .catch(() => false)
  }

  function registerFocusHandler(fn) {
    focusHandler = fn
    if (!fn || !pendingFocus) return
    const uid = pendingFocus
    pendingFocus = null
    let result
    try {
      result = fn(uid)
    } catch {
      result = false
    }
    // 处理不了就放回去，等下一个页面接手
    if (result === false) pendingFocus = uid
  }

  function requestFocus(uid) {
    if (!uid) return false
    if (focusHandler) {
      let result
      try {
        result = focusHandler(uid)
      } catch {
        result = false
      }
      if (result === true) return true
    }
    pendingFocus = uid
    return false
  }

  function registerViewportFlush(fn) {
    flushHandler = fn
  }

  function flushViewport() {
    try {
      return flushHandler ? flushHandler() : Promise.resolve()
    } catch {
      return Promise.resolve()
    }
  }

  return {
    registerGraphHandler,
    applyGraphResponse,
    registerFocusHandler,
    requestFocus,
    registerViewportFlush,
    flushViewport
  }
}

// 默认实例：页面继续走模块级的命名导出
const defaultBridge = createAgentBridge()

export const {
  registerGraphHandler,
  applyGraphResponse,
  registerFocusHandler,
  requestFocus,
  registerViewportFlush,
  flushViewport
} = defaultBridge
