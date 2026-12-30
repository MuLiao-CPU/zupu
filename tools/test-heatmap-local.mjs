#!/usr/bin/env node
// 热力图本地筛选 / 葬地本地聚合单测（node tools/test-heatmap-local.mjs）
import {
  detectProvince, truncatePlace, cityKey, normalizeHeatPlace,
  filterHeatMembers, computeBurialRegionCounts, buildLocalBurial, burialGroups, countVisibleMembers
} from '../frontend/src/utils/heatmapLocal.js'

let fail = 0
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++ }

// 1) 省 / 市识别（含直辖市、带前缀的葬地）
ok(detectProvince('湖南省邵阳市隆回县') === '湖南省', '省识别：湖南省邵阳市隆回县 → 湖南省')
ok(cityKey('湖南省', '湖南省邵阳市隆回县') === '邵阳市', '市识别：湖南省邵阳市隆回县 → 邵阳市')
ok(cityKey('福建省', '合葬于福建省泉州市安溪县凤山') === '泉州市', '葬地前缀归一：合葬于福建省泉州市… → 泉州市')
ok(cityKey('北京市', '北京市朝阳区') === '朝阳区', '直辖市取区：北京市朝阳区 → 朝阳区')
ok(truncatePlace('合葬于福建省泉州市安溪县凤山') === '福建省泉州市', '脱敏截断：只保留到市（先去葬地前缀）')
ok(normalizeHeatPlace(' 迁葬于 广东省 广州市 ') === '广东省广州市', '去空白 + 去前缀：迁葬于 广东省 广州市 → 广东省广州市')

// 2) 同名两人：本地筛选保留两条、id 各自独立（不按姓名合并/反查）
const rows = [
  { id: 1001, name: '李重名', generation: 33, branch: '三房', native_place: '湖南省邵阳市隆回县', current_place: '广东省广州市', burial_place: '福建省泉州市安溪县凤山', death_gregorian: '1990', native_province: '湖南省', native_city: '邵阳市', current_province: '广东省', current_city: '广州市', burial_province: '福建省', burial_city: '泉州市', current_from_native: false, categories: ['native', 'current', 'burial'], alive: false },
  { id: 1002, name: '李重名', generation: 33, branch: '三房', native_place: '湖南省邵阳市新宁县', current_place: '', burial_place: '合葬于福建省泉州市安溪县凤山', death_gregorian: '', native_province: '湖南省', native_city: '邵阳市', current_province: '湖南省', current_city: '邵阳市', burial_province: '福建省', burial_city: '泉州市', current_from_native: true, categories: ['native', 'fallback', 'burial'], alive: true },
  { id: 1003, name: '李邵阳', generation: 33, branch: '三房', native_place: '湖南省邵阳市', current_place: '', burial_place: '湖南省邵阳市', death_gregorian: '', native_province: '湖南省', native_city: '邵阳市', current_province: '湖南省', current_city: '邵阳市', burial_province: '湖南省', burial_city: '邵阳市', current_from_native: true, categories: ['native', 'fallback', 'burial'], alive: true }
]
const list = filterHeatMembers(rows, { field: 'native', province: '湖南省', city: '邵阳市' })
ok(list.length === 3, `3 人同市：明细返回 ${list.length} 人（应为 3）`)
ok(new Set(list.map(x => x.id)).size === 3, '同名两人 id 各自独立，没有被姓名合并')
ok(filterHeatMembers(rows, { field: 'native', province: '湖南省', city: '长沙市' }).length === 0, '不同城市不混入')
ok(filterHeatMembers(rows, { field: 'burial', province: '福建省', city: '泉州市' }).map(x => x.id).join(',') === '1001,1002', '葬地维度：泉州市 2 人（含合葬于前缀）')
ok(filterHeatMembers(rows, { field: 'current', province: '湖南省', city: '邵阳市' }).map(x => x.id).join(',') === '1002,1003', '现居地回落祖籍：未迁出 2 人')
ok(filterHeatMembers(rows, { field: 'all', province: '福建省', city: '泉州市' }).length === 2, '全部模式按类别城市命中')
ok(filterHeatMembers(rows, { field: 'all', province: '湖南省', city: '邵阳市', cats: { native: false, current: false, fallback: false, burial: false } }).length === 0, '全部模式图例全关 → 0 人')
ok(countVisibleMembers(rows, { native: true, current: true, fallback: true, burial: true }) === 3, '可见成员按人去重：3 人')

// 3) 葬地本地聚合：同地不同写法合并、人数/名单归集、已知坐标匹配、未定位单独计数
const groups = burialGroups(rows)
ok(groups.length === 2 && groups[0].name === '福建省泉州市安溪县凤山' && groups[0].count === 2, '葬地原文分组：合葬于前缀合并，同组 2 人')
const local = buildLocalBurial(rows, {
  coords: { '福建省泉州市安溪县凤山': [118.2, 25.05] },
  graves: [{ member_id: 1003, address: '湖南省邵阳市', name: '邵阳祖茔', lng: 111.4, lat: 27.2 }]
})
ok(local.total === 3 && local.total_places === 2, '葬地聚合总人数 3 / 地名 2')
ok(local.points.length === 2 && local.pending === 0, '已知坐标（缓存 + 茔墓成员 id）两个落点都能定位')
const pq = local.points.find(p => p.name === '福建省泉州市安溪县凤山')
ok(pq && pq.count === 2 && pq.names.length === 2 && pq.member_ids.join(',') === '1001,1002', '落点带人数、前 10 成员名单与成员 id')
const ph = local.points.find(p => p.name === '湖南省邵阳市')
ok(ph && ph.lng === 111.4 && ph.member_ids.join(',') === '1003', '未按姓名匹配：按成员 id 找到其茔墓坐标')
const localNoCoord = buildLocalBurial(rows, { coords: {}, graves: [] })
ok(localNoCoord.points.length === 0 && localNoCoord.pending === 2, '无已知坐标时只计 pending，人数仍完整')
const counts = computeBurialRegionCounts(rows)
const fj = counts.geo.find(x => x.province === '福建省')
const qz = (counts.city['福建省'] || []).find(x => x.name === '泉州市')
ok(fj && fj.count === 2 && qz && qz.count === 2, '本地省市计数：福建省 / 泉州市 2 人（与明细一致）')
ok((counts.city['湖南省'] || []).find(x => x.name === '邵阳市').count === 1, '本地省市计数：湖南省 / 邵阳市 1 人')

console.log(fail ? `\n${fail} 项失败` : '\n全部通过')
process.exit(fail ? 1 : 0)
