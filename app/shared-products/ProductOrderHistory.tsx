'use client';

import {Fragment, useCallback, useEffect, useRef, useState} from 'react';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Cursor = {createdAt: string; orderId: string};
const pageSize = 50;

type Order = {
  order_id: string;
  title: string;
  quantity: number;
  points: number;
  fee_ntd: number;
  status: string;
  tracking_reference: string | null;
  created_at: string;
  point_refunds: {points: number; expires_at: string | null; items?: {title: string; quantity: number; points: number}[]}[];
};

const statusLabels: Record<string, string> = {
  reserved: '待出貨',
  dispatched: '已出貨',
  delivered: '已確認送達',
  cancelled: '已取消',
  delivery_exception: '配送異常，協會處理中',
  return_received: '協會已收回退件，待驗收',
  return_restocked: '退件已結案，共享點已按原效期退回',
  return_partial: '部分退件已結案',
  return_installment: '分次退件處理中',
  return_complete: '退件已結案，共享點已按原效期退回',
  return_inspected: '退件已結案，共享點已按原效期退回',
  return_refunded: '退件已結案，共享點已按原效期退回',
};
const date = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeZone: 'Asia/Taipei'});
const expiry = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei',
});

const deliveryEventLabels: Record<string, string> = {
  dispatched: '已出貨',
  tracking_corrected: '物流單號已更新',
  issue_acknowledged: '協會已受理配送異常',
  member_issue_reported: '已收到你的配送問題回報',
  delivery_exception: '協會登錄配送異常',
  delivery_resumed: '已恢復配送',
  delivered: '已確認送達',
  return_received: '已收回退件，待驗收',
  return_partial: '部分退件已結案',
  return_installment: '協會已驗收本次退件',
  return_completed: '退件已結案',
};

