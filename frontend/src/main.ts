import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { i18n } from './i18n'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import './style/element-theme.css'

const app = createApp(App)

// 设置 Element Plus 弹层基础 zIndex
app.use(ElementPlus, {
  zIndex: 3000, // 默认 2000，这里提高更安全
})

app.use(i18n)
app.use(router)       // 注册路由
app.mount('#app')
