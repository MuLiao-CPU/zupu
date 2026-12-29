// 世代自动顺移：保存前预览 + 确认弹窗（成员编辑弹窗与宝塔式方位快捷添加共用同一份口径）
import { ElMessageBox } from 'element-plus'
import api from '../api'

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

// 向后端要「谁从几世变几世」的清单（只读，不写库）；预览失败不阻塞保存（新版后端保存时仍会兜底重算）
export async function previewGenerationShift(payload) {
  try {
    const { data } = await api.post('/members/generation-preview', payload)
    return data || null
  } catch (e) {
    return null
  }
}

export function generationShiftHtml(plan) {
  const rows = Array.isArray(plan.changes) ? plan.changes : []
  const shown = rows.slice(0, 30)
  const html = shown.map(e => {
    const rel = e.relation ? `（${escHtml(e.relation)}）` : ''
    const detail = e.changed
      ? `第 ${e.from} 世 → <b style="color:#e6a23c">第 ${e.to} 世</b>`
      : `第 ${e.to} 世（不变）`
    return `<div style="line-height:1.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(e.name)}${rel}：${detail}</div>`
  }).join('')
  const more = rows.length > shown.length ? `<div style="color:#909399">… 等共 ${rows.length} 人</div>` : ''
  return `<div style="max-width:540px">
    <div style="color:#606266;line-height:1.7;margin-bottom:6px">按父系层数重算整支，保存后以下成员的世代会顺移：</div>
    <div style="max-height:300px;overflow:auto;border-top:1px solid #ebeef5;border-bottom:1px solid #ebeef5;padding:6px 0">${html}${more}</div>
    <div style="color:#909399;font-size:12px;line-height:1.7;margin-top:6px">确认后保存并生效；点「取消」不保存。</div>
  </div>`
}

export async function confirmGenerationShift(plan) {
  try {
    await ElMessageBox.confirm(generationShiftHtml(plan), '世代自动顺移', {
      dangerouslyUseHTMLString: true,
      type: 'warning',
      confirmButtonText: '确认并保存',
      cancelButtonText: '取消',
      closeOnClickModal: false
    })
    return true
  } catch (e) {
    return false
  }
}
