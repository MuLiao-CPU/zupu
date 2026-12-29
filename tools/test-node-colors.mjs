// 世系图节点配色（性别 / 已逝）单测（node tools/test-node-colors.mjs）
import {
  SEX_NODE_COLORS, SPOUSE_NODE_COLORS, NAME_INK, DEAD_MARK,
  nodeColors, sexColors, isDeceased, deadBadgePos, nameColors,
  TREE_COLOR_DEFAULTS, TREE_COLOR_PRESETS, applyTreeColors, colorTone,
  deriveDeadColor, deriveStrokeColor, deriveTextColor, deriveDeadTextColor, normalizeHexColor,
  contrastOnWhite, TEXT_MIN_CONTRAST
} from '../frontend/src/utils/treePalette.js'

let fail = 0
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++ }

// 1) 四种组合（男/女 × 活/逝）底色两两不同
const sonAlive = nodeColors(1, false)
const sonDead = nodeColors(1, true)
const daughterAlive = nodeColors(2, false)
const daughterDead = nodeColors(2, true)
const fills = [sonAlive.fill, sonDead.fill, daughterAlive.fill, daughterDead.fill]
ok(new Set(fills).size === 4, `4 种组合底色各不相同（${fills.join(' / ')}）`)

// 2) 儿子沿用改前色值，女儿换粉；已逝仅在同性别色系内压暗
ok(sonAlive.fill === '#e8d5b8' && sonDead.fill === '#d9cbb6', '儿子：活 #e8d5b8 / 已逝 #d9cbb6（沿用改前）')
ok(daughterAlive.fill === '#f6dce2' && daughterDead.fill === '#e2cbd2', '女儿：活 #f6dce2 / 已逝 #e2cbd2')
ok(daughterAlive.fill !== sonAlive.fill && daughterAlive.stroke !== sonAlive.stroke, '女儿与儿子底色 + 描边都不同')
ok(daughterDead.fill !== daughterAlive.fill && daughterDead.fill !== sonDead.fill, '女儿·已逝 与 女儿·活 / 儿子·已逝 都不同')
ok(daughterDead.stroke === daughterAlive.stroke, '女儿·已逝仍保持女儿描边（性别不丢）')

// 3) 性别兜底：0/空/异常按男色，字符串 '2' 也认女
ok(sexColors(2) === SEX_NODE_COLORS.female && sexColors('2') === SEX_NODE_COLORS.female, "gender=2 / '2' 用女色")
ok(sexColors(1) === SEX_NODE_COLORS.male && sexColors(0) === SEX_NODE_COLORS.male && sexColors(undefined) === SEX_NODE_COLORS.male, 'gender=1/0/空 用男色（老数据不变）')

// 4) 已逝口径：卒年 / 卒月 / 年号 / 干支 / 「已逝」标记（death_era）都算
ok(isDeceased({ death_gregorian: '1900' }) === true, '有卒年 → 已逝')
ok(isDeceased({ death_era: '已逝' }) === true, '「已逝/已故」标记（存 death_era）→ 已逝')
ok(isDeceased({ death_lunar: '正月初一' }) === true, '只有农历卒期 → 已逝')
ok(isDeceased({ death_ganzhi: '甲子' }) === true, '只有卒干支 → 已逝')
ok(isDeceased({ death_gregorian: '  ' }) === false && isDeceased({}) === false && isDeceased(null) === false, '空白 / 无卒期 → 在世')

// 5) 公共常量（图例与配偶框用）保持原值
ok(NAME_INK.alive === '#3a3226' && NAME_INK.dead === '#7a6a52', '姓名墨色沿用改前')
ok(SPOUSE_NODE_COLORS.fill === '#f5efe0' && SPOUSE_NODE_COLORS.stroke === '#c4a080', '配偶框保持原色（不按性别染色）')
ok(DEAD_MARK.text === '卒' && DEAD_MARK.size > 0 && DEAD_MARK.fill !== DEAD_MARK.ink, '卒角标常量完整且可读')
const bp = deadBadgePos(100, 200, 92, 58)
ok(bp.x === 101 && bp.y === 200 + 58 - 1 - DEAD_MARK.size, `卒角标定位在节点框左下角（${JSON.stringify(bp)}）`)

