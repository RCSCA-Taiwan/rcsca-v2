'use client';

import {useRef, useState, useSyncExternalStore} from 'react';
import type {Json} from '../../../../lib/database.types';
import AgreedDeductionPreview from './AgreedDeductionPreview';
import DeliveryClearanceHistory from './DeliveryClearanceHistory';
import DeliveryClearancePreviewForm from './DeliveryClearancePreviewForm';
import PayoutPreviewRegister from './PayoutPreviewRegister';
import NegativeBalanceHistory from './NegativeBalanceHistory';
import NegativeBalancePreview from './NegativeBalancePreview';
import SettlementApprovalPreview from './SettlementApprovalPreview';
import SnapshotBreakdown from './SnapshotBreakdown';
import ShippingOrderBreakdown from './ShippingOrderBreakdown';
import ShippingReconciliationHistory from './ShippingReconciliationHistory';
import ShippingReconciliationForm from './ShippingReconciliationForm';
import SiteHeader from '../../../SiteHeader';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

const pageSize = 25;
const subscribeToHydration = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;
const currency = new Intl.NumberFormat('zh-TW', {style: 'currency', currency: 'TWD', maximumFractionDigits: 2});
const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei',
});
type SnapshotRequest = {p_proposal: string; p_request: string; p_expected_review: Json};
type Campaign = {id: string; title: string; status: string; scheduled_week: string | null; weekly_slot: number | null};
type Review = {
  status: string;
  draft_readiness: string;
  settlement_snapshot: {id:string; captured_at:string; product_net:number; shipping_balance:number; matches_current_review:boolean} | null;
  prior_settlement_snapshots: {id:string; captured_at:string; product_net:number; shipping_balance:number; matches_current_review:boolean}[];
  verified_order_count: number; eligible_order_count: number;
  gross_product_receipts: number; refunded_product_amount: number;
  gross_shipping_receipts: number; refunded_shipping_amount: number; shipping_balance: number;
  base_fee: number; per_order_fee: number; service_fee: number; estimated_product_net: number | null;
  shipping_reconciliation: {recorded_at: string; gross: number; refunded: number; matches_current_review: boolean} | null;
  held_orders: {order_id: string; reason: string}[];
};
const statuses: Record<string, string> = {
  campaign_open: '檔次尚未結束', held: '有訂單待處理', empty: '目前沒有核實付款的正式單',
  negative: '商品淨額為負，須人工核對', estimated: '已完成試算', already_settled: '已有核准或已撥款的結算紀錄',
};
const readinessLabels: Record<string, string> = {
  campaign_open: '檔次尚未結束', held: '請先處理待查核訂單', empty: '沒有已核實付款的正式單',
  negative: '商品淨額為負，需人工處理', already_settled: '已有核准或撥款紀錄',
  existing_draft: '已有結算草稿，請先查核原草稿',
  shipping_unrecorded: '待登錄運費核對', shipping_stale: '運費金額已變更，請重新核對',
  ready: '商品與運費查核條件已符合',
};
const reasons: Record<string, string> = {
  open_dispute: '爭議尚未結案', pending_refund: '退款尚未核對', unresolved_reservation: '保留尚未結束',
  payment_unverified: '付款尚未核實', refund_exceeds_receipts: '退款金額超過實收',
  delivery_clearance_missing: '尚未完成交付或爭議期查證',
};

