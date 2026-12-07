# Vue 3 + TypeScript + Vite

界面根据浏览器语言偏好自动显示中文、英语、法语、意大利语、德语、西班牙语或日语，无手动语言入口。不支持的语言回退英语，地区变体归入对应语言，中文变体使用简体中文。刷新、重新打开页面和浏览器语言变化时重新识别；业务内容保留原文。Element Plus 组件的日期、分页等文字同步自动切换。

与 H5 统一使用 Vue I18n（Composition API），模板使用 `$t()`，脚本使用 `t()`（来自 `useI18n()` 或全局 `i18n.global`），没有自定义翻译函数。语言识别及 Vue I18n 入口在 `src/i18n/index.ts`，管理界面词典由同级 H5 项目的 `scripts/ui-catalog.txt` 维护。修改后在 H5 项目运行 `node scripts/build-ui-catalog.cjs` 更新两个项目；不要直接修改生成的 `catalog.ts`。业务内容应原样显示或通过 `{p0}` 等命名参数传入，避免把业务内容作为翻译键。

This template should help get you started developing with Vue 3 and TypeScript in Vite. The template uses Vue 3 `<script setup>` SFCs, check out the [script setup docs](https://v3.vuejs.org/api/sfc-script-setup.html#sfc-script-setup) to learn more.

Learn more about the recommended Project Setup and IDE Support in the [Vue Docs TypeScript Guide](https://vuejs.org/guide/typescript/overview.html#project-setup).
