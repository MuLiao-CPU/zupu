<template>
  <div class="lineage-filter">
    <div class="lf-block" :class="{ active: genFrom || genTo }">
      <div class="lf-title">① 世代范围</div>
      <div class="lf-row">
      <el-input-number v-model="genFrom" size="small" :min="1" :controls="false" placeholder="起世" style="width:72px" />
      <span class="lf-sep">—</span>
      <el-input-number v-model="genTo" size="small" :min="1" :controls="false" placeholder="止世" style="width:72px" />
      <span class="lf-sep">世（留空不限）</span>
      <span v-if="visibleCount !== null" class="lf-count">当前显示 {{ visibleCount }} 人</span>
      <el-button size="small" type="danger" plain @click="clearAll">清除全部筛选</el-button>
    </div></div>
    <div class="lf-block" :class="{ active: focusId }">
      <div class="lf-title">② 选人 · 前后辈 · 上行线</div>
      <div class="lf-row">
      <el-select v-model="focusId" size="small" filterable clearable placeholder="输入姓名搜索选人" style="width:280px;max-width:70vw">
        <el-option v-for="o in options" :key="o.id" :label="o.label" :value="o.id" />
      </el-select>
      <span class="lf-sep">上行线自动变红；前后辈 上</span>
      <el-input-number v-model="up" size="small" :min="0" :max="50" :controls="false" style="width:52px" />
      <span class="lf-sep">辈 下</span>
      <el-input-number v-model="down" size="small" :min="0" :max="50" :controls="false" style="width:52px" />
      <span class="lf-sep">辈</span>
      <el-checkbox v-model="onlyNeighborhood" size="small" :disabled="!focusId">只显示前后辈</el-checkbox>
    </div></div>
    <div class="lf-block" :class="{ active: personA && personB }">
      <div class="lf-title">③ 两人关系（称谓）</div>
      <div class="lf-row">
      <el-select v-model="personA" size="small" filterable clearable placeholder="甲：输入姓名" style="width:250px;max-width:60vw">
        <el-option v-for="o in options" :key="o.id" :label="o.label" :value="o.id" />
      </el-select>
      <el-select v-model="personB" size="small" filterable clearable placeholder="乙：输入姓名" style="width:250px;max-width:60vw">
        <el-option v-for="o in options" :key="o.id" :label="o.label" :value="o.id" />
      </el-select>
      <el-checkbox v-model="onlyRelationPath" size="small" :disabled="!personA || !personB">只显示关系路径</el-checkbox>
      <span v-if="relation" class="lf-relation">{{ relation }}</span>
    </div></div>
    <div class="lf-block" :class="{ active: kinMode }">
      <div class="lf-title">④ 五服 / 九族</div>
      <div class="lf-row">
      <el-button size="small" :type="kinMode === 'wufu' ? 'primary' : 'default'" :disabled="!focusId" @click="toggleKin('wufu')">五服{{ kinMode === 'wufu' ? ' ✓' : '' }}</el-button>
      <el-button size="small" :type="kinMode === 'jiuzu' ? 'success' : 'default'" :disabled="!focusId" @click="toggleKin('jiuzu')">九族{{ kinMode === 'jiuzu' ? ' ✓' : '' }}</el-button>
      <el-checkbox v-model="onlyKin" size="small" :disabled="!kinMode">只显示{{ kinMode === 'jiuzu' ? '九族' : '五服' }}内</el-checkbox>
      <span v-if="!focusId" class="lf-sep">先在上面选人，再点五服/九族</span>
      <span v-else-if="kinMode" :class="kinMode === 'jiuzu' ? 'lf-jiuzu' : 'lf-wufu'">{{ kinMode === 'jiuzu' ? '九族' : '五服' }}内共 {{ kinCount }} 人（已加背景色）</span>
    </div></div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import {
  buildParentMap, buildChildrenMap, generationRangeIds, ancestorChain,
  neighborhoodIds, relationPathIds, relationText, intersectIdSets, memberOptionLabels, wufuSet, jiuzuSet
} from '../utils/lineageFilter'

const props = defineProps({
  members: { type: Array, default: () => [] },
  ruzhuiHangOn: { type: Boolean, default: true }
})
const emit = defineEmits(['change'])

