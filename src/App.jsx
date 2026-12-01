import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sidebar from './components/Sidebar'
import LoginModal from './components/LoginModal'
import NewProjectModal from './components/NewProjectModal'
import Workbench from './components/Workbench'
import ProjectList from './components/ProjectList'
import ProjectDetail from './components/ProjectDetail'
import DomainMapPage from './pages/DomainMapPage'
import CodeDrawer from './components/code/CodeDrawer'
import MemoryPage from './pages/MemoryPage'
import AgentDock from './components/agent/AgentDock'
import { IconSidebar } from './icons'
import { login as apiLogin, logout as apiLogout } from './api/auth'
import { listConversations, navigate as apiNavigate } from './api/agent'
import {
  analyze, listProjects, createProject, createProjectWithSource, upload, projectOverview, deleteProject
} from './api/project'
import { useSession, setLogin as storeSetLogin, clearSession } from './auth/sessionStore'
import { readNav, writeNav } from './state/navStore'
import { pageTitle } from './pageTitle'
import useTaskPolling from './hooks/useTaskPolling'
import { useAgentChat } from './hooks/useAgentChat'
import {
  appendAgentMessage,
  appendErrorMessage,
  getConversationState
} from './state/conversationStore'
import { saveLastConversationId } from './state/persistence'
import { getGraphState, setGraphFocus, setGraphSelected } from './state/graphStore'
import { getPagesState, setPageSelected } from './state/pagesStore'
import { ownerUid } from './graph/model'
import {
  applyGraphResponse,
  flushViewport,
  registerViewportFlush,
  requestFocus
} from './state/agentBridge'