// 6) 颜色可选：主色 → 已逝 / 描边自动推导（不写死两套色值）
const lum = (h) => { const n = parseInt(String(h).slice(1), 16); return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255) }
ok(TREE_COLOR_DEFAULTS.male === '#e8d5b8' && TREE_COLOR_DEFAULTS.female === '#f6dce2', '默认主色 = 改前（男宣纸/女粉）')
ok(normalizeHexColor('#DDE7FA') === '#dde7fa' && normalizeHexColor('blue') === '' && normalizeHexColor(null) === '', '颜色规范化：大写转小写，非法返回空串')
ok(deriveDeadColor('#dde7fa') === '#c5d3ee', `推导：女·蓝 #dde7fa → 已逝 ${deriveDeadColor('#dde7fa')}（期望 #c5d3ee）`)
ok(deriveStrokeColor('#dde7fa') === '#7c99d1', `推导：女·蓝 #dde7fa → 描边 ${deriveStrokeColor('#dde7fa')}（期望 #7c99d1）`)
ok(lum(deriveDeadColor('#dde7fa')) < lum('#dde7fa') && lum(deriveStrokeColor('#dde7fa')) < lum(deriveDeadColor('#dde7fa')), '同色系深浅顺序：活 > 已逝 > 描边')

// 只把女儿色从粉换成蓝：女儿活/逝/描边全变，儿子（含已逝）保持默认
applyTreeColors({ female: '#dde7fa' })
const blueF = nodeColors(2, false), blueFD = nodeColors(2, true)
ok(blueF.fill === '#dde7fa' && blueF.stroke === '#7c99d1', `女儿·活 → ${blueF.fill} / 描边 ${blueF.stroke}`)
ok(blueFD.fill === '#c5d3ee' && blueFD.stroke === '#7c99d1' && blueFD.fill !== blueF.fill, `女儿·已逝 → ${blueFD.fill}（蓝的暗色，不是写死的粉暗色）`)
ok(nodeColors(1, false).fill === '#e8d5b8' && nodeColors(1, true).fill === '#d9cbb6' && nodeColors(1, false).stroke === '#8c5a3c', '只换女儿色：儿子活/逝/描边不变')
ok(SEX_NODE_COLORS.female.fill === '#dde7fa' && SEX_NODE_COLORS.female.deadFill === '#c5d3ee' && SEX_NODE_COLORS.female.stroke === '#7c99d1', '图例/节点共用同一份响应式色值')

// 儿子也换色
applyTreeColors({ male: '#d4e0f2', female: '#dde7fa' })
const blueM = nodeColors(1, false), blueMD = nodeColors(1, true)
ok(blueM.fill === '#d4e0f2' && blueM.stroke === '#7c97c0' && blueMD.fill === '#bfcde4', `儿子·蓝 → 活 ${blueM.fill} / 已逝 ${blueMD.fill} / 描边 ${blueM.stroke}`)
ok(new Set([blueM.fill, blueMD.fill, blueF.fill, blueFD.fill]).size === 4, '男女都选蓝色系：4 种组合底色仍两两不同')

// 每个预设色系都能自动推导出更暗的已逝色与描边（无遗漏写死）
for (const sex of ['male', 'female']) {
  const bad = TREE_COLOR_PRESETS[sex].filter(p => {
    const t = colorTone(p.fill, TREE_COLOR_DEFAULTS[sex])
    return !(lum(t.deadFill) < lum(t.fill) && lum(t.stroke) < lum(t.fill) && t.stroke === t.initial)
  })
  ok(bad.length === 0, `${sex} 预设（${TREE_COLOR_PRESETS[sex].map(p => p.label).join('/')}）全部走自动推导`)
}

// 6.5) 纯文字连线文字色：女儿=女儿主色推导的深色（已逝再暗一档/去饱和），儿子沿用 NAME_INK
applyTreeColors({})   // 回到默认两色再验文字色
const lum2 = lum
ok(deriveTextColor('#f6dce2') === '#94354b' && deriveDeadTextColor('#f6dce2') === '#783242', `纯文字·女 默认粉：在世文字 ${deriveTextColor('#f6dce2')} / 已逝 ${deriveDeadTextColor('#f6dce2')}`)
ok(deriveTextColor('#dde7fa') === '#2a54a4' && deriveDeadTextColor('#dde7fa') === '#2a4985', `纯文字·女 蓝色系：在世文字 ${deriveTextColor('#dde7fa')} / 已逝 ${deriveDeadTextColor('#dde7fa')}`)
ok(lum2(deriveDeadTextColor('#f6dce2')) < lum2(deriveTextColor('#f6dce2')) && lum2(deriveDeadTextColor('#dde7fa')) < lum2(deriveTextColor('#dde7fa')), '纯文字·女：已逝文字比在世更暗')
ok(nameColors(1, false) === NAME_INK.alive && nameColors(1, true) === NAME_INK.dead, `纯文字·子：文字沿用 NAME_INK（${nameColors(1, false)} / ${nameColors(1, true)}）`)
ok(nameColors(2, false) === deriveTextColor('#f6dce2') && nameColors(2, true) === deriveDeadTextColor('#f6dce2'), '纯文字·女：文字取女儿色系推导值（在世/已逝）')
ok(nameColors('2', false) === nameColors(2, false) && nameColors(0, false) === nameColors(1, false), "纯文字性别兜底：'2' 判女，0/其它按儿子深墨")
{
  applyTreeColors({ female: '#dde7fa' })
  ok(nameColors(2, false) === '#2a54a4' && nameColors(2, true) === '#2a4985', `纯文字·女 换蓝：文字 ${nameColors(2, false)} / ${nameColors(2, true)}`)
  ok(nameColors(1, false) === NAME_INK.alive && nameColors(1, true) === NAME_INK.dead, '纯文字·子 换女儿色后仍用原深墨/已逝灰')
  const badText = TREE_COLOR_PRESETS.female.filter(p => !(lum2(deriveDeadTextColor(p.fill)) < lum2(deriveTextColor(p.fill))))
  ok(badText.length === 0, '纯文字·女：全部预设都推出更暗的已逝文字色')
  applyTreeColors({})
  ok(nameColors(2, false) === '#94354b' && nameColors(2, true) === '#783242', '纯文字·女：恢复默认粉后文字色恢复')
}

