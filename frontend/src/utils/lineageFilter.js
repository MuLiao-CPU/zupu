// 世系图可视化筛选（纯函数，无 Vue 依赖，可 node 单测）
//
// 四项能力共用同一口径「上行父节点」：
//   有养父/嗣父/继父等承嗣关系时父 = 承嗣父（嗣父优先于养父，与后端 fillAdoptFather 一致），
//   上行链/两人关系路径经承嗣父往上走、同样变色；入赘挂岳父时父 = 岳父；
//   其余父 = 生父，无生父取生母（与 lineageParentId 同口径）。旁支不变色。

import { lineageParentId } from './lineage.js'
import { ruzhuiHangParents } from './ruzhui.js'

export function memberName(m) {
  if (!m) return ''
  return m.name || ((m.surname || '') + (m.given_name || ''))
}

// 建父映射：id -> 父 id（0 = 无父/根）。ruzhuiHangOn 控制入赘是否挂岳父。
export function buildParentMap(members, { ruzhuiHangOn = true } = {}) {
  const list = Array.isArray(members) ? members : []
  const ids = new Set(list.map(m => Number(m && m.id)))
  const ruzhuiHang = ruzhuiHangParents(list, ruzhuiHangOn)
  const parent = new Map()
  for (const m of list) {
    if (!m) continue
    const id = Number(m.id)
    let p = Number(m.adopt_father_id) || 0
    if (!p && Array.isArray(m.adoptions)) {
      // 接口没带 adopt_father_id 时从 adoptions 推：嗣父优先，其次养父（继父等同口径）
      for (const kind of ['嗣父', '养父']) {
        const hit = m.adoptions.find(a => a && String(a.kind || '嗣父').trim() === kind && Number(a.father_id) > 0)
        if (hit) { p = Number(hit.father_id); break }
      }
    }
    if (!p) {
      const rz = ruzhuiHang.get(id)
      if (rz && rz.fatherInLawId) p = Number(rz.fatherInLawId)
    }
    if (!p) p = lineageParentId(m)
    if (p === id || !ids.has(p)) p = 0
    parent.set(id, p)
  }
  return parent
}

export function buildChildrenMap(parentMap) {
  const children = new Map()
  for (const [id, p] of parentMap) {
    if (!p) continue
    if (!children.has(p)) children.set(p, [])
    children.get(p).push(id)
  }
  return children
}

// 世代区间过滤：返回区间内成员 id 集合；from/to 任一为空返回 null（不过滤）
export function generationRangeIds(members, from, to) {
  const f = Number(from) || 0
  const t = Number(to) || 0
  if (!f && !t) return null
  const lo = f && t ? Math.min(f, t) : (f || -Infinity)
  const hi = f && t ? Math.max(f, t) : (t || Infinity)
  const out = new Set()
  for (const m of members || []) {
    const g = Number(m && m.generation)
    if (Number.isFinite(g) && g >= lo && g <= hi) out.add(Number(m.id))
  }
  return out
}

// 上行链：[本人, 父, 祖父, …, 始祖]（防环）
export function ancestorChain(parentMap, id) {
  const chain = []
  const seen = new Set()
  let cur = Number(id) || 0
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    chain.push(cur)
    cur = parentMap.get(cur) || 0
  }
  return chain
}

// 选中人物前后辈范围：向上 up 辈祖先 + 向下 down 辈后代（含本人）
export function neighborhoodIds(parentMap, childrenMap, id, up, down) {
  const out = new Set()
  const start = Number(id) || 0
  if (!start) return out
  out.add(start)
  const upN = Math.max(0, Number(up) || 0)
  const chain = ancestorChain(parentMap, start)
  for (let i = 1; i <= upN && i < chain.length; i++) out.add(chain[i])
  const downN = Math.max(0, Number(down) || 0)
  let frontier = [start]
  for (let d = 0; d < downN; d++) {
    const next = []
    for (const cur of frontier) {
      for (const c of childrenMap.get(cur) || []) {
        if (!out.has(c)) { out.add(c); next.push(c) }
      }
    }
    frontier = next
    if (!frontier.length) break
  }
  return out
}

// 两人最近共祖：返回 { ancestorId, distA, distB, pathA, pathB } 或 null（无共祖）
// pathA/pathB 为各自到共祖的上行链（含本人与共祖）
export function nearestCommonAncestor(parentMap, a, b) {
  const chainA = ancestorChain(parentMap, a)
  const chainB = ancestorChain(parentMap, b)
  if (!chainA.length || !chainB.length) return null
  const posB = new Map(chainB.map((id, i) => [id, i]))
  for (let i = 0; i < chainA.length; i++) {
    const j = posB.get(chainA[i])
    if (j !== undefined) {
      return {
        ancestorId: chainA[i],
        distA: i,
        distB: j,
        pathA: chainA.slice(0, i + 1),
        pathB: chainB.slice(0, j + 1)
      }
    }
  }
  return null
}

