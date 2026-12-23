// src/router/index.ts
import { createRouter, createWebHistory } from 'vue-router'
import { watch } from 'vue'
import { locale, t } from '@/i18n'
import Layout from '@/layout/index.vue'
import { hasModule, landingPath, refreshAccess, modulePaths } from '@/utils/access'

const routes = [
  {
    path: '/',
    component: Layout,
    children: [
      {
        path: 'permissions', redirect: '/permissions/roles'
      },
      {
        path: 'permissions/roles', name: 'Permissions', component: () => import('../views/permissions/index.vue'),
        meta: { title: '账号与角色权限', requiresAuth: true }
      },
      {
        path: 'permissions/product-fields', name: 'ProductFieldPermissions',
        component: () => import('../views/permissions/ProductFields.vue'),
        meta: { title: '产品字段权限', requiresAuth: true }
      },
      {
        path: 'no-access', name: 'NoAccess',
        component: () => import('../views/permissions/NoAccess.vue'),
        meta: { title: '等待授权', requiresAuth: true }
      },
      // 访问 / 时，重定向到 /homeView
      {
        path: '',
        redirect: 'homeView'
      },
      {
        path: 'homeView',
        name: 'HomeView',
        component: () => import('../views/HomeView.vue'),
        meta: { title: '首页', requiresAuth: true }
      },
      {
        path: 'products',
        name: 'Products',
        component: () => import('../views/ProductList/index.vue'),
        meta: { title: '产品管理', requiresAuth: true }
      },
      {
        path: 'tasks',
        name: 'Tasks',
        component: () => import('../views/tasks/index.vue'),
        meta: { title: '任务管理', requiresAuth: true }
      },
      {
        path: 'creatProduct',
        name: 'CreatProduct',
        component: () => import('../views/ProductList/creatProduct.vue'),
        meta: { title: '新增产品', requiresAuth: true }
      },
      {
        path: 'viewProduct',
        name: 'ViewProduct',
        component: () => import('../views/ProductList/viewProduct.vue'),
        meta: { title: '产品详情', requiresAuth: true }
      },
      {
        path: 'materials', name: 'Materials', component: () => import('../views/materials/index.vue'),
        meta: { title: '素材管理', requiresAuth: true }
      },
      {
        path: 'h5-login-info', name: 'H5LoginInfo', component: () => import('../views/h5Accounts/index.vue'),
        meta: { title: '登录信息', requiresAuth: true }
      },
      {
        path: 'departments',
        name: 'Departments',
        component: () => import('../views/departments/index.vue'),
        meta: { title: '部门管理', requiresAuth: true }
      },
      {
        path: 'profile',
        name: 'Profile',
        component: () => import('../views/profile/index.vue'),
        meta: { title: '个人中心', requiresAuth: true }
      },
      {
        path: 'inventory',
        name: 'Inventory',
        component: () => import('../views/inventory/index.vue'),
        meta: { title: '库存管理', requiresAuth: true }
      },
      {
        path: 'orders',
        name: 'Orders',
        component: () => import('../views/orders/index.vue'),
        meta: { title: 'C端订单', requiresAuth: true }
      },
      {
        path: 'orders/:id',
        name: 'OrderDetail',
        component: () => import('../views/orders/detail.vue'),
        meta: { title: '订单详情', requiresAuth: true }
      },
      {
        path: 'b2b-orders',
        name: 'B2bOrders',
        component: () => import('../views/b2bOrders/index.vue'),
        meta: { title: 'B端订单', requiresAuth: true }
      },
      {
        path: 'b2b-orders/:id',
        name: 'B2bOrderDetail',
        component: () => import('../views/b2bOrders/detail.vue'),
        meta: { title: 'B端订单详情', requiresAuth: true }
      },
      {
        path: 'shop-stats',
        name: 'ShopStats',
        component: () => import('../views/shopStats/index.vue'),
        meta: { title: '店铺数据', requiresAuth: true }
      },
      {
        path: 'logistics',
        name: 'Logistics',
        component: () => import('../views/logistics/index.vue'),
        meta: { title: '物流管理', requiresAuth: true }
      },
    ]
  },
  {
    path: '/login',
    name: 'Login',
    component: () => import('../views/login/LoginView.vue'),
    meta: { title: '登录', requiresAuth: false }
  },
  // 可选：添加通配符路由处理 404
  {
    path: '/:pathMatch(.*)*',
    redirect: '/'
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

// 站点名称：广州集客电子业务管理平台
const SITE_NAME = '广州集客电子业务管理平台'

// 全局守卫
router.beforeEach(async (to, _from, next) => {
  const pageTitle = to.meta?.title as string
  document.title = pageTitle ? `${t(pageTitle)} - ${t(SITE_NAME)}` : t(SITE_NAME)

  const token = localStorage.getItem('token')
  const isAuthenticated = !!token

  // 如果目标路由需要认证，但未登录
  if (to.meta.requiresAuth && !isAuthenticated) {
    next('/login')
    return
  }

  if (isAuthenticated) {
    try { await refreshAccess() }
    catch { next(false); return }
    const module = Object.entries(modulePaths).find(([, path]) => to.path === path || to.path.startsWith(path + '/'))?.[0]
      || (['/creatProduct', '/viewProduct', '/inventory'].includes(to.path) ? 'products' : undefined)
    if (module && !hasModule(module)) { next(landingPath()); return }
  }

  if (to.path === '/login' && isAuthenticated) {
    next(landingPath())
  } else {
    next()
  }
})

watch([locale, router.currentRoute], () => {
  const title = router.currentRoute.value.meta.title as string
  document.title = title ? t(title) + ' - ' + t(SITE_NAME) : t(SITE_NAME)
})
export default router
