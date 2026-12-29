<template>
  <span class="bd-switch no-print"><span class="bd-label">生卒</span>
    <el-switch v-model="on" size="small" @change="onChange" /></span>
</template>
<script setup>
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { loadShowBirthDeath, saveShowBirthDeath } from '../utils/birthDeathSetting'
const emit = defineEmits(['change'])
const on = ref(true)
onMounted(async () => { on.value = await loadShowBirthDeath(); emit('change', on.value) })
async function onChange(v) {
  emit('change', v)
  try { await saveShowBirthDeath(v); ElMessage.success(v ? '已显示生卒' : '已隐藏生卒（生年卒年都不显示）') }
  catch (e) { ElMessage.error('生卒开关保存失败：' + (e?.response?.data?.error || e?.message || e)) }
}
</script>
<style scoped>
.bd-switch { display: inline-flex; align-items: center; gap: 5px; }
.bd-label { font-size: 12px; color: #8c5a3c; white-space: nowrap; }
</style>
