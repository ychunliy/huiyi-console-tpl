// Only these upstream states qualify for the additional C-end filter.
const SHIPPED_SQL = "status_code = 'shipped'";
const json = path => `JSON_UNQUOTE(JSON_EXTRACT(raw_data, '$.${path}'))`;
const PAID_SQL = `(status_code = 'paid' AND (
  (platform = 'amazon' AND ${json('source')} = 'lingxing-api' AND order_status = 'Unshipped')
  OR (platform = 'shopify' AND ${json('source')} = 'lingxing-api'
    AND LOWER(TRIM(${json('order.paymentStatusName')})) = 'paid'
    AND LOWER(TRIM(${json('order.deliveryStatusName')})) = 'unfulfilled')
  OR (platform = 'tmall' AND ${json('source')} IN ('tmall', 'tmall-api')
    AND TRIM(order_status) IN ('买家已付款', '买家已付款，等待卖家发货', '等待卖家发货', '待发货', '等待发货'))
  OR (${json('source')} = 'jushuitan-api' AND order_status = 'WaitConfirm' AND (
    (platform = 'jd' AND ${json('shopId')} = '18861567')
    OR (platform = 'douyin' AND ${json('shopId')} = '18765822')
  ))
))`;

module.exports = { SHIPPED_SQL, PAID_SQL };
