// 热力图本地筛选 / 本地聚合（与后端 internal/handler/heatmap.go 的判定口径保持一致）
//
// 背景：
//   · 后端 /heatmap/members 曾经在 SQL 里先 LIMIT 1000 再按区域过滤，1000 名之后的成员被截掉，
//     出现「地图上 3 人、明细只有 1 人」；
//   · 明细改为前端本地筛选后，这里用完整成员列表（含预计算的省 / 市中心键）按当前区域筛选。
//   · 全部匹配都用成员 id / 原始字段，绝不按姓名去重或按姓名反查成员（重名成员各自独立）。

export const HEAT_PROVINCES = [
  { name: '北京市', keys: ['北京'] },
  { name: '天津市', keys: ['天津'] },
  { name: '河北省', keys: ['河北'] },
  { name: '山西省', keys: ['山西'] },
  { name: '内蒙古自治区', keys: ['内蒙古', '内蒙'] },
  { name: '辽宁省', keys: ['辽宁'] },
  { name: '吉林省', keys: ['吉林'] },
  { name: '黑龙江省', keys: ['黑龙江'] },
  { name: '上海市', keys: ['上海'] },
  { name: '江苏省', keys: ['江苏'] },
  { name: '浙江省', keys: ['浙江'] },
  { name: '安徽省', keys: ['安徽'] },
  { name: '福建省', keys: ['福建'] },
  { name: '江西省', keys: ['江西'] },
  { name: '山东省', keys: ['山东'] },
  { name: '河南省', keys: ['河南'] },
  { name: '湖北省', keys: ['湖北'] },
  { name: '湖南省', keys: ['湖南'] },
  { name: '广东省', keys: ['广东'] },
  { name: '广西壮族自治区', keys: ['广西'] },
  { name: '海南省', keys: ['海南'] },
  { name: '重庆市', keys: ['重庆'] },
  { name: '四川省', keys: ['四川'] },
  { name: '贵州省', keys: ['贵州'] },
  { name: '云南省', keys: ['云南'] },
  { name: '西藏自治区', keys: ['西藏'] },
  { name: '陕西省', keys: ['陕西'] },
  { name: '甘肃省', keys: ['甘肃'] },
  { name: '青海省', keys: ['青海'] },
  { name: '宁夏回族自治区', keys: ['宁夏'] },
  { name: '新疆维吾尔自治区', keys: ['新疆'] },
  { name: '台湾省', keys: ['台湾'] },
  { name: '香港特别行政区', keys: ['香港'] },
  { name: '澳门特别行政区', keys: ['澳门'] }
]

const MUNICIPALITIES = { 北京市: true, 天津市: true, 上海市: true, 重庆市: true }
const PLACE_PREFIX_RE = /^(?:合葬于|合葬在|葬于|葬在|改葬于|迁葬于|附葬于|移葬于|改葬|迁葬|附葬|移葬|葬)/
const CITY_CUT_RE = /^([\s\S]{0,24}?(?:市|自治州|地区|盟))/
const DISTRICT_RE = /^([\s\S]{0,24}?(?:区|县|旗))/

// normalizeHeatPlace 去全部空白并去掉葬地前缀（合葬于 / 迁葬于 / 附葬于…）
export function normalizeHeatPlace(p) {
  let s = String(p == null ? '' : p).trim()
  if (!s) return ''
  s = s.replace(/\s+/g, '')
  return s.replace(PLACE_PREFIX_RE, '')
}

// detectProvince 从自由文本地名中识别省级行政区（取最长匹配，避免山西/陕西歧义）
export function detectProvince(place) {
  const s = normalizeHeatPlace(place)
  if (!s) return ''
  let best = ''
  let bestLen = 0
  for (const p of HEAT_PROVINCES) {
    for (const k of p.keys) {
      if (s.includes(k) && k.length > bestLen) {
        best = p.name
        bestLen = k.length
      }
    }
  }
  return best
}

export function truncatePlace(p) {
  const s = normalizeHeatPlace(p)
  if (!s) return ''
  const m = s.match(CITY_CUT_RE)
  if (m) return m[1]
  const prov = detectProvince(s)
  if (prov) return prov
  const r = Array.from(s)
  if (r.length > 12) return r.slice(0, 12).join('')
  return s
}

export function stripProvincePrefix(prov, s) {
  if (!prov) return s
  if (s.startsWith(prov)) return s.slice(prov.length)
  for (const p of HEAT_PROVINCES) {
    if (p.name !== prov) continue
    for (const k of p.keys) {
      if (s.startsWith(k)) return s.slice(k.length)
    }
  }
  return s
}

