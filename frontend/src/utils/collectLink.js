// 采集链接拼接（唯一入口；设置页与单测共用）
//
// 优先级：
//   1) 后端返回的 url —— 系统设置里填了「外网访问地址」（settings.public_base_url）时由后端拼好
//      （= public_base_url + /collect/<token>）；
//   2) 前端已知的 public_base_url（兼容旧后端，或刚保存设置还没刷新列表）→ <base>/collect/<token>；
//   3) 都没有 → 当前浏览器访问地址 location.origin（保持改前行为：管理员从外网域名访问后台时，
//      链接本身就自动是外网域名，不需要手动填）。
//
// 注意：这里只做拼接，不做「内网地址 → 外网地址」的自动猜测；外网地址由管理员填写（或从反代头识别）。

// normalizeBaseUrl 去掉首尾空白与结尾多余斜杠（https://x.com:8443/ → https://x.com:8443）
export function normalizeBaseUrl(v) {
  return String(v || '').trim().replace(/\/+$/, '')
}

export function collectLinkFor(token, { url = '', publicBaseUrl = '', origin = '' } = {}) {
  const t = String(token || '')
  if (url) return url
  const base = normalizeBaseUrl(publicBaseUrl) || normalizeBaseUrl(origin)
  return `${base}/collect/${t}`
}
