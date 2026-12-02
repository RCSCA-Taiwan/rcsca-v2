'use client';

import {useState} from 'react';
import SiteHeader from '../../../SiteHeader';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Row = {report_id: string; order_id: string; title: string; reported_amount: number; expected_amount: number;
  transferred_at: string; account_suffix: string | null; outcome: string};
const status: Record<string, string> = {pending: '待核對', matched: '相符', mismatch: '不符'};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function PaymentPreviewReview() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(row?: Row, fields?: FormData) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const client = getFulfillmentClient();
      if (row && fields) {
        const outcome = String(fields.get('outcome') ?? '');
        const {error} = await client.rpc('admin_review_group_buy_preview_payment_v2', {
          p_report: row.report_id, p_outcome: outcome,
          p_reference: outcome === 'matched' ? String(fields.get('reference') ?? '') : null,
          p_note: String(fields.get('note') ?? '') || null,
        });
        if (error) {
          setMessage(error.message === 'group_buy_payment_amount_mismatch' ? '金額不同，無法登錄相符。'
            : error.code === '23505' ? '這筆測試參考號已使用。' : '無法確認核對結果，請核對輸入或重新查詢。');
        } else {
          setMessage('已登錄測試核對結果。');
        }
      }
      const {data, error} = await client.rpc('admin_group_buy_preview_payment_queue_v2');
      if (error) throw error;
      setRows(data ?? []);
    } catch {
      setMessage('無法查詢付款驗收，請確認驗收操作權限。');
    } finally {
      setBusy(false);
    }
  }

  return <main className="institutionPage">
    <SiteHeader />
    <section className="portalSection"><div className="portalWrap">
      <h1>團購付款核對驗收</h1>
      <a className="textRoute" href="/admin/group-buy/review-v2">返回團購審核</a>
      <p><a className="textRoute" href="/admin/group-buy/dispute-preview">交付爭議驗收 →</a></p>
      <p>僅記錄測試核對結果。</p>
      <button type="button" disabled={busy} onClick={() => void run()}>查詢付款回報</button>
      {message && <p role="status">{message}</p>}
      {rows?.length === 0 && <p>目前沒有付款回報。</p>}
      {rows?.map(row => <article className="portalCard" key={row.report_id}>
        <h2>{row.title}</h2>
        <p>驗收單 {row.order_id.slice(0,8)} · {status[row.outcome]}</p>
        <p>應付 NT$ {row.expected_amount} · 回報 NT$ {row.reported_amount}</p>
        <p>{time.format(new Date(row.transferred_at))} · 測試末五碼 {row.account_suffix}</p>
        {row.outcome === 'pending' && <form onSubmit={event => {
          event.preventDefault(); void run(row, new FormData(event.currentTarget));
        }}>
          <label>核對結果 <select name="outcome"><option value="matched">相符</option><option value="mismatch">不符</option></select></label>
          <label>相符時填入 TEST- 參考號 <input name="reference" maxLength={53} /></label>
          <label>不符時填寫原因 <input name="note" maxLength={500} /></label>
          <button type="submit" disabled={busy}>登錄核對</button>
        </form>}
      </article>)}
    </div></section>
  </main>;
}
