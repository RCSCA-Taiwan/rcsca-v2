'use client';

import Link from 'next/link';
import {useState} from 'react';
import GroupBuyApplicationPhotos from '../../../group-buy/GroupBuyApplicationPhotos';
import GroupBuyGiftDetails from './GroupBuyGiftDetails';
import GroupBuyRewardInventory from './GroupBuyRewardInventory';
import GroupBuySettlementPreview from './GroupBuySettlementPreview';
import SiteHeader from '../../../SiteHeader';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type PreviewInventory = {proposal_id: string; reserved: number; cancelled: number; expired: number; needs_expiry: number};
type Gift = {id: string; title: string; description: string; verified: boolean};
type Proposal = {
  id: string; title: string; enterprise_name: string | null; applicant_name: string | null; description: string; item_type: string; retail_price: number; group_price: number;
  quantity_limit: number; per_buyer_limit: number | null;
  shipping_config: {methods?: {method: string; fee_per_box: string; units_per_box: string; free_from_units: string}[]}; retail_evidence: string; fulfillment_terms: string; return_terms: string; status: string;
  proposer_category: string; gifts: Gift[]; application_review_note: string | null;
  fee_base_snapshot: number | null; fee_per_order_snapshot: number | null; scheduled_week: string | null; weekly_slot: number | null;
};
type Action = 'approve' | 'reject' | 'verify_gift' | 'schedule';
const labels: Record<string, string> = {submitted: '待審核', approved: '已核准', rejected: '未通過', scheduled: '已排程'};
const errors: Record<string, string> = {
  'Weekly capacity exhausted': '該週三檔已滿。',
  'Reward contributions not verified': '請先完成兩件共享品驗收。',
  'Invalid campaign week': '請選擇週一。',
  group_buy_applicant_ineligible: '發起者資格已變更，無法進行此操作。',
  group_buy_review_state_changed: '申請狀態已變更，請重新查詢。',
};