export default function GroupBuyFormalSettlementPage() {
  const hydrated = useSyncExternalStore(subscribeToHydration, clientSnapshot, serverSnapshot);
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [selection, setSelection] = useState<{campaign: Campaign; review: Review; clearanceOrders: string[]} | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const savingSnapshot = useRef(false);
  const [snapshotRequests, setSnapshotRequests] = useState<Record<string, SnapshotRequest | undefined>>({});

  async function saveSnapshot(campaign: Campaign, review: Review) {
    if (busy || savingSnapshot.current) return;
    const request = snapshotRequests[campaign.id] ?? {
      p_proposal: campaign.id, p_request: crypto.randomUUID(), p_expected_review: review as unknown as Json,
    };
    savingSnapshot.current = true;
    setSnapshotRequests(previous => ({...previous, [campaign.id]: request}));
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_capture_group_buy_settlement_snapshot_v2', request);
      if (data && !error) {
        setSnapshotRequests(previous => ({...previous, [campaign.id]: undefined}));
        await loadReview(campaign, '結算快照已保存。');
      } else if (error?.code === 'P0001') {
        setSnapshotRequests(previous => ({...previous, [campaign.id]: undefined}));
        await loadReview(campaign);
        setMessage(error.message === 'group_buy_settlement_snapshot_review_changed'
          ? '查核內容已變更。請確認更新後的內容，再保存快照。'
          : '快照未保存。請確認結算權限及最新查核狀態。');
      } else {
        setMessage('保存結果未確認，可重試原快照請求。');
      }
    } catch {
      setMessage('保存結果未確認，可重試原快照請求。');
    } finally {
      savingSnapshot.current = false;
      setBusy(false);
    }
  }

  async function loadCampaigns(nextOffset: number) {
    setBusy(true);
    setMessage('');
    setSelection(null);
    setCampaigns(null);
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_group_buy_formal_settlement_campaigns_v2', {p_offset: nextOffset});
      if (error) throw error;
      setCampaigns((data ?? []).slice(0, pageSize));
      setHasMore((data?.length ?? 0) > pageSize);
      setOffset(nextOffset);
    } catch {
      setMessage('無法讀取檔次，請確認管理員帳號具有團購結算權限後重試。');
    } finally {
      setBusy(false);
    }
  }

  async function loadReview(campaign: Campaign, confirmation = '') {
    setBusy(true);
    setMessage(confirmation);
    setSelection(null);
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_group_buy_formal_settlement_review_v2', {p_proposal: campaign.id});
      if (error || !data) throw error ?? new Error('Settlement review unavailable');
      const review = data as unknown as Review;
      let clearanceOrders:string[] = [];
      if (review.status === 'held' && review.held_orders.some(order => order.reason === 'delivery_clearance_missing')) {
        const clearance = await getFulfillmentClient().rpc('admin_group_buy_delivery_clearance_preview_orders_v2', {p_proposal:campaign.id});
        if (clearance.error) setMessage('無法讀取交付查證驗收資格，請重新查詢檔次。');
        clearanceOrders = clearance.data ?? [];
      }
      setSelection({campaign,review,clearanceOrders});
    } catch {
      setMessage(confirmation ? confirmation + '請重新讀取查核結果。' : '無法讀取結算查核。請重新查詢檔次，並確認結算權限及核定費率。');
    } finally {
      setBusy(false);
    }
  }

  const review = selection?.review;
  const shipping = review?.shipping_reconciliation;
  const snapshot = review?.settlement_snapshot;
  return <main className="institutionPage">
    <SiteHeader />
    <section className="portalSection">
      <div className="portalWrap" aria-busy={busy}>
        <h1>正式團購結算查核</h1>
        <a className="textRoute" href="/admin/group-buy/review-v2">返回團購審核與排程</a>
        <p>可查閱正式訂單、阻擋原因及商品淨額試算。運費另列。</p>
        <button type="button" disabled={!hydrated || busy} onClick={() => void loadCampaigns(0)}>查詢檔次</button>
        {message && <p role="status">{message}</p>}
        {campaigns && (campaigns.length ? <ul>{campaigns.map(campaign => <li key={campaign.id}>
          <button type="button" disabled={busy} onClick={() => void loadReview(campaign)}>{campaign.title}</button>
          {' · '}{campaign.status === 'closed' ? '已結束' : '開團中'}
          {campaign.scheduled_week && ` · ${campaign.scheduled_week} 第 ${campaign.weekly_slot ?? '—'} 檔`}
        </li>)}</ul> : <p role="status">目前沒有可查核的檔次。</p>)}
        {campaigns && offset > 0 && <button type="button" disabled={busy} onClick={() => void loadCampaigns(offset - pageSize)}>上一頁</button>}
        {campaigns && hasMore && <button type="button" disabled={busy} onClick={() => void loadCampaigns(offset + pageSize)}>下一頁</button>}
        <PayoutPreviewRegister disabled={!hydrated || busy} />
        {selection && review && <section aria-label="結算明細">
          <h2>{selection.campaign.title}</h2>
          <p role="status">{statuses[review.status] ?? '狀態待確認'}</p>
          <p>結算草稿準備度：{readinessLabels[review.draft_readiness] ?? '仍待查核'}</p>
          <dl>
            <dt>已核帳／有效成交</dt><dd>{review.verified_order_count}／{review.eligible_order_count} 筆</dd>
            <dt>商品實收／商品退款</dt><dd>{currency.format(review.gross_product_receipts)}／{currency.format(review.refunded_product_amount)}</dd>
            <dt>運費實收／運費退款</dt><dd>{currency.format(review.gross_shipping_receipts)}／{currency.format(review.refunded_shipping_amount)}</dd>
            <dt>運費餘額</dt><dd>{currency.format(review.shipping_balance)}</dd>
            <dt>服務費</dt><dd>{currency.format(review.service_fee)}（基本費 {currency.format(review.base_fee)}，每筆 {currency.format(review.per_order_fee)}）</dd>
            <dt>商品淨額試算</dt><dd>{review.estimated_product_net === null ? '未產生' : currency.format(review.estimated_product_net)}</dd>
          </dl>
          <AgreedDeductionPreview key={`deduction-${selection.campaign.id}`} proposalId={selection.campaign.id}
            snapshotId={snapshot?.id ?? null} current={snapshot?.matches_current_review ?? false} />
          {(review.status === 'negative' || snapshot?.matches_current_review) && <NegativeBalancePreview proposalId={selection.campaign.id}
            review={review as unknown as Json} disabled={busy}
            onRecorded={() => loadReview(selection.campaign, '已記錄負額人工核對驗收。')} />}
          <NegativeBalanceHistory key={`negative-history-${selection.campaign.id}`} proposalId={selection.campaign.id} />
          <DeliveryClearanceHistory key={`clearance-${selection.campaign.id}`} proposalId={selection.campaign.id} disabled={busy} />
          <ShippingOrderBreakdown key={selection.campaign.id} proposalId={selection.campaign.id} disabled={busy} />
          <h3>運費核對紀錄</h3>
          {shipping ? <>
            <p>{shipping.matches_current_review ? '與目前查核金額相符' : '須重新核對'}</p>
            <dl>
              <dt>核對當時的運費實收</dt><dd>{currency.format(shipping.gross)}</dd>
              <dt>核對當時的運費退款</dt><dd>{currency.format(shipping.refunded)}</dd>
              <dt>登錄時間（台灣時間）</dt>
              <dd><time dateTime={shipping.recorded_at}>{taipeiTime.format(new Date(shipping.recorded_at))}</time></dd>
            </dl>
          </> : <p>目前沒有運費核對紀錄。</p>}
          {shipping && <ShippingReconciliationHistory proposalId={selection.campaign.id} disabled={busy} />}
          {(review.status === 'estimated' || review.status === 'negative') && !shipping?.matches_current_review &&
            <ShippingReconciliationForm key={selection.campaign.id} proposalId={selection.campaign.id}
              disabled={busy} onRecorded={() => loadReview(selection.campaign, '運費核對已登錄。')} />}
          <section aria-labelledby="latest-settlement-snapshot">
            <h3 id="latest-settlement-snapshot">最近一次結算快照</h3>
            {(snapshotRequests[selection.campaign.id] ||
              (review.draft_readiness === 'ready' && !snapshot?.matches_current_review)) &&
              <button type="button" disabled={busy} onClick={() => void saveSnapshot(selection.campaign, review)}>
                {snapshotRequests[selection.campaign.id] ? '重試保存結算快照' : '保存結算快照'}
              </button>}
            {snapshot ? <>
              <p>{snapshot.matches_current_review ? '與目前查核相符' : '與目前查核不同，須重新確認'}</p>
              <dl>
                <dt>快照編號</dt><dd style={{overflowWrap:'anywhere'}}>{snapshot.id}</dd>
                <dt>保存時間（台灣時間）</dt><dd><time dateTime={snapshot.captured_at}>{taipeiTime.format(new Date(snapshot.captured_at))}</time></dd>
                <dt>快照商品淨額</dt><dd>{currency.format(snapshot.product_net)}</dd>
                <dt>快照運費餘額</dt><dd>{currency.format(snapshot.shipping_balance)}</dd>
              </dl>
              <SnapshotBreakdown key={snapshot.id} proposalId={selection.campaign.id} snapshot={snapshot} />
              <SettlementApprovalPreview key={`approval-${snapshot.id}`} proposalId={selection.campaign.id} snapshotId={snapshot.id}
                current={snapshot.matches_current_review} productNet={snapshot.product_net} />
            </> : <p>目前沒有結算快照。</p>}
            {!!review.prior_settlement_snapshots?.length && <details>
              <summary>先前結算快照（最近 10 筆）</summary>
              <ul>{review.prior_settlement_snapshots.map(item => <li key={item.id}>
                <p style={{overflowWrap:'anywhere'}}>{item.id}</p>
                <p><time dateTime={item.captured_at}>{taipeiTime.format(new Date(item.captured_at))}</time></p>
                <p>商品淨額 {currency.format(item.product_net)} · 運費餘額 {currency.format(item.shipping_balance)}</p>
                <SnapshotBreakdown proposalId={selection.campaign.id} snapshot={item} />
                <SettlementApprovalPreview proposalId={selection.campaign.id} snapshotId={item.id} current={false} productNet={item.product_net} />
              </li>)}</ul>
            </details>}
          </section>
          {review.held_orders.length > 0 && <>
            <h3>待處理訂單</h3>
            <ul>{review.held_orders.map(order => <li key={order.order_id}>
              {reasons[order.reason] ?? '須人工核對'} · <span style={{overflowWrap: 'anywhere'}}>{order.order_id}</span>
              {order.reason === 'delivery_clearance_missing' && selection.clearanceOrders.includes(order.order_id) &&
                <DeliveryClearancePreviewForm orderId={order.order_id} disabled={busy}
                  onRecorded={() => loadReview(selection.campaign,'已登錄交付與爭議期查證驗收。')} />}
            </li>)}</ul>
          </>}
        </section>}
      </div>
    </section>
  </main>;
}
