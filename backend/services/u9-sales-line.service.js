const { decimalSum } = require('./b2b-excel.service');

// The customer display segments contain labels, while the individual fields
// contain internal codes. Reject layout changes instead of shifting columns.
function customerLabels(customer) {
  const segments = customer?.DescFlexField?.CombineName?.split('#@#');
  if (segments?.length !== 80) throw new Error('U9客户扩展字段格式异常');
  const label = index => segments[index].split('€').at(-1);
  return { department: label(59), country: label(71), province: label(72), city: label(73) };
}

function difference(total, deduction) {
  if ([total, deduction].some(value => value == null || value === '')) return undefined;
  return decimalSum([total, -Number(deduction)]);
}

// A missing property is a query error. Only explicit empty strings in these
// four numeric segments were exported as zero by the sales report.
function numericSegment(value) {
  return value === '' ? 0 : value;
}

function mapSalesLine(order, line) {
  const customer = order.OrderBy?.Customer;
  const header = order.DescFlexField;
  const detail = line.DescFlexField;
  const first = String(line.DocLineNo) === '10';
  const sums = line.SOLineSumInfo;
  const refunds = [sums?.SumRFMoneyAC, sums?.SumRDMoneyAC];
  const tradePath = order.TradePath?.Code;
  const supplier = typeof tradePath === 'string' ? (tradePath ? '本厂' : '外厂') : undefined;
  return {
    ...customerLabels(customer),
    doc_type: order.DocumentType?.Name,
    supplier: first ? supplier : '',
    status: order.Status?.Name,
    sales_person: detail?.PubDescSeg3,
    clerk: customer?.DescFlexField?.PrivateDescSeg11,
    document_no: first ? order.DocNo : '',
    order_no: order.DocNo,
    purchase_order_no: first ? header?.PrivateDescSeg11 : '',
    biz_date: order.BusinessDate,
    line_no: line.DocLineNo,
    customer_type: header?.PrivateDescSeg19,
    created_time: customer?.CreatedOn,
    customer: order.OrderBy?.Name,
    material_no: line.ItemInfo?.ItemCode,
    material_name: line.ItemInfo?.ItemName,
    spec: line.ItemInfo?.ItemID?.SPECS,
    unit_price: line.FinallyPriceTC,
    quantity: line.OrderByQtyTU,
    pre_amount: first ? order.PreRecMoneyAC : 0,
    local_amount: line.TotalMoneyFC,
    untaxed_total: difference(order.TotalMoneyTC, order.TotalTaxTC),
    untaxed_line_amount: difference(line.TotalMoneyTC, line.TaxMoneyTC),
    sales_fx_amount: first ? order.TotalMoneyTC : 0,
    sales_local_amount: first ? order.TotalMoneyFC : 0,
    tax_amount: line.TotalMoneyAC,
    delivery_method: header?.PrivateDescSeg10,
    remark: order.reportRemark,
    address: header?.PubDescSeg4,
    customer_source: customer?.DescFlexField?.PrivateDescSeg19,
    ship_status: header?.PrivateDescSeg2,
    customer_email: customer?.DescFlexField?.PrivateDescSeg9,
    purchase_price: numericSegment(detail?.PrivateDescSeg1),
    purchase_total: numericSegment(detail?.PrivateDescSeg3),
    purchase_order_total: first ? header?.PrivateDescSeg13 : 0,
    return_amount: refunds.every(value => value != null && value !== '') ? decimalSum(refunds) : undefined,
    gross_profit: numericSegment(detail?.PrivateDescSeg11),
    gross_profit_rate: numericSegment(detail?.PrivateDescSeg12),
    order_profit: first ? difference(order.TotalMoneyFC, header?.PrivateDescSeg13) : 0,
  };
}

module.exports = { mapSalesLine };