function OrderReferences({orderId, tracking}: {orderId: string; tracking: string | null}) {
  const [notice, setNotice] = useState('');
  const [copying, setCopying] = useState(false);

  async function copy(label: string, value: string) {
    setCopying(true);
    setNotice('');
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`已複製${label}。`);
    } catch {
      setNotice(`無法複製${label}，可選取畫面上的編號手動複製。`);
    } finally {
      setCopying(false);
    }
  }

  return (
    <>
      <p>訂單編號 {orderId}</p>
      <button type="button" disabled={copying} onClick={() => void copy('訂單編號', orderId)}>複製訂單編號</button>
      {tracking && (
        <>
          <p>物流單號 {tracking}</p>
          <button type="button" disabled={copying} onClick={() => void copy('物流單號', tracking)}>複製物流單號</button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}

function orderReadDenied(status: number, error: {code?: string; message: string}) {
  return status === 401 || status === 403 || error.code === '42501' || error.message === 'login_required';
}

function DeliveryTimeline({orderId, revision}: {orderId: string; revision: string}) {
  const [events, setEvents] = useState<{event_type: string; occurred_at: string}[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const requestedRevision = useRef<string | undefined>(undefined);
  const request = useRef(0);

  const load = useCallback(async () => {
    const version = ++request.current;
    requestedRevision.current = revision;
    setBusy(true);
    setFailed(false);
    try {
      const {data, error, status} = await getFulfillmentClient().rpc('member_product_delivery_timeline_v2', {p_order: orderId});
      if (version !== request.current) return;
      if (error) {
        if (orderReadDenied(status, error)) setEvents(null);
        throw error;
      }
      setEvents(data ?? []);
    } catch {
      if (version === request.current) setFailed(true);
    } finally {
      if (version === request.current) setBusy(false);
    }
  }, [orderId, revision]);

  useEffect(() => {
    if (details.current?.open && requestedRevision.current !== revision) void load();
  }, [load, revision]);

  return (
    <details ref={details} onToggle={event => {
      if (event.currentTarget.open && requestedRevision.current !== revision) void load();
    }}>
      <summary>配送與退件紀錄</summary>
      {busy && <p role="status">讀取紀錄中</p>}
      {failed && <p role="status">目前無法更新配送紀錄，請再試一次。</p>}
      {(events !== null || failed) && (
        <button type="button" disabled={busy} onClick={() => void load()}>重新讀取配送紀錄</button>
      )}
      {events?.length === 0 && <p>目前沒有配送紀錄。</p>}
      {!!events?.length && (
        <ol aria-label="配送與退件時間軸">
          {events.map((event, index) => (
            <li key={index}>
              {deliveryEventLabels[event.event_type] ?? '配送紀錄'} · <time dateTime={event.occurred_at}>
                {expiry.format(new Date(event.occurred_at))}
              </time>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

function OrderItems({orderId, initiallyOpen, revision}: {orderId: string; initiallyOpen: boolean; revision: string}) {
  const [items, setItems] = useState<{title: string; quantity: number; points: number; returned: number | null; remaining: number | null}[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const requestedRevision = useRef<string | undefined>(undefined);
  const request = useRef(0);

  const load = useCallback(async () => {
    const version = ++request.current;
    requestedRevision.current = revision;
    setBusy(true);
    setFailed(false);
    try {
      const {data, error, status} = await getFulfillmentClient().rpc('member_product_order_items_v2', {p_order: orderId});
      if (version !== request.current) return;
      if (error) {
        if (orderReadDenied(status, error)) setItems(undefined);
        throw error;
      }
      setItems(data ?? []);
    } catch {
      if (version === request.current) setFailed(true);
    } finally {
      if (version === request.current) setBusy(false);
    }
  }, [orderId, revision]);

  useEffect(() => {
    if (details.current?.open && requestedRevision.current !== revision) void load();
  }, [load, revision]);

  return (
    <details ref={details} open={initiallyOpen || undefined} onToggle={event => {
      if (event.currentTarget.open && requestedRevision.current !== revision) void load();
    }}>
      <summary>商品與退件明細</summary>
      {busy && <p role="status">讀取商品明細中</p>}
      {failed && <p role="status">目前無法更新商品明細，請再試一次。</p>}
      {(items !== undefined || failed) && (
        <button type="button" disabled={busy} onClick={() => void load()}>重新讀取商品明細</button>
      )}
      {items?.length === 0 && <p>目前沒有可顯示的商品明細。</p>}
      {!!items?.length && (
        <ul aria-label="商品兌換明細">
          {items.map((item, index) => (
            <li key={index}>
              {item.title} · 原兌換 {item.quantity} 件 · 扣除 {item.points} 共享點
              {item.returned !== null && ` · 已退回 ${item.returned} 件 · 剩餘可退 ${item.remaining} 件`}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function DeliveryIssueForm({orderId, orderRefreshing, onReported}: {
  orderId: string;
  orderRefreshing: boolean;
  onReported: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const operation = useRef<{id: string; note: string} | null>(null);
  const submitting = useRef(false);

  async function submit(note: string) {
    if (orderRefreshing || submitting.current || !note) return;
    submitting.current = true;
    if (operation.current?.note !== note) operation.current = {id: crypto.randomUUID(), note};
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('member_report_product_delivery_issue_v2', {
        p_order: orderId, p_operation: operation.current.id, p_note: note,
      });
      if (error) {
        setMessage(error.message === 'invalid_product_delivery_transition'
          ? '這筆訂單的配送狀態已更新，請重新查詢。'
          : '無法確認回報結果，可重送相同內容。');
        return;
      }
      onReported();
    } catch {
      setMessage('連線中斷，可重送相同內容。');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <details>
      <summary>回報配送問題</summary>
      <form onSubmit={event => {
        event.preventDefault();
        void submit(String(new FormData(event.currentTarget).get('note') ?? '').trim());
      }}>
        <label>配送問題說明 <textarea name="note" required maxLength={500} disabled={busy} /></label>
        <button type="submit" disabled={busy || orderRefreshing}>{busy ? '送出中' : '送出配送回報'}</button>
      </form>
      {message && <p role="status">{message}</p>}
    </details>
  );
}

export default function ProductOrderHistory({requestedOrder}: {requestedOrder: {id: string} | null}) {
  const [reportedOrders, setReportedOrders] = useState<Set<string>>(() => new Set());
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [pages, setPages] = useState<(Cursor | null)[]>([null]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  const lookupInput = useRef<HTMLInputElement>(null);
  const [activeLookup, setActiveLookup] = useState('');
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const requestedHeading = useRef<HTMLHeadingElement>(null);
  const loadVersion = useRef(0);

  const loadOrders = useCallback(async (lookup = '', nextPages: (Cursor | null)[] = [null], keepResults = false) => {
    const version = ++loadVersion.current;
    setLoading(true);
    setMessage('');
    if (!keepResults) {
      setOrders(null);
      setHasMore(false);
      setActiveLookup(lookup);
      setPages(nextPages);
    }
    if (lookup && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(lookup)) {
      setMessage('請輸入完整的商品兌換訂單編號。');
      setLoading(false);
      return;
    }
    try {
      const cursor = nextPages.at(-1);
      const client = getFulfillmentClient();
      const {data, error, status} = lookup
        ? await client.rpc('member_enterprise_product_order_history_v3', {p_order: lookup})
        : await client.rpc('member_enterprise_product_order_history_page_v2', {
          p_before: cursor?.createdAt ?? null, p_after_id: cursor?.orderId ?? null,
        });
      if (version !== loadVersion.current) return;
      if (error) {
        const denied = orderReadDenied(status, error);
        if (denied) {
          setReportedOrders(new Set());
          setOrders(null);
          setPages([null]);
          setHasMore(false);
        }
        setMessage(denied
          ? '請登入查詢兌換紀錄。'
          : '無法讀取兌換紀錄，請稍後再試。');
      } else {
        if (!keepResults) {
          setReportedOrders(current => {
            const next = new Set(current);
            for (const order of data ?? []) {
              if (['dispatched', 'delivered'].includes(order.status)) next.delete(order.order_id);
            }
            return next;
          });
        }
        setActiveLookup(lookup);
        setPages(nextPages);
        setOrders(data?.slice(0,pageSize) ?? []);
        setHasMore((data?.length ?? 0) > pageSize);
      }
    } catch {
      if (version === loadVersion.current) setMessage('連線中斷，請重新查詢。');
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!requestedOrder) return;
    historyHeading.current?.focus();
    if (lookupInput.current) lookupInput.current.value = requestedOrder.id;
    void loadOrders(requestedOrder.id);
  }, [requestedOrder, loadOrders]);

  useEffect(() => {
    if (orders && requestedOrder) requestedHeading.current?.focus();
  }, [orders, requestedOrder]);

  return (
    <section className="portalSection">
      <div className="portalWrap">
        <h2 ref={historyHeading} tabIndex={-1}>我的商品兌換</h2>
        <form onSubmit={event => {
          event.preventDefault();
          const lookup = lookupInput.current?.value.trim() ?? '';
          const sameQuery = lookup === activeLookup && pages.length === 1 && orders !== null;
          void loadOrders(lookup, [null], sameQuery);
        }}>
          <label>商品兌換訂單編號 <input ref={lookupInput} name="order" maxLength={40} disabled={loading} /></label>
          <button disabled={loading}>{loading ? '讀取中' : '查詢兌換紀錄'}</button>
          {activeLookup && <button type="button" disabled={loading} onClick={() => {
            if (lookupInput.current) lookupInput.current.value = '';
            void loadOrders();
          }}>查看近期兌換</button>}
        </form>
        {message && <p role="status">{message}</p>}
        {orders !== null && (
          <button type="button" disabled={loading} onClick={() => void loadOrders(activeLookup, pages, true)}>
            重新讀取目前訂單紀錄
          </button>
        )}
        {!activeLookup && (hasMore || pages.length > 1) && (
          <nav aria-label="商品兌換紀錄分頁">
            <button type="button" disabled={loading || pages.length === 1}
              onClick={() => void loadOrders('', pages.slice(0,-1), true)}>上一頁</button>
            <span>第 {pages.length} 頁</span>
            <button type="button" disabled={loading || !hasMore} onClick={() => {
              const last = orders?.at(-1);
              if (last) void loadOrders('', [...pages, {createdAt: last.created_at, orderId: last.order_id}], true);
            }}>下一頁</button>
          </nav>
        )}
        {orders?.length === 0 && <p role="status">{activeLookup ? '查無這筆商品兌換紀錄。' : '目前沒有商品兌換紀錄。'}</p>}
        {orders && orders.length > 0 && (
          <ul>
            {orders.map(order => (
              <li key={order.order_id}>
                <h3 ref={order.order_id === requestedOrder?.id ? requestedHeading : undefined}
                  tabIndex={order.order_id === requestedOrder?.id ? -1 : undefined}>{order.title}</h3>
                <p>{date.format(new Date(order.created_at))} · {statusLabels[order.status] ?? order.status}</p>
                <p>{order.quantity} 件 · {order.points} 點 · 運費 NT$ {order.fee_ntd}</p>
                {order.point_refunds.map(refund => (
                  <Fragment key={refund.expires_at ?? 'no-expiry'}>
                    <p>
                      已退回 {refund.points} 共享點
                      {refund.expires_at && ` · 原效期截止 ${expiry.format(new Date(refund.expires_at))}`}
                    </p>
                    {!!refund.items?.length && (
                      <ul aria-label="退點商品明細">
                        {refund.items.map((item, index) => (
                          <li key={index}>{item.title} · {item.quantity} 件 · 退回 {item.points} 共享點</li>
                        ))}
                      </ul>
                    )}
                  </Fragment>
                ))}
                <OrderReferences orderId={order.order_id} tracking={order.tracking_reference} />
                <OrderItems revision={JSON.stringify([order.status, order.point_refunds])} orderId={order.order_id} initiallyOpen={order.order_id === requestedOrder?.id} />
                {order.tracking_reference && <DeliveryTimeline revision={JSON.stringify([order.status, order.tracking_reference, order.point_refunds])} orderId={order.order_id} />}
                {reportedOrders.has(order.order_id) ? (
                  <p role="status">已送出配送問題回報。</p>
                ) : ['dispatched', 'delivered'].includes(order.status) && (
                  <DeliveryIssueForm orderId={order.order_id} orderRefreshing={loading || Boolean(message)} onReported={() => {
                    setReportedOrders(current => new Set(current).add(order.order_id));
                    void loadOrders(activeLookup, pages, true);
                  }} />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
