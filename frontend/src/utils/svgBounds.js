// SVG 路径包围盒（只解析 M/L 数值坐标；树图连线都是简单折线）。
// 用途：视野裁剪时预计算一次，避免 pan/zoom 每帧对每条路径做正则解析。
// 解析失败/坐标不足时返回无限大包围盒（始终视为可见，保持旧行为）。
export function pathBounds(d) {
  const nums = String(d).match(/-?\d+(?:\.\d+)?/g)
  if (!nums || nums.length < 4) return { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity }
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = +nums[i], y = +nums[i + 1]
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  return { x0, y0, x1, y1 }
}

export function boundsHitRect(b, r) {
  return b.x1 > r.x0 && b.x0 < r.x1 && b.y1 > r.y0 && b.y0 < r.y1
}
