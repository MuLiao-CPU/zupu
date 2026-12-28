// 已故判定（成员/配偶共用）：卒年四列（公历/农历/干支/年号含去世标记）
// 任一非空即已故，四列皆空才是在世。与后端 aliveCondSQL 同口径。
export function isDeceased(p) {
  if (!p) return false
  return ['death_gregorian', 'death_lunar', 'death_ganzhi', 'death_era']
    .some(k => String(p[k] || '').trim() !== '')
}
