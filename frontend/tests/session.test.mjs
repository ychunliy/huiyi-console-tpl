import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const axios = require('axios')
const ts = require('typescript')
let sessionId = 0

async function setup(token = 'old-token') {
  const values = new Map([['token', token], ['userInfo', '{"username":"admin"}']])
  const redirects = []
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    removeItem: key => values.delete(key)
  }
  globalThis.window = {
    location: { pathname: '/h5-login-info', replace: path => redirects.push(path) }
  }
  const session = await import(`../src/utils/session.ts?case=${++sessionId}`)
  return { values, redirects, session }
}

function errorFor(data, { token = 'old-token', url = '/api/media-admin/h5-accounts', status = 401 } = {}) {
  const config = { url, headers: { Authorization: `Bearer ${token}` } }
  return new axios.AxiosError('Request failed', 'ERR_BAD_REQUEST', config, {}, { status, data, config })
}

function mediaClient(session) {
  const source = readFileSync(new URL('../src/api/media.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const module = { exports: {} }
  vm.runInNewContext(outputText, {
    module, exports: module.exports,
    require(name) {
      if (name === 'axios') return axios
      if (name === '@/utils/request') return { baseURL: '/' }
      if (name === '@/utils/session') return session
      throw new Error(`Unexpected import: ${name}`)
    },
    localStorage: globalThis.localStorage
  })
  return module.exports.mediaRequest
}

test('ERP 凭证失效后清除登录并提示重新登录，并发错误只跳转一次', async () => {
  const { session, values, redirects } = await setup()
  const error = errorFor({ code: 401, message: '认证令牌无效或已过期' })
  await Promise.all([session.handleUnauthorized(error, true), session.handleUnauthorized(error, true)])
  assert.equal(values.has('token'), false)
  assert.equal(values.has('userInfo'), false)
  assert.deepEqual(redirects, ['/login?reason=expired'])
})

test('Blob 预览返回 ERP 401 时也能处理登录失效', async () => {
  const { session, redirects } = await setup()
  await session.handleUnauthorized(errorFor(new Blob([JSON.stringify({ code: 401, message: '未提供认证令牌' })])), true)
  assert.equal(redirects.length, 1)
})

test('素材服务认证错误不清除有效的 ERP 登录', async () => {
  const { session, values, redirects } = await setup()
  await session.handleUnauthorized(errorFor({ message: '请先登录素材管理' }), true)
  await session.handleUnauthorized(errorFor(new Blob(['invalid response'])), true)
  assert.equal(values.get('token'), 'old-token')
  assert.equal(redirects.length, 0)
})

test('登录接口密码错误、权限不足和服务器错误不跳转登录', async () => {
  const { session, values, redirects } = await setup()
  for (const url of ['/api/login', '/api/users/login', 'https://example.test/api/users/login?test=1']) {
    await session.handleUnauthorized(errorFor({}, { url }))
  }
  for (const status of [403, 500]) await session.handleUnauthorized(errorFor({}, { status }))
  assert.equal(values.get('token'), 'old-token')
  assert.equal(redirects.length, 0)
})

test('旧请求返回失效时保留新登录', async () => {
  const { session, values, redirects } = await setup('new-token')
  await session.handleUnauthorized(errorFor({ code: 401, message: '认证令牌无效或已过期' }), true)
  assert.equal(values.get('token'), 'new-token')
  assert.equal(redirects.length, 0)
})

test('已经在登录页时不会循环跳转', async () => {
  const { session, values, redirects } = await setup()
  window.location.pathname = '/login'
  await session.handleUnauthorized(errorFor({}))
  assert.equal(values.has('token'), false)
  assert.equal(redirects.length, 0)
})

test('素材客户端会传递 ERP 凭证并处理 401，上传失败不会自动重试', async () => {
  const { session, redirects } = await setup()
  const client = mediaClient(session)
  let attempts = 0
  client.defaults.adapter = async config => {
    attempts++
    assert.equal(config.headers.Authorization, 'Bearer old-token')
    throw new axios.AxiosError('expired', 'ERR_BAD_REQUEST', config, {}, {
      status: 401, data: { code: 401, message: '认证令牌无效或已过期' }, config
    })
  }
  await assert.rejects(client.post('/api/media-admin/assets', {}))
  assert.equal(attempts, 1)
  assert.deepEqual(redirects, ['/login?reason=expired'])
})

test('素材客户端的服务间 401 保留 ERP 登录，500 也不会重复上传', async () => {
  const { session, values, redirects } = await setup()
  const client = mediaClient(session)
  let attempts = 0
  for (const status of [401, 500]) {
    client.defaults.adapter = async config => {
      attempts++
      throw new axios.AxiosError('failed', 'ERR_BAD_RESPONSE', config, {}, {
        status, data: { message: '请先登录素材管理' }, config
      })
    }
    await assert.rejects(client.post('/api/media-admin/assets', {}))
  }
  assert.equal(attempts, 2)
  assert.equal(values.get('token'), 'old-token')
  assert.equal(redirects.length, 0)
})
