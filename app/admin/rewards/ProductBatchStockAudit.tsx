'use client';

import { useEffect, useState } from 'react';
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

const localDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});

export default function ProductBatchStockAudit({receiptId, initialOrderId, onOrder}: {
  receiptId: string;
  initialOrderId: string;
  onOrder: (orderId: string) => void;
}) {
  const [audit, setAudit] = useState<StockAudit | null>(null);
  const [loading, setLoading] = useState(!!initialOrderId);
  const [attempt, setAttempt] = useState(initialOrderId ? 1 : 0);
  const [notice, setNotice] = useState('');
  const [orderSearch, setOrderSearch] = useState(initialOrderId);
  const [movement, setMovement] = useState('all');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');

  useEffect(() => {
    if (!attempt) return;
    let active = true;

    async function load() {
      try {
        const {data, error} = await getFulfillmentClient().rpc('admin_product_batch_stock_audit_v2', {p_receipt: receiptId});
        if (error) throw error;
        if (!active) return;
        setAudit(data as StockAudit | null);
        if (!data) setNotice('找不到此批次的庫存資料。');
      } catch {
        if (active) setNotice('暫時無法讀取庫存異動，請重試。');
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => { active = false; };
  }, [attempt, receiptId]);

  function reload() {
    setLoading(true);
    setNotice('');
    setAttempt(value => value + 1);
  }

  const reconciliation = audit ? reconcileStock(audit) : null;
  const difference = reconciliation?.difference ?? 0;

  const orderId = orderSearch.trim().toLowerCase();
  const invalidDates = !!from && !!through && from > through;
  const filtered = !!(orderId || from || through) || movement !== 'all';
  const allocations = audit?.allocations.filter(row => {
    if (invalidDates || (orderId && row.order_id !== orderId)) return false;
    if (from || through) {
      const day = localDate.format(new Date(row.created_at));
      if ((from && day < from) || (through && day > through)) return false;
    }
    if (movement === 'released') return row.released > 0;
    if (movement === 'returned-without-restock') return row.returned > row.restocked;
    return true;
  }) ?? [];

  const filteredTotals = filtered ? allocations.reduce((totals, row) => ({
    quantity: totals.quantity + row.quantity,
    released: totals.released + row.released,
    returned: totals.returned + row.returned,
    restocked: totals.restocked + row.restocked,
  }), {quantity: 0, released: 0, returned: 0, restocked: 0}) : null;

  return <details open={initialOrderId ? true : undefined}>
    <summary>查看批次庫存異動</summary>
    <button type="button" disabled={loading} onClick={reload}>讀取庫存異動</button>
    {loading && <p role="status">正在讀取庫存異動。</p>}
    {notice && <p role="status">{notice}</p>}
    {audit && reconciliation && <>
      <p>原入庫 {audit.received} 件 · 目前未分配 {audit.available} 件</p>
      <section aria-label="批次庫存對帳">
        <p>累計分配 {reconciliation.allocated} 件 · 取消釋回 {reconciliation.released} 件 · 合格回補 {reconciliation.restocked} 件</p>
        <p>依異動紀錄推算未分配 {reconciliation.expected} 件</p>
        <p role="status">{difference === 0 ? '推算與目前未分配件數一致。'
          : `目前未分配比推算${difference > 0 ? '多' : '少'} ${Math.abs(difference)} 件，請核對異動紀錄。`}</p>
        <button type="button" disabled={loading || !!notice} onClick={() => downloadCsv([
          ['驗收批次編號','原入庫件數','累計分配件數','取消釋回件數','合格回補件數',
            '推算未分配件數','目前未分配件數','差異方向','差異件數'],
          [receiptId,audit.received,reconciliation.allocated,reconciliation.released,reconciliation.restocked,
            reconciliation.expected,audit.available,difference === 0 ? '一致' : difference > 0 ? '目前較多' : '目前較少',
            Math.abs(difference)],
        ], `product-stock-reconciliation-${receiptId}.csv`)}>下載批次對帳 CSV</button>
      </section>
      {audit.allocations.length === 0 ? <p>此批次尚無分配紀錄。</p> : <>
        <label>篩選異動的完整訂單編號 <input type="search" value={orderSearch}
          onChange={event => setOrderSearch(event.target.value)} /></label>
        <label>異動類型 <select value={movement} onChange={event => setMovement(event.target.value)}>
          <option value="all">全部</option>
          <option value="released">取消釋回</option>
          <option value="returned-without-restock">退回未回補</option>
        </select></label>
        <label>分配起日（台北時間） <input type="date" value={from}
          onChange={event => setFrom(event.target.value)} /></label>
        <label>分配迄日（台北時間） <input type="date" value={through}
          onChange={event => setThrough(event.target.value)} /></label>
        {invalidDates && <p role="status">分配迄日須等於或晚於起日。</p>}
        {filteredTotals && <>
          <button type="button" onClick={() => { setOrderSearch(''); setMovement('all'); setFrom(''); setThrough(''); }}>重設異動篩選</button>
          <div role="status">
            <p>符合篩選 {allocations.length} 筆，共 {audit.allocations.length} 筆異動。</p>
            {allocations.length > 0 && <p>
              篩選小計 · 原分配 {filteredTotals.quantity} 件 · 取消釋回 {filteredTotals.released} 件 · 退回 {filteredTotals.returned} 件 · 合格回補 {filteredTotals.restocked} 件 · 退回未回補 {filteredTotals.returned - filteredTotals.restocked} 件
            </p>}
          </div>
        </>}
        <button type="button" disabled={loading || !!notice || allocations.length === 0} onClick={() => downloadCsv([
          ['驗收批次編號','分配編號','訂單編號','分配時間（台北時間）','原分配','取消釋回','退回','合格回補'],
          ...allocations.map(row => [
            receiptId,row.reservation_id,row.order_id ?? '',localTime.format(new Date(row.created_at)),
            row.quantity,row.released,row.returned,row.restocked,
          ]),
        ], `product-stock-audit-${receiptId}${filtered ? '-filtered' : ''}.csv`)}>
          {filtered ? '下載篩選後庫存異動 CSV' : '下載庫存異動 CSV'}
        </button>
        {allocations.length === 0 ? (!invalidDates && <p>沒有符合篩選的異動。</p>) : <ul aria-label="批次庫存異動">
          {allocations.map(row => <li key={row.reservation_id}>
            <div>{row.order_id ? '訂單' : '分配'} <code>{row.order_id ?? row.reservation_id}</code></div>
            {row.order_id && <button type="button" onClick={() => { if (row.order_id) onOrder(row.order_id); }}>
              查閱兌換訂單
            </button>}
            <time dateTime={row.created_at}>{localTime.format(new Date(row.created_at))}</time>
            {' · '}原分配 {row.quantity} 件 · 取消釋回 {row.released} 件 · 退回 {row.returned} 件 · 合格回補 {row.restocked} 件
          </li>)}
        </ul>}
      </>}
    </>}
  </details>;
}
