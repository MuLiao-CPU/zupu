// 书页排版防环/去重（垂珠内嵌世系图、纯文字书页共用）。
// 背景：选子分支带直系祖先链后，名单里可能同时有分支成员、房支外祖先、
// 占位断线（父未找到）与过继/入赘改挂；父位一旦成环或名单有重复行，
// 旧排版的递归 place / subtree 会无限展开（RangeError: Maximum call stack
// size exceeded），整支人全部没排进书页。这里在排版前统一：
//   1) 按 id 去重（祖先链与分支成员重复时保留先出现的一行，direct_ancestor 标记合并）；
//   2) 父位成环时切断环上的一条边（被切者按独立根排版，人不丢失）；
//   3) subtree 带 visited，环/重复子女不再无限展开。

export function dedupeMembersById(list) {
  const seen = new Map()
  const out = []
  for (const m of list || []) {
    if (!m) continue
    const id = Number(m.id)
    if (!id) { out.push(m); continue }
    const prev = seen.get(id)
    if (prev) {
      if (m.direct_ancestor && !prev.direct_ancestor) prev.direct_ancestor = true
      continue
    }
    seen.set(id, m)
    out.push(m)
  }
  return out
}

// parentOfRaw(m) -> 父 id（0 = 无）。返回 { parentOf, cutIds }：
// parentOf(m) 给出防环后的父 id（父不在名单内/自指/成环切边时为 0）。
export function safeParentOf(list, parentOfRaw) {
  const ids = new Set((list || []).map(m => Number(m && m.id)).filter(Boolean))
  const parent = new Map()
  for (const m of list || []) {
    const id = Number(m && m.id)
    if (!id) continue
    let pid = Number(parentOfRaw(m)) || 0
    if (pid === id || !ids.has(pid)) pid = 0
    parent.set(id, pid)
  }
  // 迭代找环：沿父链上行，颜色 1=本趟路径上，2=已确认无环
  const state = new Map()
  const cutIds = []
  for (const start of parent.keys()) {
    if (state.get(start) === 2) continue
    const path = []
    let cur = start
    while (cur && state.get(cur) !== 2) {
      if (state.get(cur) === 1) {
        // cur 在本趟路径上再次出现 → 成环，切断 cur 的父边，环上其余人照常挂链
        parent.set(cur, 0)
        cutIds.push(cur)
        break
      }
      state.set(cur, 1)
      path.push(cur)
      cur = parent.get(cur) || 0
    }
    path.forEach(id => state.set(id, 2))
  }
  const parentOf = (m) => {
    if (!m) return 0
    return parent.get(Number(m.id)) || 0
  }
  return { parentOf, cutIds }
}

// 带 visited 的后代展开（kidsOf(id) -> 成员数组）；环/重复子女只收一次。
export function safeSubtreeIds(kidsOf, rootId) {
  const out = []
  const seen = new Set()
  const st = [rootId]
  while (st.length) {
    const c = st.pop()
    if (seen.has(c)) continue
    seen.add(c)
    out.push(c)
    const ks = kidsOf(c) || []
    for (let i = ks.length - 1; i >= 0; i--) st.push(ks[i].id)
  }
  return out
}

// 排版失败友好提示（堆栈只进控制台，不直接显示给用户）
export function bookLayoutErrorText(e) {
  try { console.error('[书页排版]', e) } catch (_) { /* ignore */ }
  return '世系图排版失败，其余内容不受影响。请刷新重试；若仍失败，请把浏览器控制台的报错信息发给维护者。'
}
