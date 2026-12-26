<template>
  <span v-if="account.initial_password == null">—</span>
  <el-tag v-else-if="account.initial_password === 0" size="small" type="success">{{ $t('已修改') }}</el-tag>
  <span v-else-if="account.employee_active === 0 || !account.status">{{ $t('已停用') }}</span>
  <el-button v-else link type="primary" @click="shown = !shown">{{ shown ? '123456 · ' + $t('隐藏') : $t('查看初始密码') }}</el-button>
</template>
<script setup lang="ts">
import { ref } from 'vue'
defineProps<{ account: { initial_password?: number; employee_active?: number; status: number } }>()
const shown = ref(false)
</script>
