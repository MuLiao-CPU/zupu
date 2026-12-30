<template>
  <div class="review">
    <el-tabs v-model="tab">
      <el-tab-pane label="待审核" name="pending">
        <el-table :data="pending" v-loading="loading" empty-text="暂无待审核的修改">
          <el-table-column label="对象" min-width="140">
            <template #default="{ row }">
              <el-tag size="small" :type="entityTagType(row.entity_type)">
                {{ entityText(row.entity_type) }}
              </el-tag>
              <span class="target-name">{{ draftTarget(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="actionType(row.action)">{{ actionText(row.action) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="内容" min-width="200">
            <template #default="{ row }">{{ draftSummary(row) }}</template>
          </el-table-column>
          <el-table-column label="提交人" prop="submitted_by_name" width="100" />
          <el-table-column label="提交时间" prop="created_at" width="170" />
          <el-table-column label="操作" width="230" fixed="right">
            <template #default="{ row }">
              <el-button size="small" text type="info" @click="viewChanges(row)">查看修改</el-button>
              <el-button size="small" type="success" @click="review(row, 'approve')">通过</el-button>
              <el-button size="small" type="danger" @click="review(row, 'reject')">驳回</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="已处理" name="done">
        <el-table :data="done" v-loading="loading" empty-text="暂无已处理的修改">
          <el-table-column label="对象" min-width="140">
            <template #default="{ row }">
              <el-tag size="small" :type="entityTagType(row.entity_type)">
                {{ entityText(row.entity_type) }}
              </el-tag>
              <span class="target-name">{{ draftTarget(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="actionType(row.action)">{{ actionText(row.action) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="内容" min-width="180">
            <template #default="{ row }">{{ draftSummary(row) }}</template>
          </el-table-column>
          <el-table-column label="提交人" prop="submitted_by_name" width="100" />
          <el-table-column label="结果" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="row.status === 'approved' ? 'success' : 'danger'">
                {{ row.status === 'approved' ? '已通过' : '已驳回' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="审核人" prop="reviewer_name" width="100" />
          <el-table-column label="说明" prop="reason" min-width="140" show-overflow-tooltip />
          <el-table-column label="操作" width="90" fixed="right">
            <template #default="{ row }">
              <el-button size="small" text type="info" @click="viewChanges(row)">查看修改</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="采集交叉比对" name="cross">
        <div class="cross-bar">
          <el-button type="primary" :loading="crossRunning" @click="runCross">运行交叉比对</el-button>
          <span v-if="crossLastRun" class="cross-meta">
            上次运行：{{ crossLastRun.ran_at }} · {{ crossLastRun.submissions }} 份采集 ·
            {{ crossLastRun.suggestions }} 条关系建议 · {{ crossLastRun.conflicts }} 条冲突
            <template v-if="crossLastRun.duration_ms">（{{ crossLastRun.duration_ms }} ms）</template>
          </span>
        </div>
        <el-alert type="info" :closable="false" show-icon class="cross-alert"
          title="只产出待确认建议/冲突，不会自动写库；确认关系建议会写入成员关系（成员详情「亲属关系 → 采集比对确认」可见），驳回后重复运行不会再出现。" />
        <el-radio-group v-model="crossFilter" size="small" class="cross-filter">
          <el-radio-button value="pending">待确认（{{ crossPending.length }}）</el-radio-button>
          <el-radio-button value="done">已处理（{{ crossDone.length }}）</el-radio-button>
        </el-radio-group>
        <el-table :data="crossFilter === 'pending' ? crossPending : crossDone" v-loading="crossLoading"
          empty-text="暂无交叉比对结果，点「运行交叉比对」生成建议">
          <el-table-column label="类型" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="row.kind === 'conflict' ? 'warning' : 'primary'">
                {{ row.kind === 'conflict' ? '冲突' : '关系建议' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="关系 / 标题" min-width="260">
            <template #default="{ row }">
              <div class="cross-title">{{ row.title }}</div>
              <div class="cross-sub">
                {{ row.relation }} · 置信度
                <el-tag size="small" :type="confidenceType(row.confidence)" effect="plain">{{ confidenceText(row.confidence) }}</el-tag>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="双方" min-width="190">
            <template #default="{ row }">
              <div class="cross-party">{{ subjectText(row.subject_a) }}</div>
              <div v-if="row.subject_b && (row.subject_b.name || row.subject_b.submission_id)" class="cross-party">{{ subjectText(row.subject_b) }}</div>
            </template>
          </el-table-column>
          <el-table-column label="依据" min-width="170">
            <template #default="{ row }">
              <span class="cross-evidence">{{ evidenceSummary(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="96">
            <template #default="{ row }">
              <el-tag v-if="row.status === 'pending'" size="small" type="warning">待确认</el-tag>
              <el-tag v-else-if="row.status === 'confirmed'" size="small" type="success">已确认</el-tag>
              <el-tag v-else size="small" type="danger">已驳回</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="230" fixed="right">
            <template #default="{ row }">
              <el-button size="small" text type="info" @click="viewEvidence(row)">查看依据</el-button>
              <template v-if="row.status === 'pending'">
                <el-button size="small" type="success" @click="reviewCross(row, 'approve')">{{ row.kind === 'conflict' ? '知悉' : '确认' }}</el-button>
                <el-button size="small" type="danger" @click="reviewCross(row, 'reject')">驳回</el-button>
              </template>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <!-- 修改详情弹窗 -->
    <el-dialog v-model="changesVisible" :title="`修改详情 · ${changesTarget}`" width="600px">
      <el-alert v-if="changesDeleted" type="danger" :closable="false" :title="changesDeletedDesc || '该修改为删除操作，相关记录将被删除'" />
      <el-table v-else :data="changes" size="small" max-height="440" empty-text="无字段级差异（可能是新增或改名）">
        <el-table-column prop="field" label="字段" width="130" />
        <el-table-column label="原值" min-width="180">
          <template #default="{ row }"><span class="diff-old">{{ row.from }}</span></template>
        </el-table-column>
        <el-table-column label="新值" min-width="180">
          <template #default="{ row }"><span class="diff-new">{{ row.to }}</span></template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button @click="changesVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- 比对依据弹窗 -->
    <el-dialog v-model="evidenceVisible" :title="`比对依据 · ${evidenceTitle}`" width="640px">
      <div v-if="evidenceReason" class="ev-reason">{{ evidenceReason }}</div>
      <div v-for="(e, i) in evidenceList" :key="i" class="ev-item">
        <div class="ev-text">{{ e.text }}</div>
        <div class="ev-meta">
          采集提交 #{{ e.submission_id || e.draft_id }}<template v-if="e.owner_name"> · {{ e.owner_name }}</template>
          <template v-if="e.target_father"> · 对方父亲：{{ e.target_father }}</template>
        </div>
      </div>
      <el-empty v-if="!evidenceList.length" description="无更多依据" :image-size="40" />
      <template #footer>
        <el-button @click="evidenceVisible = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api from '../api'
import { formatLifeDates } from '../utils/dateFormat'

const tab = ref('pending')
const pending = ref([])
const done = ref([])
const loading = ref(false)

const changesVisible = ref(false)
const changes = ref([])
const changesTarget = ref('')
const changesDeleted = ref(false)
const changesDeletedDesc = ref('')

// ===== 采集交叉比对 =====
const crossPending = ref([])
const crossDone = ref([])
const crossFilter = ref('pending')
const crossLoading = ref(false)
const crossRunning = ref(false)
const crossLastRun = ref(null)
const evidenceVisible = ref(false)
const evidenceTitle = ref('')
const evidenceReason = ref('')
const evidenceList = ref([])

function actionText(a) {
  return { create: '新增', update: '修改', delete: '删除', rename: '改名' }[a] || a
}
function actionType(a) {
  return { create: 'success', update: 'primary', delete: 'danger', rename: 'warning' }[a] || 'info'
}
function entityText(t) {
  return { member: '成员', spouse: '配偶', event: '大事记', article: '文章', cemetery: '祠墓', generation_word: '字辈派语', member_bio: '成员生平', spouse_bio: '配偶生平' }[t] || t
}
function entityTagType(t) {
  return { member: 'primary', spouse: 'warning', event: 'success', article: 'info', cemetery: 'info', generation_word: 'info', member_bio: 'primary', spouse_bio: 'warning' }[t] || 'info'
}

function parsePayload(row) {
  try { return JSON.parse(row.payload || '{}') } catch (e) { return {} }
}

function draftTarget(row) {
  const p = parsePayload(row)
  switch (row.entity_type) {
    case 'member':
    case 'spouse':
      if (row.action === 'create' || row.action === 'update') {
        return p.name || p.given_name || p.surname || `#${row.entity_id}`
      }
      return `#${row.entity_id}`
    case 'event':
      return p.title || `#${row.entity_id}`
    case 'article':
      return p.title || `#${row.entity_id}`
    case 'cemetery':
      return p.name || `#${row.entity_id}`
    case 'generation_word':
      return p.branch || '总谱'
    case 'member_bio':
    case 'spouse_bio':
      if (row.action === 'create' || row.action === 'update') return p.title || `#${row.entity_id}`
      return `#${row.entity_id}`
  }
  return `#${row.entity_id}`
}

function draftSummary(row) {
  const p = parsePayload(row)
  // 改名：带上姓（外姓入谱开关开时可能连姓一起改，只显示名会看不出来）
  if (row.action === 'rename') return `改为「${(p.surname || '') + (p.given_name || '')}」`
  if (row.action === 'delete') {
    // 删除类无字段级差异，展示对象提示
    return '删除该记录'
  }
  if (row.action === 'create') {
    // 新增：展示核心字段
    if (row.entity_type === 'member' || row.entity_type === 'spouse') {
      const parts = []
      if (p.generation) parts.push(`${p.generation}世`)
      if (p.given_name) parts.push(p.given_name)
      if (p.birth_gregorian) parts.push(formatLifeDates(p))
      return parts.join(' · ') || '（详见修改）'
    }
    if (p.title) return `「${p.title}」`
    if (p.name) return `「${p.name}」`
    if (row.entity_type === 'generation_word') return `派语「${p.branch || '总谱'}」`
    return '（详见修改）'
  }
  // update：展示变更字段概览
  const ch = row.changes || []
  if (ch.length) {
    const names = ch.map(c => c.field)
    return names.slice(0, 4).join('、') + (names.length > 4 ? ` 等${names.length}项` : '')
  }
  return '（详见修改）'
}

// 打开「查看修改」弹窗
function viewChanges(row) {
  changesTarget.value = `${entityText(row.entity_type)} · ${draftTarget(row)}（${actionText(row.action)}）`
  changes.value = []
  changesDeleted.value = false
  if (row.action === 'delete') {
    changesDeleted.value = true
    // 删除对象描述（后端固化于 changes 或 summary）
    const desc = (row.changes && row.changes[0] && row.changes[0].from) || row.summary || draftTarget(row)
    changesDeletedDesc.value = `删除：${desc}`
  } else {
    changes.value = row.changes || []
  }
  changesVisible.value = true
}

function confidenceText(c) {
  return { strong: '强', medium: '中', weak: '弱' }[c] || c || '未知'
}
function confidenceType(c) {
  return { strong: 'success', medium: 'warning', weak: 'info' }[c] || 'info'
}
function subjectText(s) {
  if (!s || (!s.name && !s.submission_id && !s.member_id)) return '—'
  const parts = [s.name || '未署名']
  if (s.generation) parts.push(`${s.generation}世`)
  if (s.branch) parts.push(`房支：${s.branch}`)
  if (s.father_name) parts.push(`父：${s.father_name}`)
  if (s.member_id) parts.push(`成员#${s.member_id}`)
  else if (s.submission_id) parts.push(`采集#${s.submission_id}`)
  return parts.join(' · ')
}
function evidenceSummary(row) {
  const list = row.evidence || []
  if (!list.length) return row.kind === 'conflict' ? (row.reason || '见详情') : '（无）'
  const first = list.slice(0, 2).map(e => e.text).join('；')
  return list.length > 2 ? `${first} 等${list.length}条` : first
}
function viewEvidence(row) {
  evidenceTitle.value = row.title || ''
  evidenceReason.value = row.reason || ''
  evidenceList.value = row.evidence || []
  evidenceVisible.value = true
}
async function loadCross() {
  crossLoading.value = true
  try {
    const [a, b] = await Promise.all([
      api.get('/collect-cross/suggestions', { params: { status: 'pending' } }),
      api.get('/collect-cross/suggestions', { params: { status: 'done' } })
    ])
    crossPending.value = a.data?.items || []
    crossDone.value = b.data?.items || []
    crossLastRun.value = a.data?.last_run || b.data?.last_run || null
  } catch (e) {
    ElMessage.error('加载交叉比对结果失败：' + (e?.response?.data?.error || e.message))
  } finally {
    crossLoading.value = false
  }
}
async function runCross() {
  if (crossRunning.value) return
  crossRunning.value = true
  try {
    const { data } = await api.post('/collect-cross/run', {})
    const s = data?.summary || {}
    crossLastRun.value = data?.last_run || s || null
    ElMessage.success(`比对完成：${s.suggestions || 0} 条关系建议、${s.conflicts || 0} 条冲突（参与 ${s.submissions || 0} 份采集）`)
    await loadCross()
  } catch (e) {
    ElMessage.error('运行交叉比对失败：' + (e?.response?.data?.error || e.message))
  } finally {
    crossRunning.value = false
  }
}
async function reviewCross(row, action) {
  const isConflict = row.kind === 'conflict'
  let reason = ''
  if (action === 'reject') {
    try {
      const { value } = await ElMessageBox.prompt('请填写驳回/忽略理由', isConflict ? '忽略冲突' : '驳回建议', {
        inputPlaceholder: '例如：无史料依据 / 同名不同人',
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消'
      })
      reason = value || ''
    } catch (e) {
      return
    }
  } else {
    const msg = isConflict
      ? '确认已知悉这条冲突提示？确认后仅记录状态，不会改动族谱数据。'
      : '确认写入这条亲属关系？确认后写入成员关系（成员详情「亲属关系」可见）。'
    try {
      await ElMessageBox.confirm(msg, isConflict ? '知悉冲突' : '确认关系', {
        type: 'warning', confirmButtonText: isConflict ? '知悉' : '确认', cancelButtonText: '取消'
      })
    } catch (e) {
      return
    }
  }
  try {
    await api.post(`/collect-cross/suggestions/${row.id}/review`, { action, reason })
    ElMessage.success(action === 'approve' ? (isConflict ? '已记录知悉' : '已确认并写入成员关系') : '已驳回')
    await loadCross()
  } catch (e) {
    ElMessage.error('处理失败：' + (e?.response?.data?.error || e.message))
  }
}

async function load() {
  loading.value = true
  try {
    const [a, b] = await Promise.all([
      api.get('/drafts', { params: { status: 'pending' } }),
      api.get('/drafts', { params: { status: 'done' } })
    ])
    pending.value = a.data || []
    done.value = b.data || []
  } catch (e) {
    ElMessage.error('加载审核队列失败：' + (e?.response?.data?.error || e.message))
  } finally {
    loading.value = false
  }
  await loadCross()
}

async function review(row, action) {
  const verb = action === 'approve' ? '通过' : '驳回'
  let reason = ''
  if (action === 'reject') {
    try {
      const { value } = await ElMessageBox.prompt('请填写驳回理由', '驳回', {
        inputPlaceholder: '例如：缺少史料依据，请补充后重新提交',
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消'
      })
      reason = value || ''
    } catch (e) {
      return
    }
  } else {
    try {
      await ElMessageBox.confirm('确认通过这条修改？通过后立即写入正式谱系。', '审核通过', {
        type: 'warning', confirmButtonText: '确认通过', cancelButtonText: '取消'
      })
    } catch (e) {
      return
    }
  }
  try {
    await api.post(`/drafts/${row.id}/review`, { action, reason })
    ElMessage.success(action === 'approve' ? '已通过并写入正式库' : '已驳回')
    load()
  } catch (e) {
    ElMessage.error('审核失败：' + (e?.response?.data?.error || e.message))
  }
}

onMounted(load)
</script>

<style scoped>
.review { padding: 4px; }
.target-name { margin-left: 8px; font-weight: 500; }
.diff-old { color: #c45656; }
.diff-new { color: #67c23a; }
.cross-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.cross-meta { font-size: 12px; color: #7a6c58; }
.cross-alert { margin-bottom: 10px; }
.cross-filter { margin-bottom: 10px; }
.cross-title { font-weight: 500; line-height: 1.5; }
.cross-sub { font-size: 12px; color: #7a6c58; margin-top: 2px; }
.cross-party { font-size: 12px; line-height: 1.6; }
.cross-evidence { font-size: 12px; color: #6f604c; line-height: 1.6; }
.ev-reason { margin-bottom: 10px; padding: 8px 10px; background: #fdf6ec; border-radius: 6px; color: #8a6d3b; font-size: 13px; line-height: 1.6; }
.ev-item { padding: 8px 0; border-bottom: 1px dashed #eadfc9; }
.ev-item:last-child { border-bottom: 0; }
.ev-text { font-size: 13px; color: #3d3428; line-height: 1.6; }
.ev-meta { font-size: 12px; color: #96866e; margin-top: 2px; }
</style>