const genFrom = ref(null)
const genTo = ref(null)
const focusId = ref(null)
const up = ref(3)
const down = ref(3)
const onlyNeighborhood = ref(false)
const kinMode = ref('') // '' | 'wufu' 五服 | 'jiuzu' 九族（互斥切换）
const onlyKin = ref(false)
function toggleKin(mode) { kinMode.value = kinMode.value === mode ? '' : mode }
const personA = ref(null)
const personB = ref(null)
const onlyRelationPath = ref(false)

// 同名提示以关系名称为主（父：某某 · 子：某某），世代只作无关系时的回退
const options = computed(() => memberOptionLabels(props.members))

const parentMap = computed(() => buildParentMap(props.members, { ruzhuiHangOn: props.ruzhuiHangOn }))
const childrenMap = computed(() => buildChildrenMap(parentMap.value))

const relation = computed(() => {
  if (!personA.value || !personB.value) return ''
  return relationText(props.members, parentMap.value, personA.value, personB.value)
})

const wufuIds = computed(() => (kinMode.value === 'wufu' && focusId.value)
  ? wufuSet(parentMap.value, childrenMap.value, focusId.value, props.members) : new Set())
const jiuzuIds = computed(() => (kinMode.value === 'jiuzu' && focusId.value)
  ? jiuzuSet(parentMap.value, childrenMap.value, focusId.value, props.members) : new Set())
const kinCount = computed(() => kinMode.value === 'jiuzu' ? jiuzuIds.value.size : wufuIds.value.size)

const state = computed(() => {
  const sets = []
  sets.push(generationRangeIds(props.members, genFrom.value, genTo.value))
  if (focusId.value && onlyNeighborhood.value) {
    sets.push(neighborhoodIds(parentMap.value, childrenMap.value, focusId.value, up.value, down.value, props.members))
  }
  let relationPath = null
  if (personA.value && personB.value) {
    // 赘婿与妻族人路径经妻子，其余到共祖
    relationPath = relationPathIds(props.members, parentMap.value, personA.value, personB.value)
    if (onlyRelationPath.value) sets.push(relationPath || new Set([Number(personA.value), Number(personB.value)]))
  }
  if (kinMode.value && focusId.value && onlyKin.value) {
    const kin = kinMode.value === 'jiuzu' ? jiuzuIds.value : wufuIds.value
    sets.push(new Set([...kin, Number(focusId.value)]))
  }
  const visibleIds = intersectIdSets(sets)
  const highlightIds = new Set()
  if (focusId.value) ancestorChain(parentMap.value, focusId.value).forEach(id => highlightIds.add(id))
  if (relationPath) relationPath.forEach(id => highlightIds.add(id))
  return { visibleIds, highlightIds, wufuIds: wufuIds.value, jiuzuIds: jiuzuIds.value, relationText: relation.value }
})

const visibleCount = computed(() => state.value.visibleIds ? state.value.visibleIds.size : null)

watch(state, (s) => emit('change', s), { immediate: true })

function clearAll() {
  genFrom.value = null
  genTo.value = null
  focusId.value = null
  onlyNeighborhood.value = false
  kinMode.value = ''
  onlyKin.value = false
  personA.value = null
  personB.value = null
  onlyRelationPath.value = false
}
</script>

<style scoped>
.lineage-filter { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 10px; margin-bottom: 10px; font-size: 13px; }
.lf-block { border: 1.5px solid #e0d2ba; border-radius: 10px; background: #fffdf7; padding: 8px 12px 10px; }
.lf-block.active { border-color: #c0392b; background: #fdf3ec; box-shadow: 0 0 0 2px rgba(192,57,43,.15); }
.lf-title { font-weight: 700; color: #8c5a3c; margin-bottom: 6px; font-size: 13px; }
.lf-block.active .lf-title { color: #c0392b; }
.lf-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.lf-sep { color: #999; font-size: 12px; }
.lf-relation { color: #8c2b1e; font-weight: 600; }
.lf-count { color: #b35c00; font-weight: 600; font-size: 12px; }
.lf-wufu { color: #b35c00; font-weight: 600; }
.lf-jiuzu { color: #1e7d4f; font-weight: 600; }
</style>