// cityKey 取地级关键字（直辖市取区级），无则返回空（只统计到省）
export function cityKey(prov, place) {
  const s = normalizeHeatPlace(place)
  if (!s) return ''
  if (MUNICIPALITIES[prov]) {
    const rest = stripProvincePrefix(prov, s)
    const m = rest.match(DISTRICT_RE)
    if (m) return m[1]
  }
  const t = truncatePlace(s)
  if (prov && t === prov) return ''
  return stripProvincePrefix(prov, t)
}

// 成员的三类省市键（优先用后端预计算字段，缺省时按同一口径现算）
export function memberRegionInfo(m) {
  const np = String((m && m.native_place) || '')
  const cp = String((m && m.current_place) || '')
  const bp = String((m && m.burial_place) || '')

  let nProv, nCity
  if (m && m.native_province !== undefined) {
    nProv = m.native_province || ''
    nCity = m.native_city || ''
  } else {
    nProv = detectProvince(np)
    nCity = cityKey(nProv, np)
  }

  let cProv, cCity, fromNative
  if (m && m.current_province !== undefined) {
    cProv = m.current_province || ''
    cCity = m.current_city || ''
    fromNative = !!m.current_from_native
  } else {
    cProv = detectProvince(cp)
    fromNative = false
    if (!cProv && nProv) { cProv = nProv; fromNative = true }
    cCity = fromNative ? cityKey(nProv, np) : cityKey(cProv, cp)
  }

  let bProv, bCity
  if (m && m.burial_province !== undefined) {
    bProv = m.burial_province || ''
    bCity = m.burial_city || ''
  } else {
    bProv = detectProvince(bp)
    bCity = cityKey(bProv, bp)
  }
  return { nProv, nCity, cProv, cCity, bProv, bCity, fromNative }
}

// 一行成员命中的类别（与后端 heatRowCats 同口径）
export function memberCategories(info) {
  const out = []
  if (info.nProv) out.push('native')
  if (info.fromNative) out.push('fallback')
  else if (info.cProv) out.push('current')
  if (info.bProv) out.push('burial')
  return out
}

function catOn(cats, k) {
  return !cats || cats[k] !== false
}

function regionHit(province, city, placeProv, placeCity) {
  if (placeProv !== province) return false
  if (!city) return true
  return placeCity === city
}

// filterHeatMembers 按当前区域（省 + 可选市）与类别开关本地筛选成员。
// 返回的每个成员都保留原始 id，重名成员不会被合并。
export function filterHeatMembers(rows, { field = 'native', province = '', city = '', cats = null } = {}) {
  const f = field === 'fallback' ? 'current' : (field || 'native')
  return (rows || []).filter(m => {
    const info = memberRegionInfo(m)
    if (f === 'all') {
      if (catOn(cats, 'native') && regionHit(province, city, info.nProv, info.nCity)) return true
      if (info.fromNative) {
        if (catOn(cats, 'fallback') && regionHit(province, city, info.cProv, info.cCity)) return true
      } else if (catOn(cats, 'current') && regionHit(province, city, info.cProv, info.cCity)) {
        return true
      }
      if (catOn(cats, 'burial') && regionHit(province, city, info.bProv, info.bCity)) return true
      return false
    }
    if (f === 'burial') return catOn(cats, 'burial') && regionHit(province, city, info.bProv, info.bCity)
    if (f === 'current') {
      if (info.fromNative) return catOn(cats, 'fallback') && regionHit(province, city, info.cProv, info.cCity)
      return catOn(cats, 'current') && regionHit(province, city, info.cProv, info.cCity)
    }
    return catOn(cats, 'native') && regionHit(province, city, info.nProv, info.nCity)
  })
}

export function countVisibleMembers(rows, cats) {
  let n = 0
  for (const m of rows || []) {
    const cs = memberCategories(memberRegionInfo(m))
    if (cs.some(k => catOn(cats, k))) n++
  }
  return n
}

function cmpText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

// sortGeoList 省份计数（按人数降序、省名同序）
export function sortGeoList(map) {
  return Object.keys(map || {}).map(province => ({ province, count: map[province] }))
    .sort((a, b) => (b.count - a.count) || cmpText(a.province, b.province))
}

// sortCityMap「省 → 城市计数」（按人数降序、城市名同序）
export function sortCityMap(map) {
  const out = {}
  for (const prov of Object.keys(map || {})) {
    out[prov] = Object.keys(map[prov]).map(name => ({ name, count: map[prov][name] }))
      .sort((a, b) => (b.count - a.count) || cmpText(a.name, b.name))
  }
  return out
}

