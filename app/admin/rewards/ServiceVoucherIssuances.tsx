'use client';

import {useEffect, useState, type FormEvent} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Issuance = {
  issuance_id: string;
  title: string;
  points: number;
  status: string;
  valid_until: string | null;
  refunded_points: number | null;
  points_expires_at: string | null;
  cancelled_at: string | null;
  provider_check_required: boolean;
  provider_reference: string | null;
  provider_verified_at: string | null;
  delivery_status: string | null;
  dispute_note: string | null;
  resolution_note: string | null;
};

const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei',
});

const deliveryLabels: Record<string, string> = {
  pending: '待會員確認履約', confirmed: '會員已確認履約', disputed: '爭議處理中', resolved: '爭議已處理',
};
const labels: Record<string, string> = {issued: '已發券', redeemed: '已核銷', cancelled: '已取消', expired: '已到期'};

export default function ServiceVoucherIssuances() {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const [rows, setRows] = useState<Issuance[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadRows() {
    const {data, error} = await getFulfillmentClient().rpc('admin_enterprise_service_issuance_details_v4');
    if (error) throw error;
    setRows(data ?? []);
  }

  async function refresh() {
    setBusy(true);
    setMessage('');
    try {
      await loadRows();
    } catch {
      setRows(null);
      setMessage('無法讀取發券紀錄。');
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string, providerReference?: string) {
    if (busy || !window.confirm('確定作廢此服務券並退回原效期共享點？')) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      const {data, error} = providerReference === undefined
        ? await client.rpc('admin_cancel_service_issuance_receipt_v2', {p_issuance: id})
        : await client.rpc('admin_refund_verified_preissued_service_v2', {
          p_issuance: id, p_reference: providerReference, p_confirmed_unused_and_voided: true,
        });
      if (error || !data?.[0]) throw error ?? new Error('Cancellation receipt unavailable');
      const receipt = data[0];
      setRows(current => current?.map(row => row.issuance_id === id ? {...row, ...receipt, status: 'cancelled'} : row) ?? null);
      setMessage('服務券已取消，共享點已退回。');
      if (providerReference !== undefined) {
        try { await loadRows(); } catch { setMessage('共享點已退回，請重新查詢發券紀錄以查看查核依據。'); }
      }
    } catch (error) {
      const code = (error as { message?: string })?.message;
      if (code === 'preissued_service_credential_already_revealed') {
        setRows(current => current?.map(row => row.issuance_id === id ? {...row, provider_check_required: true} : row) ?? null);
        setMessage('會員已查看業者憑證，請先向業者查核憑證狀態。');
      } else {
        setMessage('取消結果未確認，請重新查詢發券紀錄。');
      }
    } finally {
      setBusy(false);
    }
  }

  async function resolve(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    if (busy) return;
    const resolution = String(new FormData(event.currentTarget).get('resolution') ?? '').trim();
    if (!resolution) return;
    setBusy(true);
    setMessage('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_resolve_service_delivery_dispute_v2', {
        p_issuance: id, p_resolution: resolution,
      });
      if (error) throw error;
      setRows(current => current?.map(row => row.issuance_id === id
        ? {...row, delivery_status: 'resolved', resolution_note: resolution} : row) ?? null);
      setMessage('已記錄履約爭議處理結果。');
    } catch {
      setMessage('無法儲存爭議處理結果，請重新查詢發券紀錄。');
    } finally {
      setBusy(false);
    }
  }

  function submitProviderCheck(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const reference = String(fields.get('reference') ?? '').trim();
    if (!reference || !fields.has('confirmed')) return;
    void cancel(id, reference);
  }

  return (
    <section className="portalCard" aria-labelledby="service-voucher-issuances" style={{overflowWrap: 'anywhere'}}>
      <h2 id="service-voucher-issuances">服務券發券紀錄</h2>
      <button type="button" disabled={!ready || busy} onClick={() => void refresh()}>查詢發券紀錄</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有發券紀錄。</p>}
      {rows?.map(row => (
        <article key={row.issuance_id}>
          <h3>{row.title}</h3>
          <p>{labels[row.status] ?? row.status} · {row.points} 點{row.valid_until && ` · 有效至 ${row.valid_until}`}</p>
          <p>發券編號 {row.issuance_id}</p>
          {row.refunded_points !== null && row.points_expires_at && row.cancelled_at && (
            <dl>
              <dt>退回共享點</dt><dd>{row.refunded_points} 點</dd>
              <dt>共享點原效期</dt><dd>{taipeiTime.format(new Date(row.points_expires_at))}</dd>
              <dt>作廢時間</dt><dd>{taipeiTime.format(new Date(row.cancelled_at))}</dd>
              {row.provider_verified_at && <>
                <dt>業者查核時間</dt><dd>{taipeiTime.format(new Date(row.provider_verified_at))}</dd>
                <dt>業者查核依據</dt><dd>{row.provider_reference}</dd>
              </>}
            </dl>
          )}
          {row.delivery_status && <p>{deliveryLabels[row.delivery_status]}</p>}
          {row.dispute_note && <p style={{whiteSpace: 'pre-wrap'}}>會員爭議說明：{row.dispute_note}</p>}
          {row.resolution_note && <p style={{whiteSpace: 'pre-wrap'}}>協會處理結果：{row.resolution_note}</p>}
          {row.delivery_status === 'disputed' && (
            <form className="partnerComposerGrid" onSubmit={event => void resolve(event, row.issuance_id)}>
              <label>處理結果（會員可見）<textarea name="resolution" required maxLength={2000} disabled={busy}/></label>
              <button disabled={busy}>記錄處理結果</button>
            </form>
          )}
          {row.status === 'issued' && (row.provider_check_required ? (
            <form className="partnerComposerGrid" onSubmit={event => submitProviderCheck(event, row.issuance_id)}>
              <label>業者查核依據<textarea name="reference" required maxLength={2000} disabled={busy}
                placeholder="填寫業者回覆或查核紀錄編號"/></label>
              <label><input type="checkbox" name="confirmed" required disabled={busy}/>
                已向業者確認憑證未使用且已作廢
              </label>
              <button disabled={busy}>登錄業者查核並退點</button>
            </form>
          ) : <button type="button" disabled={busy} onClick={() => void cancel(row.issuance_id)}>取消服務券</button>)}
        </article>
      ))}
    </section>
  );
}