// 6.6) 自定义主色（设置页「自定义…」取色板）：与预设走完全同一套推导，且文字色做可读性钳制
{
  const custom = '#a0c4ff'
  applyTreeColors({ female: custom })
  const c = nodeColors(2, false), cd = nodeColors(2, true)
  ok(c.fill === custom && c.stroke === deriveStrokeColor(custom) && cd.fill === deriveDeadColor(custom), `自定义色 ${custom}：主色/已逝/描边全部自动推导（${cd.fill} / ${c.stroke}）`)
  ok(c.stroke !== '#c18490' && cd.fill !== '#e2cbd2', '自定义色不沿用默认粉的已逝/描边')
  ok(nameColors(2, false) === deriveTextColor(custom) && nameColors(2, true) === deriveDeadTextColor(custom), `自定义色纯文字：在世 ${nameColors(2, false)} / 已逝 ${nameColors(2, true)}`)
  ok(nodeColors(1, false).fill === '#e8d5b8' && nodeColors(1, true).fill === '#d9cbb6', '只改女儿自定义色：儿子色不变')

  // 对比度钳制：预设 + 极端自定义色，在世/已逝文字都 ≥4.5:1，且已逝始终更暗
  const all = [...TREE_COLOR_PRESETS.male, ...TREE_COLOR_PRESETS.female].map(p => p.fill)
    .concat([custom, '#ffffff', '#000000', '#ffff00', '#00ff00', '#808080'])
  const low = all.filter(x => contrastOnWhite(deriveTextColor(x)) < TEXT_MIN_CONTRAST || contrastOnWhite(deriveDeadTextColor(x)) < TEXT_MIN_CONTRAST)
  ok(low.length === 0, `文字色白底对比度全部 ≥${TEXT_MIN_CONTRAST}:1（含 #ffffff / #000000 / #ffff00 等极端自定义色）`)
  const notDarker = all.filter(x => contrastOnWhite(deriveDeadTextColor(x)) <= contrastOnWhite(deriveTextColor(x)))
  ok(notDarker.length === 0, '自定义/预设：已逝文字色都比在世更暗（极深色也不会撞成同一黑）')
  ok(deriveTextColor('#ffffff') === '#757575' && deriveDeadTextColor('#ffffff') === '#6b6b6b', `#ffffff 钳制结果：在世 ${deriveTextColor('#ffffff')} / 已逝 ${deriveDeadTextColor('#ffffff')}（原公式会掉到 4.29:1）`)
  ok(deriveTextColor('#000000') === '#1a1a1a' && deriveDeadTextColor('#000000') === '#0a0a0a', `#000000 钳制结果：在世 ${deriveTextColor('#000000')} / 已逝 ${deriveDeadTextColor('#000000')}（不再同色纯黑）`)
  ok(deriveTextColor('#f6dce2') === '#94354b' && deriveTextColor('#dde7fa') === '#2a54a4', '钳制不改变默认粉/预设蓝的文字色（逐值一致）')
  applyTreeColors({})
}

// 非法值回落默认；恢复默认后与改前逐值一致
applyTreeColors({ male: 'not-a-color', female: '#DDE7FA' })
ok(nodeColors(1, false).fill === '#e8d5b8' && nodeColors(2, false).fill === '#dde7fa', '非法男色回落默认；大写女色规范化生效')
applyTreeColors({})
ok(nodeColors(1, false).fill === '#e8d5b8' && nodeColors(1, true).fill === '#d9cbb6' && nodeColors(1, false).stroke === '#8c5a3c'
  && nodeColors(2, false).fill === '#f6dce2' && nodeColors(2, true).fill === '#e2cbd2' && nodeColors(2, false).stroke === '#c18490',
  '恢复默认 = 改前男/女·活/逝 + 描边逐值一致')

if (fail) { console.error(`\n❌ ${fail} 项失败`); process.exit(1) }
console.log('\n=== 全部通过 ===')
