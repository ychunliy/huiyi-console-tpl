import datetime as dt
import json
import sys
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from decimal import Decimal

import openpyxl

start, end = '2026-09-25', '2026-12-23'
targets = {'18861567', '18765822'}
source = sys.argv[1]
workbook = openpyxl.load_workbook(source, read_only=True, data_only=True)
sheet = workbook.active
rows = sheet.values
header = next(rows)
wanted = ('店铺编号', '下单时间', '内部订单号', '状态', '已付金额', '应付金额', '线上订单号', '订单退款金额', '退款状态')
indices = [header.index(name) for name in wanted]
shops = Counter()
scope = defaultdict(Counter)
dates = defaultdict(list)
orders = defaultdict(lambda: defaultdict(set))
for row in rows:
    shop, time, order, status, paid, total, online, refund, refund_status = (
        row[i] if i < len(row) else None for i in indices
    )
    shop = str(shop)
    shops[shop] += 1
    if shop not in targets:
        continue
    if isinstance(time, dt.datetime):
        time = time.isoformat(sep=' ', timespec='seconds')
    try:
        time = dt.datetime.fromisoformat(str(time)).isoformat(sep=' ', timespec='seconds')
    except ValueError:
        scope[shop]['badDate'] += 1
        continue
    dates[shop].append(time[:10])
    if not start <= time[:10] <= end:
        continue
    scope[shop]['itemRows'] += 1
    if not str(order).strip().isdigit():
        scope[shop]['badId'] += 1
        continue
    def amount(v):
        if v is None or not str(v).strip():
            return None
        n = Decimal(str(v).replace(',', ''))
        return str(n.quantize(Decimal('0.01')))
    orders[shop][str(order).strip()].add((time, str(status or '').strip(), amount(paid), amount(total),
                                        str(online or '').strip(), amount(refund), str(refund_status or '').strip()))
workbook.close()
print(json.dumps({
    'shops': dict(shops), 'title': sheet.title, 'scope': dict(scope),
    'dateExtents': {shop: [min(ds), max(ds)] for shop, ds in dates.items()},
    'orders': {shop: {oid: sorted(entries, key=str) for oid, entries in b.items()} for shop, b in orders.items()}
}, ensure_ascii=False))