// 两人关系文字说明：只报可确算的共祖与代数距离，不编造堂/表称谓
export function relationText(members, parentMap, a, b) {
  const byId = new Map((members || []).map(m => [Number(m && m.id), m]))
  const nameOf = (id) => memberName(byId.get(Number(id))) || ('#' + id)
  const genOf = (id) => {
    const g = Number(byId.get(Number(id)) && byId.get(Number(id)).generation)
    return Number.isFinite(g) && g > 0 ? `第${g}世` : ''
  }
  if (!a || !b) return ''
  if (Number(a) === Number(b)) return `${nameOf(a)} 与本人为同一人`
  const r = nearestCommonAncestor(parentMap, a, b)
  if (!r) return `${nameOf(a)} 与 ${nameOf(b)} 在本谱内无共同祖先（不同支/外姓入谱）`
  const anc = nameOf(r.ancestorId)
  const ancGen = genOf(r.ancestorId)
  if (r.distA === 0) return `${nameOf(a)} 是 ${nameOf(b)} 的直系祖先，相隔 ${r.distB} 代`
  if (r.distB === 0) return `${nameOf(b)} 是 ${nameOf(a)} 的直系祖先，相隔 ${r.distA} 代`
  const sameGen = r.distA === r.distB
  return `共祖：${anc}${ancGen ? '（' + ancGen + '）' : ''}；${nameOf(a)} 距共祖 ${r.distA} 代，${nameOf(b)} 距共祖 ${r.distB} 代` +
    (sameGen ? '，两人同辈' : `，两人相差 ${Math.abs(r.distA - r.distB)} 辈`)
}

// 五服内亲属集合（以本人为中心，不含本人）：
//   上至高祖（上 4 代）、下至玄孙（下 4 代），旁系至同高祖的族兄弟一辈。
//   判定：本人上行到共祖 a 代（a≤4），对方从共祖下行 b 代，a+b≤8 且世代差 |a-b|≤4。
//   父节点口径与上行链一致（过继经嗣父/养父、入赘经岳父），配偶不在五服血亲内。
export function wufuSet(parentMap, childrenMap, id) {
  const out = new Set()
  const start = Number(id) || 0
  if (!start) return out
  const chain = ancestorChain(parentMap, start) // [本人, 父, 祖, 曾祖, 高祖, …]
  for (let a = 0; a <= 4 && a < chain.length; a++) {
    const anc = chain[a]
    // 从共祖向下 BFS，b 为下行代数
    let frontier = [anc]
    const seen = new Set([anc])
    for (let b = 0; b <= 8 - a; b++) {
      if (Math.abs(a - b) <= 4) {
        for (const cur of frontier) if (cur !== start) out.add(cur)
      }
      if (b === 8 - a) break
      const next = []
      for (const cur of frontier) {
        for (const c of childrenMap.get(cur) || []) {
          if (!seen.has(c)) { seen.add(c); next.push(c) }
        }
      }
      frontier = next
      if (!frontier.length) break
    }
  }
  out.delete(start)
  return out
}

// 九族内亲属集合（以本人为中心九代，不含本人）：
//   上至高祖、下至玄孙（世代 ±4），旁系为同出高祖的各支后代：
//   本人上行到共祖 a 代（a≤4），对方从共祖下行 b 代，世代差 |a-b|≤4（不限 a+b）。
//   比五服（a+b≤8）更宽，五服内必在九族内。父节点口径同五服。
export function jiuzuSet(parentMap, childrenMap, id) {
  const out = new Set()
  const start = Number(id) || 0
  if (!start) return out
  const chain = ancestorChain(parentMap, start)
  for (let a = 0; a <= 4 && a < chain.length; a++) {
    const anc = chain[a]
    let frontier = [anc]
    const seen = new Set([anc])
    for (let b = 0; b <= a + 4; b++) {
      if (Math.abs(a - b) <= 4) {
        for (const cur of frontier) if (cur !== start) out.add(cur)
      }
      if (b === a + 4) break
      const next = []
      for (const cur of frontier) {
        for (const c of childrenMap.get(cur) || []) {
          if (!seen.has(c)) { seen.add(c); next.push(c) }
        }
      }
      frontier = next
      if (!frontier.length) break
    }
  }
  out.delete(start)
  return out
}

// 交集多个 id 集合（null 视为不过滤）；全 null 返回 null
export function intersectIdSets(sets) {
  let out = null
  for (const s of sets || []) {
    if (!s) continue
    if (!out) { out = new Set(s); continue }
    for (const id of [...out]) if (!s.has(id)) out.delete(id)
  }
  return out
}
