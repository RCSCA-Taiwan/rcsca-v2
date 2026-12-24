'use client';

import {useEffect, useImperativeHandle, useRef, useState, type Ref} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

import ProductOrderSourceBatches from './ProductOrderSourceBatches';
import ProductDeliveryEvents from './ProductDeliveryEvents';
import ProductDeliveryDetails from './ProductDeliveryDetails';
import ProductTrackingCorrection from './ProductTrackingCorrection';

const pageSize = 25;

type Redemption = {
  reservation_id: string;
  grouped?: boolean;
  title: string;
  quantity: number;
  points: number;
  status: string;
  tracking_reference: string | null;
};

const statusLabels: Record<string, string> = {reserved: '待出貨', dispatched: '已出貨', delivered: '已確認送達', cancelled: '已取消', delivery_exception: '配送異常', return_received: '已收回退件，待驗收', return_restocked: '退件結案，已回補庫存及共享點', return_refunded: '退件結案，已退回共享點，未回補庫存', return_inspected: '退件結案，已按驗收結果回補', return_partial: '部分退件已結案', return_installment: '分次退件處理中', return_complete: '退件全部結案'};

export type ProductRedemptionsHandle = {showOrder: (orderId: string) => void};

export default function ProductRedemptions({ref, onReceipt}: {
  ref?: Ref<ProductRedemptionsHandle>;
  onReceipt: (receiptId: string, orderId: string) => void;
}) {
  const [rows, setRows] = useState<Redemption[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [loaded, setLoaded] = useState(false);

  const [filter, setFilter] = useState('all');
  const [lookup, setLookup] = useState('');
  const query = useRef<{filter: string; lookup: string; page: number; exactOrder?: boolean}>({filter: 'all', lookup: '', page: 0});
  const [page, setPage] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [workload, setWorkload] = useState<{
    pending_dispatch: number; delivery_exceptions: number; unacknowledged: number; pending_returns: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  async function refresh(next = query.current) {
    const version = ++request.current;
    setLoading(true);
    try {
      const client = getFulfillmentClient();
      const [individual, grouped, counts] = await Promise.all([
        next.page === 0 && next.filter === 'all' && !next.lookup ? client.rpc('admin_product_redemptions_v2') : null,
        client.rpc('admin_enterprise_product_delivery_page_v2', {
          p_filter: next.filter, p_lookup: next.lookup || null,
          p_offset: next.page * pageSize, p_limit: pageSize + 1,
        }),
        client.rpc('admin_enterprise_product_delivery_workload_v2').maybeSingle(),
      ]);
      if (version !== request.current) return;
      if (individual?.error || grouped.error) throw individual?.error ?? grouped.error;
      const orders = (grouped.data ?? []).filter(row => !next.exactOrder || row.reservation_id === next.lookup);
      if (!orders.length && next.page > 0) {
        await refresh({...next, page: next.page - 1});
        return;
      }
      query.current = next;
      setRows([...orders.slice(0, pageSize).map(row => ({...row, grouped: true})), ...(individual?.data ?? [])]);
      setPage(next.page);
      setHasNext(orders.length > pageSize);
      setWorkload(counts.error ? null : counts.data);
      setLoaded(true);
    } catch {
      if (version === request.current) setMessage('無法讀取商品兌換紀錄，請稍後重試。');
    } finally {
      if (version === request.current) setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  function openWorkload(nextFilter: string) {
    setFilter(nextFilter);
    setLookup('');
    setMessage('');
    void refresh({filter: nextFilter, lookup: '', page: 0});
  }

  useImperativeHandle(ref, () => ({
    showOrder(orderId) {
      heading.current?.focus();
      if (busy) {
        setMessage('兌換資料正在更新，請稍後再查詢訂單。');
        return;
      }
      setFilter('all');
      setLookup(orderId);
      setMessage('');
      setRows([]);
      setLoaded(false);
      setPage(0);
      setHasNext(false);
      void refresh({filter: 'all', lookup: orderId, page: 0, exactOrder: true});
    },
  }));

  async function update(row: Redemption, action: 'dispatch' | 'cancel', tracking: string | null) {
    if (busy) return;
    if (action === 'cancel' && !window.confirm('確定取消這筆兌換並退回共享點？')) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const args = {p_action: action, p_tracking: tracking};
      const {error} = row.grouped
        ? await client.rpc('admin_update_enterprise_product_order_v2', {...args, p_order: row.reservation_id})
        : await client.rpc('admin_update_product_redemption_v2', {...args, p_reservation: row.reservation_id});
      if (error) {
        setMessage(error.message === 'product_batch_expired'
          ? '配貨批次已過效期，請核對庫存。'
          : '操作未完成，請核對最新狀態後再試。');
      } else {
        setMessage(action === 'dispatch' ? '出貨已登錄。' : '兌換已取消，共享點已退回。');
      }
      await refresh();
    } catch {
      setMessage('連線中斷，請重新整理並核對兌換狀態。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portalCard" aria-labelledby="enterprise-product-redemptions" style={{overflowWrap: 'anywhere'}}>
      <h2 id="enterprise-product-redemptions" ref={heading} tabIndex={-1}>企業商品兌換</h2>
      {workload && (
        <dl aria-label="合併兌換待辦總數">
          {([
            ['待出貨', 'pending_dispatch', workload.pending_dispatch],
            ['配送異常', 'exceptions', workload.delivery_exceptions],
            ['尚未受理', 'unacknowledged', workload.unacknowledged],
            ['待驗收退件', 'returns', workload.pending_returns],
          ] as const).map(([label, value, count]) => (
            <div key={value}>
              <dt>{label}</dt>
              <dd><button type="button" aria-label={`查看${label}，${count} 筆`} disabled={loading || busy}
                onClick={() => openWorkload(value)}>{count} 筆</button></dd>
            </div>
          ))}
        </dl>
      )}
      <form onSubmit={event => {
        event.preventDefault();
        const next = {filter, lookup: lookup.trim(), page: 0};
        setMessage('');
        void refresh(next);
      }}>
        <label>處理狀態
          <select name="filter" aria-label="處理狀態" value={filter} onChange={event => setFilter(event.currentTarget.value)}>
            <option value="all">全部</option>
            <option value="pending_dispatch">待出貨</option>
            <option value="exceptions">配送異常</option>
            <option value="unacknowledged">尚未受理的配送異常</option>
            <option value="returns">待驗收退件</option>
          </select>
        </label>
        <label>合併兌換編號或物流單號 <input name="lookup" maxLength={180} value={lookup} onChange={event => setLookup(event.currentTarget.value)} /></label>
        <button type="submit" disabled={loading || busy}>查詢商品兌換</button>
        <p>可用目前或曾用的完整物流單號查詢。</p>
      </form>
      <p role="status">{message}</p>
      {loaded && rows.length === 0 && <p>目前沒有商品兌換紀錄。</p>}
      {(page > 0 || hasNext) && (
        <nav aria-label="合併兌換清單分頁">
          <button type="button" disabled={loading || busy || page === 0}
            onClick={() => void refresh({...query.current, page: page - 1})}>上一頁</button>
          <span>第 {page + 1} 頁</span>
          <button type="button" disabled={loading || busy || !hasNext}
            onClick={() => void refresh({...query.current, page: page + 1})}>下一頁</button>
        </nav>
      )}
      {rows.map(row => {
        const appliedLookup = query.current.lookup;
        const previousTracking = row.grouped && row.tracking_reference && appliedLookup
          && appliedLookup.toLowerCase() !== row.reservation_id && appliedLookup !== row.tracking_reference
          ? appliedLookup : '';
        return (
          <article key={`${row.grouped ? 'order' : 'line'}-${row.reservation_id}`}>
            <h3>{row.grouped ? '合併兌換 · ' : ''}{row.title}</h3>
            <p>{row.quantity} 件 · {row.points} 點 · {statusLabels[row.status] ?? row.status}</p>
            <p>兌換編號 {row.reservation_id}</p>
            {row.tracking_reference && <p>物流單號 {row.tracking_reference}</p>}
            {row.grouped && row.tracking_reference && (
              <ProductTrackingCorrection key={JSON.stringify([row.tracking_reference, previousTracking])} orderId={row.reservation_id}
                initialTrackingSearch={previousTracking}
                tracking={row.tracking_reference} editable={['dispatched', 'delivery_exception'].includes(row.status)}
                refresh={() => refresh()} />
            )}
            {row.grouped && <ProductOrderSourceBatches key={`sources-${row.status}`} orderId={row.reservation_id} onReceipt={onReceipt} />}
            {row.grouped && row.status !== 'cancelled' && <ProductDeliveryDetails key={row.status} orderId={row.reservation_id} pending={row.status === 'reserved'} />}
            {row.grouped && ['dispatched', 'delivered', 'delivery_exception', 'return_received', 'return_restocked', 'return_refunded', 'return_inspected', 'return_partial', 'return_installment', 'return_complete'].includes(row.status) && (
              <ProductDeliveryEvents key={row.status} orderId={row.reservation_id} status={row.status} refresh={() => refresh()} />
            )}
            {row.status === 'reserved' && (
              <form onSubmit={event => {
                event.preventDefault();
                const tracking = String(new FormData(event.currentTarget).get('tracking') ?? '').trim();
                if (tracking) void update(row, 'dispatch', tracking);
              }}>
                <label>物流單號 <input name="tracking" required maxLength={180} /></label>
                <button type="submit" disabled={busy}>登錄出貨</button>
                <button type="button" disabled={busy} onClick={() => void update(row, 'cancel', null)}>取消兌換</button>
              </form>
            )}
          </article>
        );
      })}
    </section>
  );
}
