<template>
  <div id="app">
    <el-config-provider :locale="elementLocale">
      <router-view />
    </el-config-provider>
  </div>
</template>

<script setup lang="ts">
import { elementLocale } from './i18n'
</script>

<style lang="scss">
@use '@/style/main.scss';
</style>