// computeBurialRegionCounts 用成员预计算的省市键本地统计葬地维度省 / 市人数
export function computeBurialRegionCounts(rows) {
  const geo = {}
  const city = {}
  for (const m of rows || []) {
    const info = memberRegionInfo(m)
    if (!info.bProv) continue
    geo[info.bProv] = (geo[info.bProv] || 0) + 1
    if (info.bCity) {
      if (!city[info.bProv]) city[info.bProv] = {}
      city[info.bProv][info.bCity] = (city[info.bProv][info.bCity] || 0) + 1
    }
  }
  return { geo: sortGeoList(geo), city: sortCityMap(city) }
}

// burialGroups 按葬地原文（去空白 + 去前缀）分组；同组保留全部成员（id/姓名）
export function burialGroups(rows) {
  const groups = new Map()
  for (const m of rows || []) {
    const raw = String((m && m.burial_place) || '').trim()
    if (!raw) continue
    const name = normalizeHeatPlace(raw) || raw
    let g = groups.get(name)
    if (!g) {
      g = { name, count: 0, members: [], province: '', city: '' }
      groups.set(name, g)
      const info = memberRegionInfo(m)
      g.province = info.bProv
      g.city = info.bCity
    }
    g.count++
    g.members.push({ id: m.id, name: String(m.name || '').trim(), generation: m.generation || 0 })
  }
  return Array.from(groups.values()).sort((a, b) => (b.count - a.count) || cmpText(a.name, b.name))
}

function coordOf(v) {
  if (!Array.isArray(v) || v.length < 2) return null
  const lng = Number(v[0])
  const lat = Number(v[1])
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng === 0 || lat === 0) return null
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) return null
  return [lng, lat]
}

// buildLocalBurial 葬地本地聚合（不依赖后端地理编码）：
//   · 按葬地原文分组，同组人数 / 成员姓名一并归集；
//   · 坐标只取「已知坐标」：geocode 缓存（后端只读返回）+ 茔墓志已打点记录；
//   · 已知坐标按成员 id（茔墓 member_id）、地名包含关系匹配，**不按成员姓名匹配**。
// 返回 points（有坐标的落点）、total（全部人数）、pending（未定位的地名数）、total_places。
export function buildLocalBurial(rows, { coords = null, graves = [] } = {}) {
  const groups = burialGroups(rows)
  const byMember = new Map()
  const graveKeys = []
  for (const g of graves || []) {
    const lng = Number(g && g.lng)
    const lat = Number(g && g.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng === 0 || lat === 0) continue
    if (g.member_id) byMember.set(Number(g.member_id), [lng, lat])
    for (const s of [g.address, g.name]) {
      const key = normalizeHeatPlace(s)
      if (key && key.length >= 2) graveKeys.push({ key, coord: [lng, lat] })
    }
  }
  graveKeys.sort((a, b) => b.key.length - a.key.length)

  const cache = new Map()
  for (const [k, v] of Object.entries(coords || {})) {
    const c = coordOf(v)
    const nk = normalizeHeatPlace(k)
    if (c && nk && !cache.has(nk)) cache.set(nk, c)
  }
  const cacheKeys = Array.from(cache.keys()).sort((a, b) => b.length - a.length)

  const points = []
  let pending = 0
  let total = 0
  for (const g of groups) {
    total += g.count
    let coord = null
    for (const mem of g.members) {
      if (mem.id != null && byMember.has(Number(mem.id))) { coord = byMember.get(Number(mem.id)); break }
    }
    if (!coord && cache.has(g.name)) coord = cache.get(g.name)
    if (!coord) {
      for (const gk of graveKeys) {
        if (gk.key.length < 2) continue
        if (g.name.includes(gk.key) || gk.key.includes(g.name)) { coord = gk.coord; break }
      }
    }
    if (!coord) {
      for (const nk of cacheKeys) {
        if (nk.length < 3) continue
        if (g.name.includes(nk) || nk.includes(g.name)) { coord = cache.get(nk); break }
      }
    }
    if (coord) {
      const names = g.members.map(x => x.name).filter(Boolean)
      points.push({
        name: g.name,
        lng: coord[0],
        lat: coord[1],
        count: g.count,
        names: names.slice(0, 30),
        member_ids: g.members.map(x => x.id)
      })
    } else {
      pending++
    }
  }
  points.sort((a, b) => (b.count - a.count) || cmpText(a.name, b.name))
  return { points, total, pending, total_places: groups.length, groups }
}