export default function GroupBuyReviewPage() {
  const [rows, setRows] = useState<Proposal[] | null>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const [inventory, setInventory] = useState<PreviewInventory[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(proposal?: Proposal, action?: Action, values?: {note?: string; gift?: string; week?: string}) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (proposal && action) {
        const {error} = await client.rpc('admin_group_buy_application_action_v2', {
          p_proposal: proposal.id, p_action: action,
          p_note: values?.note ?? null, p_gift: values?.gift ?? null, p_week: values?.week ?? null,
        });
        if (error) {
          setMessage(errors[error.message] ?? '操作未確認，請重新查詢申請。');
        } else {
          setMessage('已更新申請。');
        }
      }
      const {data, error} = await client.rpc('admin_group_buy_application_queue_v2');
      if (error) throw error;
      await loadPreviewControls();
      setRows(Array.isArray(data) ? data as unknown as Proposal[] : []);
    } catch {
      setMessage('無法讀取最新申請，請確認管理員權限後重試。');
    } finally {
      setBusy(false);
    }
  }

  async function loadPreviewControls() {
    const client = getFulfillmentClient();
    const [gates, counts] = await Promise.all([
      client.rpc('admin_group_buy_checkout_previews_v2'), client.rpc('admin_group_buy_preview_inventory_v2'),
    ]);
    setPreview(gates.error ? null : gates.data ?? []);
    setInventory(counts.error ? [] : counts.data ?? []);
  }

  async function expire(proposalId: string) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_expire_group_buy_preview_orders_v2', {p_proposal: proposalId});
      if (error) throw error;
      await loadPreviewControls();
      setMessage(`已登錄 ${data} 筆到期驗收單。`);
    } catch {
      setMessage('無法確認到期處理，請重新查詢。');
    } finally {
      setBusy(false);
    }
  }

  async function togglePreview(row: Proposal) {
    if (busy || !preview) return;
    setBusy(true);
    try {
      const client = getFulfillmentClient();
      const {error} = await client.rpc('admin_set_group_buy_checkout_preview_v2', {
        p_proposal: row.id, p_enabled: !preview.includes(row.id),
      });
      if (error) throw error;
      const gates = await client.rpc('admin_group_buy_checkout_previews_v2');
      setPreview(gates.error ? null : gates.data ?? []);
      setMessage('已更新下單驗收設定。');
    } catch {
      setMessage('無法確認驗收設定，請核對配送報價與權限。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="institutionPage">
      <SiteHeader />
      <section className="portalSection">
        <div className="portalWrap">
          <h1>新制團購審核與排程</h1><p><Link className="textRoute" href="/admin/data-readiness#group-buy-proposals">準備團購提案資料</Link></p>
          <a className="textRoute" href="/admin/group-buy">返回既有團購後台</a>
          <a className="textRoute" href="/admin/group-buy/payment-review">正式匯款回報 →</a>
          <a className="textRoute" href="/admin/group-buy/refund-review">團購退款審查 →</a>
          <a className="textRoute" href="/admin/group-buy/settlement-review">正式團購結算查核 →</a>
          <button type="button" disabled={busy} onClick={() => void run()}>查詢申請</button>
          {message && <p role="status">{message}</p>}
          {preview && <p><a className="textRoute" href="/admin/group-buy/payment-preview">付款核對驗收 →</a></p>}
          {rows?.length === 0 && <p>目前沒有新制團購申請。</p>}
          {rows?.map(row => {
            const counts = inventory.find(item => item.proposal_id === row.id);
            return <article className="portalCard" key={row.id}>
              <h2>{row.title}</h2>
              <p>{labels[row.status]} · {row.proposer_category === 'individual_member' ? '個人會員' : '企業／店家'} · {row.item_type === 'bundle' ? '固定組合' : '單一商品'}</p>
              {(row.enterprise_name || row.applicant_name) && <p>{[row.enterprise_name, row.applicant_name].filter(Boolean).join(' · ')}</p>}
              <p>{row.description}</p>
              <GroupBuyApplicationPhotos proposalId={row.id} />
              <p>{row.quantity_limit} 份 · 團購價 NT$ {row.group_price} · 市售價 NT$ {row.retail_price}</p>
              <dl>
                <dt>市售價佐證</dt><dd>{row.retail_evidence}</dd>
                <dt>限購份數</dt><dd>{row.per_buyer_limit === null ? '未設定' : `每位買家 ${row.per_buyer_limit} 份`}</dd>
                <dt>配送設定</dt><dd>{row.shipping_config.methods?.length ? <ul>{row.shipping_config.methods.map(method => (
                  <li key={method.method}>{method.method === 'home' ? '宅配' : '超商取貨'} · 每箱 NT$ {method.fee_per_box} · 每箱 {method.units_per_box} 份
                    {method.free_from_units && ` · 單筆滿 ${method.free_from_units} 份免運`}</li>
                ))}</ul> : '未設定'}</dd>
                <dt>交付說明</dt><dd>{row.fulfillment_terms}</dd>
                <dt>退貨說明</dt><dd>{row.return_terms}</dd>
              </dl>
              {row.application_review_note && <p>審核說明 {row.application_review_note}</p>}
              {row.fee_base_snapshot !== null && <p>核定費率 NT$ {row.fee_base_snapshot} · 每筆有效成交訂單 NT$ {row.fee_per_order_snapshot}</p>}
              {row.scheduled_week && <p>{row.scheduled_week} 起 · 第 {row.weekly_slot} 檔</p>}
              {row.gifts.length > 0 && <GroupBuyGiftDetails proposalId={row.id} />}
              {row.gifts.length > 0 && <ul>{row.gifts.map(gift => (
                <li key={gift.id}>
                  {gift.title} · {gift.description} · {gift.verified ? '已驗收' : '待驗收'}
                  {!gift.verified && ['submitted','approved'].includes(row.status) && (
                    <button type="button" disabled={busy} onClick={() => {
                      if (window.confirm('確認已收到並驗收此件實體共享品？')) void run(row, 'verify_gift', {gift: gift.id});
                    }}>確認驗收</button>
                  )}
                </li>
              ))}</ul>}
              {row.status === 'submitted' && <>
                <button type="button" disabled={busy} onClick={() => {
                  if (window.confirm('確定核准此申請並鎖定費率？')) void run(row, 'approve');
                }}>核准申請</button>
                <form onSubmit={event => {
                  event.preventDefault();
                  const note = String(new FormData(event.currentTarget).get('note') ?? '').trim();
                  if (note) void run(row, 'reject', {note});
                }}>
                  <label>退回理由 <input name="note" maxLength={1000} required /></label>
                  <button type="submit" disabled={busy}>退回申請</button>
                </form>
              </>}
              {row.proposer_category === 'individual_member' && ['approved', 'scheduled'].includes(row.status) && (
                <GroupBuyRewardInventory key={row.gifts.filter(gift => gift.verified).map(gift => gift.id).join(',')}
                  proposalId={row.id} />
              )}
              {counts && (
                <div>
                  <p>驗收份數 · 保留 {counts.reserved} · 取消 {counts.cancelled} · 到期 {counts.expired}</p>
                  {counts.needs_expiry > 0 && <button type="button" disabled={busy} onClick={() => void expire(row.id)}>登錄已到期驗收單</button>}
                </div>
              )}
              {row.status === 'scheduled' && preview && counts && <GroupBuySettlementPreview proposalId={row.id} />}
              {row.status === 'scheduled' && preview && (
                <button type="button" disabled={busy} onClick={() => void togglePreview(row)}>
                  {preview.includes(row.id) ? '關閉下單驗收' : '開啟下單驗收'}
                </button>
              )}
              {row.status === 'approved' && (
                <form onSubmit={event => {
                  event.preventDefault();
                  const week = String(new FormData(event.currentTarget).get('week') ?? '');
                  if (week) void run(row, 'schedule', {week});
                }}>
                  <label>排程週一 <input name="week" type="date" required /></label>
                  <button type="submit" disabled={busy}>排入週次</button>
                </form>
              )}
            </article>;
          })}
        </div>
      </section>
    </main>
  );
}
