import { test } from 'node:test'
import assert from 'node:assert/strict'
import { imageSources, parseImageField } from '../src/views/ProductList/images.ts'

const path = '/uploads/products/gr-0eb9745b7ce1bc33.jpeg'

test('SKU 图片字段支持 JSON 数组、路径和旧格式，根路径不会拼成 //uploads', () => {
  for (const value of [JSON.stringify([path]), [path], path, path.slice(1), JSON.stringify(path)]) {
    assert.deepEqual(imageSources(value, '/'), [{ index: 0, src: path }])
  }
  assert.deepEqual(imageSources(null, '/'), [])
  assert.deepEqual(imageSources('[]', '/'), [])
  assert.deepEqual(parseImageField(`${path}, /uploads/b.png`), [path, '/uploads/b.png'])
})

test('预览地址按环境解析，保留原有链接和编辑删除使用的下标', () => {
  const external = 'https://example.com/p.jpg?size=120,120'
  const images = ['FeishuFileToken', path, external]
  for (const base of ['https://erp.example.com', 'https://erp.example.com/']) {
    assert.deepEqual(imageSources(images, base), [
      { index: 1, src: `https://erp.example.com${path}` }, { index: 2, src: external }
    ])
  }
  assert.deepEqual(parseImageField(JSON.stringify(images)), images)
  assert.deepEqual(imageSources(external, '/'), [{ index: 0, src: external }])
})
