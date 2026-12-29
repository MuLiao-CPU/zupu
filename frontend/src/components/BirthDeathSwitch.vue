<template>
  <span class="bd-switch no-print"><span class="bd-label">生卒</span>
    <el-switch v-model="on" size="small" @change="onChange" /></span>
</template>
<script setup>
import { computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { loadShowBirthDeath, saveShowBirthDeath, showBirthDeathState } from '../utils/birthDeathSetting'
const emit = defineEmits(['change'])
// 直接绑共享状态：垂珠页等别处改了生卒开关，本组件与宿主视图同步跟随，
// 不再各存一份、切视图读到旧值（问题3）。
const on = computed({
  get: () => showBirthDeathState.value,
  set: (v) => { showBirthDeathState.value = !!v }
})
onMounted(async () => { emit('change', await loadShowBirthDeath()) })
async function onChange(v) {
  emit('change', v)
  try { await saveShowBirthDeath(v); ElMessage.success(v ? '已显示生卒' : '已隐藏生卒（生年卒年都不显示）') }
  catch (e) {
    // 保存失败：开关与宿主视图一起回滚，不留「界面关了、服务器还开着」的假象
    showBirthDeathState.value = !v
    emit('change', !v)
    ElMessage.error('生卒开关保存失败：' + (e?.response?.data?.error || e?.message || e))
  }
}
</script>
<style scoped>
.bd-switch { display: inline-flex; align-items: center; gap: 5px; }
.bd-label { font-size: 12px; color: #8c5a3c; white-space: nowrap; }
</style>
