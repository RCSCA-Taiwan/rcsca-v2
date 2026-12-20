'use client';

import {useState} from 'react';
import {downloadCsv} from '../../../lib/download-csv';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Batch = {
  reservation_id: string;
  batch_source: string;
  batch_id: string;
  title: string;
  batch: string | null;
  expires_on: string | null;
  quantity: number;
  returned: number;
  restocked: number;
  released: number;
};

const sourceLabel = (source: string) => source === 'enterprise' ? '企業共享品' : '會員共享品';

function allocationBreakdown(row: Pick<Batch, 'quantity' | 'returned' | 'restocked' | 'released'>) {
  return {
    notReturnedOrReleased: row.quantity - row.returned - row.released,
    returnedWithoutRestock: row.returned - row.restocked,
  };
}

export default function ProductOrderSourceBatches({orderId, onReceipt}: {
  orderId: string;
  onReceipt: (receiptId: string, orderId: string) => void;
}) {
  const [rows, setRows] = useState<Batch[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  async function load() {
    setLoading(true);
    setFailed(false);
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_product_order_source_batches_v3', {p_order: orderId});
      if (error) throw error;
      setRows(data ?? []);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  const totals = rows?.reduce((total, row) => ({
    quantity: total.quantity + row.quantity,
    returned: total.returned + row.returned,
    restocked: total.restocked + row.restocked,
    released: total.released + row.released,
  }), {quantity: 0, returned: 0, restocked: 0, released: 0});

  const breakdown = totals && allocationBreakdown(totals);

  function exportSourceBatches() {
    if (!rows?.length) return;
    downloadCsv([
      ['訂單編號','分配編號','來源類型','來源批次編號','商品名稱','批次標記','批次效期','原分配件數','退回件數','合格回補件數','取消釋回件數','未退回或釋回件數','退回未回補件數'],
      ...rows.map(row => {
        const {notReturnedOrReleased, returnedWithoutRestock} = allocationBreakdown(row);
        return [
          orderId,row.reservation_id,sourceLabel(row.batch_source),row.batch_id,row.title,
          row.batch ?? '',row.expires_on ?? '',row.quantity,row.returned,row.restocked,row.released,
          notReturnedOrReleased,returnedWithoutRestock,
        ];
      }),
    ], `product-order-source-batches-${orderId}.csv`);
  }

  return <details>
    <summary>查看訂單來源批次</summary>
    <button type="button" disabled={loading} onClick={() => void load()}>讀取訂單來源批次</button>
    {failed && <p role="status">暫時無法讀取訂單來源批次，請重試。</p>}
    {rows?.length === 0 && <p>此訂單沒有來源批次紀錄。</p>}
    {!!rows?.length && totals && breakdown && <>
      <p aria-live="polite">原分配共 {totals.quantity} 件 · 退回共 {totals.returned} 件 · 合格回補共 {totals.restocked} 件 · 取消釋回共 {totals.released} 件</p>
      <p>未退回或釋回共 {breakdown.notReturnedOrReleased} 件 · 退回未回補共 {breakdown.returnedWithoutRestock} 件</p>
      <button type="button" disabled={loading || failed} onClick={exportSourceBatches}>下載訂單來源批次 CSV</button>
      <ul aria-label="訂單來源批次">
        {rows.map(row => {
          const {notReturnedOrReleased, returnedWithoutRestock} = allocationBreakdown(row);
          return <li key={`${row.reservation_id}-${row.batch_source}-${row.batch_id}`}>
            <strong>{row.title}</strong>
            <p>{sourceLabel(row.batch_source)} · 批次 {row.batch ?? '未標示'}</p>
            <p>原分配 {row.quantity} 件 · 退回 {row.returned} 件 · 合格回補 {row.restocked} 件 · 取消釋回 {row.released} 件</p>
            <p>未退回或釋回 {notReturnedOrReleased} 件 · 退回未回補 {returnedWithoutRestock} 件</p>
            {row.expires_on && <p>批次效期 <time dateTime={row.expires_on}>{row.expires_on}</time></p>}
            {row.batch_source === 'enterprise' && <button type="button" onClick={() => onReceipt(row.batch_id, orderId)}>查閱來源驗收批次</button>}
          </li>;
        })}
      </ul>
    </>}
  </details>;
}
