<template>
  <span class="tree-legend" :title="isText
    ? '姓名文字颜色按性别区分（女儿用女儿色系深色，已逝再暗一档/去饱和 + 「卒」角标；颜色可在「系统设置 → 家族设置 → 世系图颜色」更换）'
    : '节点底色按性别区分（已逝 = 同色系压暗 + 「卒」角标，与性别叠加；颜色可在「系统设置 → 家族设置 → 世系图颜色」更换）'">
    <!-- 纯文字连线：姓名没有底色，图例用「文字颜色」示例（与节点实际文字色一致） -->
    <template v-if="isText">
      <span class="lg-item"><i class="lg-text" :style="{ color: NAME_INK.alive }">男</i></span>
      <span class="lg-item"><i class="lg-text" :style="{ color: SEX_NODE_COLORS.female.text }">女</i></span>
      <label class="lg-item lg-dead-toggle" title="勾选显示生卒（含时间）与已逝标记，取消隐藏"><input type="checkbox" :checked="showBirthDeathState" @change="onDeadToggle" /><i class="lg-swatch lg-swatch-dead" :style="{ background: DEAD_MARK.fill, color: DEAD_MARK.ink }">{{ DEAD_MARK.text }}</i>已逝</label>
    </template>
    <!-- 宝塔式 / 苏式垂吊 / 苏式垂丝：节点是底色块，图例仍用色块 -->
    <template v-else>
      <span class="lg-item"><i class="lg-swatch" :style="{ background: SEX_NODE_COLORS.male.fill, borderColor: SEX_NODE_COLORS.male.stroke }"></i>男</span>
      <span class="lg-item"><i class="lg-swatch" :style="{ background: SEX_NODE_COLORS.female.fill, borderColor: SEX_NODE_COLORS.female.stroke }"></i>女</span>
      <span class="lg-item"><i class="lg-swatch lg-swatch-dead" :style="{ background: DEAD_MARK.fill, color: DEAD_MARK.ink }">{{ DEAD_MARK.text }}</i>已逝</span>
    </template>
  </span>
</template>

<script setup>
// 节点配色图例（工具栏；不进 SVG/导出/谱书）。色值全部来自 utils/treePalette.js。
// variant="box"（默认，宝塔/垂吊/垂丝）：底色色块；variant="text"（纯文字连线）：文字颜色示例。
import { computed, onMounted } from 'vue'
import { loadShowBirthDeath, saveShowBirthDeath, showBirthDeathState } from '../utils/birthDeathSetting'
import { SEX_NODE_COLORS, DEAD_MARK, NAME_INK } from '../utils/treePalette'

const props = defineProps({
  variant: { type: String, default: 'box' }
})
const isText = computed(() => props.variant === 'text')
onMounted(() => { if (isText.value) loadShowBirthDeath() })
async function onDeadToggle(e) { try { await saveShowBirthDeath(e.target.checked) } catch {} }
</script>

<style scoped>
.tree-legend { display: inline-flex; align-items: center; gap: 10px; font-size: 12px; color: #8a7f6d; white-space: nowrap; }
.lg-item { display: inline-flex; align-items: center; gap: 4px; }
.lg-swatch { display: inline-block; box-sizing: border-box; width: 14px; height: 14px; border-radius: 3px; border: 1px solid transparent; font-style: normal; font-size: 10px; line-height: 12px; text-align: center; }
.lg-swatch-dead { font-size: 9px; }
.lg-dead-toggle { cursor: pointer; }
.lg-text { font-style: normal; font-weight: 600; font-size: 13px; line-height: 14px; font-family: "Songti SC", "SimSun", serif; }
</style>