const MAX_UPLOAD_MB = 500
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
const formatSize = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.ceil(bytes / 1024)}KB`

// 页面：workbench 工作台 / memory 记忆地图 / projects 我的项目 / detail 项目详情
export default function App() {
  const session = useSession()
  const loggedIn = !!session.tokens.accessToken

  // 刷新后按导航快照回到原页面；projectId 等列表回来再解析
  const restoreProjectIdRef = useRef(null)
  const [page, setPage] = useState(() => {
    const nav = readNav()
    restoreProjectIdRef.current = nav?.projectId ?? null
    return nav?.page ?? 'workbench'
  })
  const [loginOpen, setLoginOpen] = useState(false)
  const [newProjectOpen, setNewProjectOpen] = useState(false)

  // 侧栏：收起后不在布局里占宽度，悬停最左侧临时浮出
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem('archmind:sidebar-collapsed')
      if (saved === '1') return true
      if (saved === '0') return false
    } catch {
      // ignore
    }
    return typeof window !== 'undefined' && window.innerWidth < 900
  })
  const [sidebarHover, setSidebarHover] = useState(false)
  const sidebarHideTimer = useRef(null)

  // 项目与概况
  const [projects, setProjects] = useState([])
  const [projectsReady, setProjectsReady] = useState(false)
  // 会话索引：一个项目可以有多个会话，每个会话是一份独立上下文
  const [conversations, setConversations] = useState([])
  const [activeConversationId, setActiveConversationId] = useState(null)
  // 从「最近会话」点进来时要打开的那个会话；MemoryPage 消费后自行加载
  const [openConversationId, setOpenConversationId] = useState(null)
  const [currentProject, setCurrentProject] = useState(null)
  const [overview, setOverview] = useState(null)
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [analyzeError, setAnalyzeError] = useState('')
  const [taskProgress, setTaskProgress] = useState(0)
  const [taskStage, setTaskStage] = useState('')
  const [uploadInfo, setUploadInfo] = useState(null)
  const [codeTarget, setCodeTarget] = useState(null)
  // 源码大纲里锁定的方法：{uid, name, signature} | null。
  // 和画布焦点是**两个锚点** —— 这个只决定「问的是哪个方法」。
  const [methodFocus, setMethodFocus] = useState(null)

  // Agent 面板常驻所有项目页面，因此对话状态放在这里，全局只留一个实例：
  // 两个实例会各有一把串行锁，并发两轮会互相覆盖后端的上下文。
  const [panelCollapsed, setPanelCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 1100
  )
  const [panelWidth, setPanelWidth] = useState(() => {
    const w = typeof window !== 'undefined' ? window.innerWidth : 1400
    return Math.max(280, Math.min(380, Math.round(w * 0.26)))
  })
  const [navigating, setNavigating] = useState(false)

  // 锚点只在发问那一刻从 store 读，不订阅——否则图一布局，整个 App 都要重渲染
  const getAgentFocus = useCallback(() => {
    const pages = getPagesState()
    const active = pages.pages.find((p) => p.id === pages.activeId)
    if (active?.kind === 'focus' && active.centerUid) {
      return { type: 'CLASS', uid: active.selectedUid || active.centerUid }
    }
    const uid = getGraphState().focusUid
    return uid ? { type: 'CLASS', uid } : null
  }, [])

  const getMethodUid = useCallback(() => methodFocus?.uid || null, [methodFocus])

  const agent = useAgentChat({
    projectId: currentProject?.id || null,
    getFocus: getAgentFocus,
    getMethodUid,
    onGraph: applyGraphResponse,
    beforeSend: flushViewport
  })

  const analyzeSeq = useRef(0) // 使切换项目/退出后在途的分析请求作废
  const currentProjectRef = useRef(null)
  useEffect(() => { currentProjectRef.current = currentProject }, [currentProject])

  // 浏览器标签页跟随当前页面，避免所有路由都显示「记忆地图」
  useEffect(() => {
    document.title = pageTitle(page, currentProject?.name)
  }, [page, currentProject])

  // 分析任务轮询：必须在使用它的 effect/callback 之前初始化（避免 TDZ）
  const {
    start: startTaskPolling,
    resume: resumeTaskPolling,
    stop: stopTaskPolling
  } = useTaskPolling()

  // 轻提示（右上角）
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef(null)
  const showNotice = useCallback((msg) => {
    setNotice(msg || '')
    clearTimeout(noticeTimer.current)
    if (msg) noticeTimer.current = setTimeout(() => setNotice(''), 4000)
  }, [])

  // 上传文件选择（供详情页 / 我的项目共用）
  const uploadInputRef = useRef(null)
  const uploadTargetRef = useRef(null)

  // ========== Agent 面板动作 ==========
  // 退回去是零 token 的后端出栈；画布不在时，图的变化由 agentBridge 暂存
  const handleAgentBack = useCallback(async () => {
    const cid = getConversationState().conversationId
    const projectId = currentProjectRef.current?.id
    const { pending, sessionExpired } = agent.conversation
    if (!projectId || !cid || pending || sessionExpired || navigating) return
    setNavigating(true)
    try {
      const response = await apiNavigate({ projectId, conversationId: cid, op: 'BACK' })
      appendAgentMessage(response)
      await applyGraphResponse(response)
    } catch (err) {
      appendErrorMessage(err?.message || '退回失败')
    } finally {
      setNavigating(false)
    }
  }, [agent.conversation, navigating])

  const canAgentBack =
    Boolean(agent.conversation.conversationId) &&
    !agent.conversation.pending &&
    !agent.conversation.sessionExpired &&
    !navigating

  const handleNewConversation = useCallback(() => {
    agent.startNew()
    const projectId = currentProjectRef.current?.id
    if (projectId) saveLastConversationId(projectId, null)
  }, [agent.startNew])

  // 引用跳转：页面处理器接住了就地定位；没接住（返回 false）才去记忆地图
  const handleCitation = useCallback((uid) => {
    const handled = requestFocus(ownerUid(uid))
    if (handled !== true) setPage((cur) => (cur === 'memory' ? cur : 'memory'))
  }, [])

  // 领域页「问这个领域/能力」：展开常驻面板，用同一轮会话发问
  const askFromDomain = useCallback((text) => {
    if (!text) return
    setPanelCollapsed(false)
    agent.send(text)
  }, [agent.send])

  const handleClearFocus = useCallback(() => {
    const pages = getPagesState()
    const active = pages.pages.find((p) => p.id === pages.activeId)
    if (active?.kind === 'focus') {
      setPageSelected(active.id, null)
      return
    }
    setGraphFocus(null)
    setGraphSelected(null)
  }, [])

  const handlePanelResize = useCallback((clientX) => {
    const w = Math.min(560, Math.max(300, window.innerWidth - clientX))
    setPanelWidth(w)
  }, [])

  // 窗口变窄时收起面板：面板现在是全页面常驻，不收起会把主内容挤到 0 宽
  useEffect(() => {
    let wasNarrow = window.innerWidth < 900
    const onResize = () => {
      const narrow = window.innerWidth < 900
      if (narrow && !wasNarrow) setSidebarCollapsed(true)
      wasNarrow = narrow
      if (window.innerWidth < 1100) setPanelCollapsed(true)
    }
    window.addEventListener('resize', onResize)
    if (window.innerWidth < 1100) setPanelCollapsed(true)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // ========== 项目列表 ==========
  const reloadProjects = useCallback(async () => {
    try {
      const list = (await listProjects()) || []
      setProjects(list)
      setCurrentProject((cur) =>
        cur && list.some((p) => p.id === cur.id)
          ? list.find((p) => p.id === cur.id)
          : cur
      )
    } catch (err) {
      showNotice(err?.message || '项目列表加载失败')
    } finally {
      setProjectsReady(true)
    }
  }, [showNotice])

  const reloadConversations = useCallback(async () => {
    if (!loggedIn) return
    try {
      setConversations(await listConversations())
    } catch {
      // 会话索引失败不阻塞主流程：项目/图谱仍然可用
    }
  }, [loggedIn])

  useEffect(() => {
    if (!loggedIn) return
    reloadConversations()
  }, [loggedIn, reloadConversations])

  useEffect(() => {
    if (!loggedIn) {
      setProjects([])
      setCurrentProject(null)
      setOverview(null)
      setAnalyzeError('')
      setConversations([])
      setActiveConversationId(null)
      setOpenConversationId(null)
      analyzeSeq.current++
      stopTaskPolling()
      setPage('workbench')
      return
    }
    reloadProjects()
  }, [loggedIn, reloadProjects, stopTaskPolling])

  // ========== 概况读取 / 分析 ==========
  const resetOverview = useCallback(() => {
    setOverview(null)
    setOverviewLoading(false)
    setAnalyzing(false)
    setAnalyzeError('')
    setTaskProgress(0)
    setTaskStage('')
  }, [])

  // 读库概况：GET /overview；尚未分析时后端报错，静默当空处理
  const loadDbOverview = useCallback(async (projectId) => {
    if (!projectId) return
    const seq = ++analyzeSeq.current
    setOverviewLoading(true)
    setAnalyzeError('')
    try {
      const data = await projectOverview(projectId)
      if (seq !== analyzeSeq.current) return
      setOverview(data)
    } catch {
      // 尚未分析：保持 overview 为空，展示引导
    } finally {
      if (seq === analyzeSeq.current) setOverviewLoading(false)
    }
  }, [])

  // 任务成功后按 projectId 拉一次已落库的概况
  const refreshOverview = useCallback(async (projectId) => {
    if (!projectId) return
    try {
      const data = await projectOverview(projectId)
      // 任务里的 projectId 可能是数字，项目 id 已被规范为字符串
      if (String(currentProjectRef.current?.id) === String(projectId)) setOverview(data)
    } catch {
      // 概况尚未落库或读取失败：保留当前状态，可由用户重试
    }
  }, [])

  const taskHandlers = useMemo(() => ({
    onUpdate: (t) => {
      setAnalyzing(true)
      setTaskProgress(typeof t?.progress === 'number' ? t.progress : 0)
      setTaskStage(t?.currentStage || '')
    },
    onSuccess: (t) => {
      setAnalyzing(false)
      setTaskProgress(100)
      setTaskStage('')
      refreshOverview(t?.projectId)
      reloadProjects()
    },
    onFailure: (t) => {
      setAnalyzing(false)
      setTaskStage('')
      setAnalyzeError(t?.error || '项目分析失败，请稍后重试')
      reloadProjects()
    },
    onPartial: (t) => {
      setAnalyzing(false)
      setTaskStage('')
      setAnalyzeError(t?.error || '部分分析阶段失败，结果可能不完整')
      refreshOverview(t?.projectId)
      reloadProjects()
    }
  }), [refreshOverview, reloadProjects])

  // 分析（force=true 强制重跑并覆盖，用于显式「重新分析」）
  // POST /analyze 只负责投递，真正的进度由轮询跟踪；绝不再把 TaskResponse 当成 overview。
  const runAnalyze = useCallback(async (projectId, force) => {
    if (!projectId) return
    const seq = ++analyzeSeq.current
    setAnalyzeError('')
    setTaskProgress(0)
    setTaskStage('')
    setAnalyzing(true)
    try {
      const task = await analyze(projectId, force)
      if (seq !== analyzeSeq.current) return
      if (!task) {
        setAnalyzing(false)
        return
      }
      if (task.status === 'SUCCESS') {
        setAnalyzing(false)
        setTaskProgress(100)
        setTaskStage('')
        if (task.detail) setOverview(task.detail)
        else refreshOverview(projectId)
        reloadProjects()
        return
      }
      if (task.status === 'FAILED' || task.status === 'PARTIAL') {
        taskHandlers[task.status === 'FAILED' ? 'onFailure' : 'onPartial'](task)
        return
      }
      // PENDING / RUNNING：后端已异步提交，交给轮询
      startTaskPolling(task.taskId, taskHandlers)
    } catch (err) {
      if (seq !== analyzeSeq.current) return
      setAnalyzeError(err?.message || '项目分析失败，请稍后重试')
      setAnalyzing(false)
    }
  }, [refreshOverview, reloadProjects, startTaskPolling, taskHandlers])

  // ========== 页面流转 ==========
  const navigate = useCallback((p) => {
    if (p === 'detail') return
    if (p === 'memory') setOpenConversationId(null)
    setPage(p)
  }, [])

  // 侧栏：收起/展开、悬停浮出、移开延迟隐藏
  const openSidebar = useCallback(() => {
    clearTimeout(sidebarHideTimer.current)
    setSidebarHover(true)
  }, [])

  const scheduleSidebarHide = useCallback(() => {
    clearTimeout(sidebarHideTimer.current)
    sidebarHideTimer.current = setTimeout(() => setSidebarHover(false), 120)
  }, [])

  const toggleSidebar = useCallback(() => {
    clearTimeout(sidebarHideTimer.current)
    setSidebarHover(false)
    setSidebarCollapsed((v) => !v)
  }, [])

  const pinSidebar = useCallback(() => {
    clearTimeout(sidebarHideTimer.current)
    setSidebarHover(false)
    setSidebarCollapsed(false)
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('archmind:sidebar-collapsed', sidebarCollapsed ? '1' : '0')
    } catch {
      // ignore
    }
  }, [sidebarCollapsed])

  useEffect(() => () => clearTimeout(sidebarHideTimer.current), [])

  // 打开代码浮窗：图谱节点 / 代码探索列表共用
  const handleOpenCode = useCallback((uid, simpleName) => {
    const projectId = currentProjectRef.current?.id
    if (!projectId || !uid) return
    setCodeTarget({ projectId, uid, name: simpleName })
    // 换到别的类看源码，旧的方法锁不再适用；同一个类则保留，避免反复锁同一方法
    setMethodFocus((prev) => (prev && prev.uid.split('#', 1)[0] === uid ? prev : null))
  }, [])

  const openProject = useCallback((project) => {
    analyzeSeq.current++ // 作废在途分析
    stopTaskPolling()
    setCodeTarget(null)
    setMethodFocus(null)
    setOpenConversationId(null)
    setActiveConversationId(null)
    setCurrentProject(project)
    resetOverview()
    setPage('detail')
    loadDbOverview(project.id)
    resumeTaskPolling(project.id, taskHandlers)
  }, [loadDbOverview, resetOverview, resumeTaskPolling, stopTaskPolling, taskHandlers])

  // 图谱页顶部切换项目：留在图谱页，只换当前项目与其概况
  const switchProject = useCallback((project) => {
    analyzeSeq.current++
    stopTaskPolling()
    setCodeTarget(null)
    setMethodFocus(null)
    setOpenConversationId(null)
    setActiveConversationId(null)
    setCurrentProject(project)
    resetOverview()
    loadDbOverview(project.id)
    resumeTaskPolling(project.id, taskHandlers)
  }, [loadDbOverview, resetOverview, resumeTaskPolling, stopTaskPolling, taskHandlers])

  /**
   * 打开某个项目的领域地图：切到项目并留在领域页；
   * 若该项目正在分析，轮询继续，地图会在分析结束后自动刷新。
   */
  const openProjectDomain = useCallback((project) => {
    if (!project) return
    analyzeSeq.current++
    stopTaskPolling()
    setCodeTarget(null)
    setMethodFocus(null)
    setOpenConversationId(null)
    setActiveConversationId(null)
    setCurrentProject(project)
    resetOverview()
    setPage('domain')
    loadDbOverview(project.id)
    resumeTaskPolling(project.id, taskHandlers)
  }, [loadDbOverview, resetOverview, resumeTaskPolling, stopTaskPolling, taskHandlers])

  /**
   * 从「最近会话」打开一个会话：切到它所属的项目与记忆地图，
   * 并把 conversationId 交给 MemoryPage 去加载历史与屏幕快照。
   */
  const openConversation = useCallback((conv) => {
    if (!conv) return
    const project = projects.find((p) => String(p.id) === String(conv.projectId))
    if (!project) {
      showNotice('会话所属项目不存在或已被删除')
      return
    }
    analyzeSeq.current++
    stopTaskPolling()
    setCodeTarget(null)
    setMethodFocus(null)
    setCurrentProject(project)
    resetOverview()
    setPage('memory')
    setOpenConversationId(conv.id)
    setActiveConversationId(conv.id)
    loadDbOverview(project.id)
    resumeTaskPolling(project.id, taskHandlers)
  }, [projects, showNotice, loadDbOverview, resetOverview, resumeTaskPolling, stopTaskPolling, taskHandlers])

  const handleConversationChange = useCallback((cid) => {
    setActiveConversationId(cid || null)
    reloadConversations()
  }, [reloadConversations])

  /**
   * 打开某个项目的记忆地图：优先回到该项目最近的会话，
   * 没有会话时以新上下文进入（项目里第一次探索的场景）。
   */
  const openProjectMemory = useCallback((project) => {
    if (!project) return
    const latest = conversations.find(
      (c) => String(c.projectId) === String(project.id)
    )
    if (latest) {
      openConversation(latest)
      return
    }
    analyzeSeq.current++
    stopTaskPolling()
    setCodeTarget(null)
    setMethodFocus(null)
    setCurrentProject(project)
    resetOverview()
    setPage('memory')
    setOpenConversationId(null)
    setActiveConversationId(null)
    loadDbOverview(project.id)
    resumeTaskPolling(project.id, taskHandlers)
  }, [conversations, openConversation, loadDbOverview, resetOverview, resumeTaskPolling, stopTaskPolling, taskHandlers])

  // 列表里的「重新分析」：进入详情并强制重跑
  const analyzeProject = useCallback((project) => {
    analyzeSeq.current++
    stopTaskPolling()
    setCurrentProject(project)
    setOpenConversationId(null)
    setActiveConversationId(null)
    resetOverview()
    setPage('detail')
    runAnalyze(project.id, true)
  }, [resetOverview, runAnalyze, stopTaskPolling])

  // ========== 刷新恢复 ==========
  // 页面与项目来自本地导航快照；项目已被删掉时退回项目列表。
  const navRestoredRef = useRef(false)
  useEffect(() => {
    if (navRestoredRef.current) return
    if (!loggedIn) {
      navRestoredRef.current = true
      restoreProjectIdRef.current = null
      return
    }
    if (!projectsReady) return
    navRestoredRef.current = true

    const id = restoreProjectIdRef.current
    restoreProjectIdRef.current = null
    if (page !== 'detail' && page !== 'memory' && page !== 'domain') return

    const project = id ? projects.find((p) => String(p.id) === String(id)) : null
    if (!project) {
      if (page === 'detail' || page === 'domain') setPage('projects')
      return
    }
    if (page === 'memory' || page === 'domain') switchProject(project)
    else openProject(project)
  }, [loggedIn, projectsReady, projects, page, openProject, switchProject])

  // 恢复完成后才写快照，避免首帧把待恢复的 projectId 覆盖成 null
  useEffect(() => {
    if (!navRestoredRef.current) return
    writeNav({ page, projectId: currentProject?.id ?? null })
  }, [page, currentProject])

  // ========== 上传 ==========
  const askUpload = useCallback((project) => {
    uploadTargetRef.current = project
    uploadInputRef.current?.click()
  }, [])

  const pickUploadFile = useCallback(async (file) => {
    const project = uploadTargetRef.current
    uploadTargetRef.current = null
    if (!file || !project) return
    if (!file.name.toLowerCase().endsWith('.zip')) {
      showNotice('仅支持 .zip 压缩包')
      return
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showNotice(`压缩包不能超过 ${MAX_UPLOAD_MB}MB（当前 ${formatSize(file.size)}）`)
      return
    }
    try {
      showNotice('正在上传…')
      let lastPct = -10
      const res = await upload(project.id, file, {
        onProgress: (pct) => {
          if (pct === 100 || pct - lastPct >= 10) {
            lastPct = pct
            showNotice(`上传中… ${pct}%`)
          }
        }
      })
      setUploadInfo({ fileName: res?.fileName, fileSize: res?.fileSize })
      // 上传了新源码：旧概况作废，等待重新分析
      setOverview(null)
      await reloadProjects()
      showNotice(`已上传 ${res?.fileName ?? file.name}`)
    } catch (err) {
      showNotice(err?.message || '上传失败')
    }
  }, [reloadProjects, showNotice])

  // ========== 新建（含可选上传 + 自动分析） ==========
  const handleCreate = useCallback(async (payload, onProgress) => {
    let project
    if (payload.file) {
      // 创建 + 上传是一个请求：失败整体回滚，重试复用同一个幂等键
      const res = await createProjectWithSource(
        { name: payload.name, description: payload.description, gitUrl: payload.gitUrl },
        payload.file,
        { idempotencyKey: payload.idempotencyKey, onProgress }
      )
      project = res.project
      setUploadInfo(res.upload
        ? { fileName: res.upload.fileName, fileSize: res.upload.fileSize }
        : null)
    } else {
      project = await createProject({
        name: payload.name,
        description: payload.description,
        gitUrl: payload.gitUrl
      })
      setUploadInfo(null)
    }

    await reloadProjects()
    // 进入新项目详情
    analyzeSeq.current++
    setCurrentProject(project)
    resetOverview()
    setPage('detail')

    // 按勾选自动分析；进度交给轮询（runAnalyze 内部不会阻塞弹窗关闭）
    if (payload.autoAnalyze && payload.file) {
      runAnalyze(project.id, false)
    }
    return project
  }, [reloadProjects, resetOverview, runAnalyze])

  // ========== 删除 ==========
  const handleDelete = useCallback(async (project) => {
    if (!project) return
    if (!window.confirm(`确定删除项目「${project.name}」吗？将同时删除其源码与已存分析，不可恢复。`)) return
    try {
      await deleteProject(project.id)
      showNotice('项目已删除')
      if (currentProject?.id === project.id) {
        analyzeSeq.current++
        stopTaskPolling()
        setCodeTarget(null)
        setCurrentProject(null)
        setOpenConversationId(null)
        setActiveConversationId(null)
        resetOverview()
      }
      if (page === 'detail' || page === 'domain') setPage('projects')
      reloadProjects()
      reloadConversations()
    } catch (err) {
      showNotice(err?.message || '删除失败')
    }
  }, [currentProject, page, reloadConversations, reloadProjects, resetOverview, showNotice, stopTaskPolling])

  // ========== 登录 / 登出 ==========
  const handleLogin = async (username, password) => {
    const data = await apiLogin(username, password)
    storeSetLogin({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: { id: data.userId, username: data.username }
    })
    setPage('workbench')
  }

  const handleLogout = async () => {
    try {
      await apiLogout()
    } catch {
      // 登出接口失败不阻塞本地登出
    } finally {
      clearSession()
    }
  }

  const currentUser = session.user

  return (
    <div className="app">
      {sidebarCollapsed && (
        <div className="sidebar-hotzone" onMouseEnter={openSidebar}>
          <button
            className="sidebar-peek"
            onClick={pinSidebar}
            title="展开侧栏"
            aria-label="展开侧栏"
          >
            <IconSidebar size={16} />
          </button>
        </div>
      )}
      <Sidebar
        page={page}
        onNavigate={navigate}
        onOpenLogin={() => setLoginOpen(true)}
        onOpenNewProject={() => setNewProjectOpen(true)}
        onLogout={handleLogout}
        projects={projects}
        conversations={conversations}
        onOpenConversation={openConversation}
        activeConversationId={page === 'memory' ? activeConversationId : null}
        collapsed={sidebarCollapsed}
        floating={sidebarCollapsed && sidebarHover}
        onPeek={openSidebar}
        onHoverEnd={scheduleSidebarHide}
        onToggleCollapse={toggleSidebar}
      />

      {page === 'memory' ? (
        <MemoryPage
          loggedIn={loggedIn}
          projects={projects}
          currentProject={currentProject}
          overview={overview}
          analyzing={analyzing}
          analyzeError={analyzeError}
          taskProgress={taskProgress}
          taskStage={taskStage}
          uploadInfo={uploadInfo}
          initialConversationId={openConversationId}
          onConversationChange={handleConversationChange}
          onOpenProject={switchProject}
          onAnalyze={() => runAnalyze(currentProject?.id, true)}
          onUpload={() => currentProject && askUpload(currentProject)}
          onOpenCode={handleOpenCode}
          onOpenLogin={() => setLoginOpen(true)}
          onGoProjects={() => setPage('projects')}
          onOpenPage={setPage}
          methodFocus={methodFocus}
          onClearMethodFocus={() => setMethodFocus(null)}
        />
      ) : (
        <main className="main">
          {page === 'workbench' ? (
            <Workbench
              loggedIn={loggedIn}
              user={currentUser}
              projects={projects}
              conversations={conversations}
              onNewProject={() => setNewProjectOpen(true)}
              onOpenLogin={() => setLoginOpen(true)}
              onOpenProject={openProject}
              onOpenConversation={openConversation}
              onOpenMap={openProjectMemory}
              onUpload={askUpload}
              onAnalyze={analyzeProject}
              onGoProjects={() => setPage('projects')}
            />
          ) : page === 'domain' ? (
            <DomainMapPage
              loggedIn={loggedIn}
              projects={projects}
              currentProject={currentProject}
              analyzing={analyzing}
              analyzeError={analyzeError}
              taskProgress={taskProgress}
              taskStage={taskStage}
              onOpenProject={switchProject}
              onAnalyze={() => runAnalyze(currentProject?.id, true)}
              onUpload={() => currentProject && askUpload(currentProject)}
              onOpenLogin={() => setLoginOpen(true)}
              onGoProjects={() => setPage('projects')}
              onOpenCode={handleOpenCode}
              onOpenPage={setPage}
              onAsk={askFromDomain}
              asking={agent.conversation.pending}
            />
          ) : page === 'projects' ? (
            <ProjectList
              projects={projects}
              onOpenProject={openProject}
              onOpenMap={openProjectMemory}
              onUpload={askUpload}
              onAnalyze={analyzeProject}
              onDelete={handleDelete}
            />
          ) : (
            <ProjectDetail
              project={currentProject}
              overview={overview}
              loading={overviewLoading || analyzing}
              analyzing={analyzing}
              taskProgress={taskProgress}
              taskStage={taskStage}
              error={analyzeError}
              onBack={() => setPage('projects')}
              onUpload={() => currentProject && askUpload(currentProject)}
              onAnalyze={() => runAnalyze(currentProject?.id, true)}
              onOpenDomain={() => currentProject && openProjectDomain(currentProject)}
              onOpenPage={setPage}
              onOpenCode={handleOpenCode}
              onDelete={() => handleDelete(currentProject)}
            />
          )}
        </main>
      )}

      {currentProject && (
        <AgentDock
          collapsed={panelCollapsed}
          onToggle={() => setPanelCollapsed((v) => !v)}
          width={Math.min(panelWidth, Math.max(240, Math.round(window.innerWidth * 0.55)))}
          onResize={handlePanelResize}
          projectId={currentProject.id}
          projectName={currentProject.name}
          messages={agent.conversation.messages}
          pending={agent.conversation.pending}
          sessionExpired={agent.conversation.sessionExpired}
          onSend={agent.send}
          onCancel={agent.cancel}
          onRetry={agent.retry}
          onNewConversation={handleNewConversation}
          onBack={handleAgentBack}
          canBack={canAgentBack}
          navigating={navigating}
          onCitation={handleCitation}
          onClearFocus={handleClearFocus}
          methodFocus={methodFocus}
          onClearMethodFocus={() => setMethodFocus(null)}
        />
      )}

      {notice && <div className="toast">{notice}</div>}

      <input
        ref={uploadInputRef}
        type="file"
        accept=".zip"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          pickUploadFile(file)
        }}
      />

      <LoginModal open={loginOpen} onClose={() => setLoginOpen(false)} onLogin={handleLogin} />
      <NewProjectModal open={newProjectOpen} onClose={() => setNewProjectOpen(false)} onCreate={handleCreate} />
      <CodeDrawer
        open={!!codeTarget}
        projectId={codeTarget?.projectId}
        uid={codeTarget?.uid}
        name={codeTarget?.name}
        activeMethodUid={methodFocus?.uid}
        onLockMethod={(m) => setMethodFocus((prev) => (prev?.uid === m.uid ? null : m))}
        onClose={() => { setCodeTarget(null); setMethodFocus(null) }}
      />
    </div>
  )
}
