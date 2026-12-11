import {csvCell} from './spreadsheet-csv.mjs';

const headers = ['驗收訂單編號', '商品', '份數', '配送方式', '收件人', '電話', '地址', '超商品牌', '門市代碼', '門市名稱'];

export function groupBuyShippingCSV(rows) {
  const lines = [headers.map(value => csvCell(value)).join(',')];
  for (const row of rows) {
    const delivery = row.method === 'home' ? '宅配' : '超商取貨';
    const fields = [row.order_id, row.title, row.quantity, delivery, row.recipient_name,
      row.recipient_phone, row.address, row.store_chain, row.store_code, row.store_name];
    lines.push(fields.map((value, index) => csvCell(value, {preserveText: index === 5 || index === 8})).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
