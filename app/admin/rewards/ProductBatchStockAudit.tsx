'use client';

import { useState } from 'react';
import { downloadCsv } from '../../../lib/download-csv';
import { getFulfillmentClient } from '../../../lib/reward-fulfillment-api';

type StockAudit = {
  received: number;
  available: number;
  allocations: {
    reservation_id: string;
    order_id: string | null;
    created_at: string;
    quantity: number;
    released: number;
    returned: number;
    restocked: number;
  }[];
};

function reconcileStock(audit: StockAudit) {
  const totals = audit.allocations.reduce((sum, row) => ({
    allocated: sum.allocated + row.quantity,
    released: sum.released + row.released,
    restocked: sum.restocked + row.restocked,
  }), {allocated: 0, released: 0, restocked: 0});
  const expected = audit.received - totals.allocated + totals.released + totals.restocked;
  return {...totals, expected, difference: audit.available - expected};
}

const localTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
});

export default function ProductBatchStockAudit({receiptId, onOrder}: {
  receiptId: string;
  onOrder: (orderId: string) => void;
}) {
  const [audit, setAudit] = useState<StockAudit | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');

  async function load() {
    setLoading(true);
    setNotice('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_product_batch_stock_audit_v2', {p_receipt: receiptId});
      if (error) throw error;
      setAudit(data as StockAudit | null);
      if (!data) setNotice('找不到此批次的庫存資料。');
    } catch {
      setNotice('暫時無法讀取庫存異動，請重試。');
    } finally {
      setLoading(false);
    }
  }

  const reconciliation = audit ? reconcileStock(audit) : null;
  const difference = reconciliation?.difference ?? 0;

  return <details>
    <summary>查看批次庫存異動</summary>
    <button type="button" disabled={loading} onClick={() => void load()}>讀取庫存異動</button>
    {notice && <p role="status">{notice}</p>}
    {audit && reconciliation && <>
      <p>原入庫 {audit.received} 件 · 目前未分配 {audit.available} 件</p>
      <section aria-label="批次庫存對帳">
        <p>累計分配 {reconciliation.allocated} 件 · 取消釋回 {reconciliation.released} 件 · 合格回補 {reconciliation.restocked} 件</p>
        <p>依異動紀錄推算未分配 {reconciliation.expected} 件</p>
        <p role="status">{difference === 0 ? '推算與目前未分配件數一致。'
          : `目前未分配比推算${difference > 0 ? '多' : '少'} ${Math.abs(difference)} 件，請核對異動紀錄。`}</p>
        <button type="button" disabled={loading} onClick={() => downloadCsv([
          ['驗收批次編號','原入庫件數','累計分配件數','取消釋回件數','合格回補件數',
            '推算未分配件數','目前未分配件數','差異方向','差異件數'],
          [receiptId,audit.received,reconciliation.allocated,reconciliation.released,reconciliation.restocked,
            reconciliation.expected,audit.available,difference === 0 ? '一致' : difference > 0 ? '目前較多' : '目前較少',
            Math.abs(difference)],
        ], `product-stock-reconciliation-${receiptId}.csv`)}>下載批次對帳 CSV</button>
      </section>
      {audit.allocations.length === 0 ? <p>此批次尚無分配紀錄。</p> : <>
        <button type="button" disabled={loading} onClick={() => downloadCsv([
          ['驗收批次編號','分配編號','訂單編號','分配時間（台北時間）','原分配','取消釋回','退回','合格回補'],
          ...audit.allocations.map(row => [
            receiptId,row.reservation_id,row.order_id ?? '',localTime.format(new Date(row.created_at)),
            row.quantity,row.released,row.returned,row.restocked,
          ]),
        ], `product-stock-audit-${receiptId}.csv`)}>下載庫存異動 CSV</button>
        <ul aria-label="批次庫存異動">
          {audit.allocations.map(row => <li key={row.reservation_id}>
            <div>{row.order_id ? '訂單' : '分配'} <code>{row.order_id ?? row.reservation_id}</code></div>
            {row.order_id && <button type="button" onClick={() => { if (row.order_id) onOrder(row.order_id); }}>
              查閱兌換訂單
            </button>}
            <time dateTime={row.created_at}>{localTime.format(new Date(row.created_at))}</time>
            {' · '}原分配 {row.quantity} 件 · 取消釋回 {row.released} 件 · 退回 {row.returned} 件 · 合格回補 {row.restocked} 件
          </li>)}
        </ul>
      </>}
    </>}
  </details>;
}
