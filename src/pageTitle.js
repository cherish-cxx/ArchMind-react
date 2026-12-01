const LABELS = {
  workbench: '工作台',
  projects: '我的项目',
  detail: '项目概况',
  domain: '领域地图',
  memory: '记忆地图'
}

export function pageTitle(page, projectName) {
  const label = LABELS[page]
  if (!label) return 'ArchMind'
  if (!projectName || page === 'workbench' || page === 'projects') {
    return `${label} · ArchMind`
  }
  return `${projectName} · ${label} · ArchMind`
}
