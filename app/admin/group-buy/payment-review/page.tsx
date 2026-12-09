'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import SiteHeader from '../../../SiteHeader';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type PaymentReport = {
  report_id: string;
  order_id: string;
  title: string;
  expected_amount: number;
  reported_amount: number;
  transferred_at: string;
  account_suffix: string | null;
  expires_at: string;
  review_state: string;
  review_enabled: boolean;
};
const pageSize = 25;
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});
const currency = new Intl.NumberFormat('zh-TW', {style:'currency',currency:'TWD',maximumFractionDigits:2});

export default function GroupBuyPaymentReview() {
  const [ready, setReady] = useState(false);
  const [reports, setReports] = useState<PaymentReport[]>();
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [selected, setSelected] = useState<{id: string; decision: 'verified' | 'rejected'} | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const active = useRef(false);
  const request = useRef<{payload: string; id: string} | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setReady(true); }, []);

  async function loadReports(nextPage: number) {
    const {data, error} = await getFulfillmentClient().rpc('admin_group_buy_formal_payment_queue_v3', {
      p_filter: filter, p_offset: nextPage*pageSize,
    });
    if (error) throw error;
    setPage(nextPage);
    setReports(data ?? []);
  }

  async function load(nextPage: number) {
    if (active.current) return;
    active.current = true;
    setLoading(true);
    setReports(undefined);
    setSelected(null);
    setConfirmation('');
    setError('');
    try {
      await loadReports(nextPage);
    } catch {
      setError('無法讀取匯款回報，請確認團購核帳權限後重試。');
    } finally {
      active.current = false;
      setLoading(false);
    }
  }

  async function review(event: FormEvent<HTMLFormElement>, report: PaymentReport) {
    event.preventDefault();
    if (active.current || selected?.id !== report.report_id) return;
    const form = new FormData(event.currentTarget);
    const reference = String(form.get('reference') ?? '').trim();
    const note = String(form.get('note') ?? '').trim();
    const verified = selected.decision === 'verified';
    const args = {
      p_report: report.report_id, p_decision: selected.decision,
      p_bank_amount: verified ? Number(form.get('amount')) : null,
      p_bank_reference: verified ? reference : null,
      p_note: note || null,
      p_confirmed_bank_record: form.has('bank-confirmed'),
    };
    if (verified ? !reference || !args.p_confirmed_bank_record : !note) {
      setError(verified ? '請確認銀行入帳並填寫交易識別碼。' : '請填寫退回回報的原因。');
      return;
    }

    const payload = JSON.stringify(args);
    if (request.current?.payload !== payload) request.current = {payload, id: crypto.randomUUID()};
    active.current = true;
    setReviewing(true);
    setError('');
    setConfirmation('');
    try {
      const {error} = await getFulfillmentClient().rpc('admin_review_group_buy_formal_payment_preview_v2', {
        ...args, p_request: request.current.id,
      });
      if (error) throw error;
      request.current = null;
      setSelected(null);
      setReports(current => current?.filter(item => item.report_id !== report.report_id));
      setConfirmation(verified ? '已核對銀行入帳，訂單已記錄為已付款。' : '已退回匯款回報，未更改訂單付款狀態。');
      try {
        await loadReports(page);
      } catch {
        setConfirmation(verified ? '已登錄付款。請重新查詢回報清單。' : '已退回回報。請重新查詢回報清單。');
      }
    } catch (error) {
      const detail = error as {message?: string; code?: string};
      const messages: Record<string, string> = {
        group_buy_payment_amount_mismatch: '銀行入帳金額、訂單應付金額與買家回報金額須一致。',
        group_buy_payment_requires_exception_review: '此訂單須例外查核，無法確認付款。',
        group_buy_formal_payment_review_closed: '此回報未開放核帳操作。',
        group_buy_payment_already_reviewed: '此回報已核對，請重新查詢。',
        group_buy_payment_staff_required: '請確認團購核帳權限。',
      };
      setError(detail.code === '23505' ? '這筆銀行交易識別碼已使用。'
        : messages[detail.message ?? ''] ?? '核帳結果未確認。請保留原資料重試，或重新查詢。');
    } finally {
      active.current = false;
      setReviewing(false);
    }
  }

  const busy = loading || reviewing;
  return (
    <main className="institutionPage">
      <SiteHeader />
      <section className="portalSection"><div className="portalWrap">
        <h1>正式團購匯款回報</h1>
        <p><a className="textRoute" href="/admin/group-buy/review-v2">返回新制團購後台</a></p>
        <label htmlFor="formal-payment-filter">待處理類型</label>
        <select id="formal-payment-filter" value={filter} disabled={busy} onChange={event => {
          setFilter(event.target.value);
          setSelected(null);
          setConfirmation('');
          setReports(undefined);
          setError('');
        }}>
          <option value="all">全部待處理</option>
          <option value="pending">待核對</option>
          <option value="exception">待例外查核</option>
        </select>
        <button type="button" disabled={!ready || busy} onClick={() => void load(0)}>
          {loading ? '查詢中' : '查詢匯款回報'}
        </button>
        {(error || confirmation) && <p role="status">{error || confirmation}</p>}
        {reports?.length === 0 && <p>這一頁沒有符合條件的回報。</p>}
        {reports?.slice(0,pageSize).map(report => (
          <article className="portalCard" key={report.report_id} style={{overflowWrap:'anywhere'}}>
            <h2>{report.title}</h2>
            <p>{report.review_state==='exception' ? '待例外查核' : '待核對'}</p>
            <dl>
              <dt>訂單編號</dt><dd>{report.order_id}</dd>
              <dt>應付金額（含運費）</dt><dd>{currency.format(report.expected_amount)}</dd>
              <dt>買家回報金額</dt><dd>{currency.format(report.reported_amount)}</dd>
              <dt>回報匯款時間</dt><dd>{time.format(new Date(report.transferred_at))}</dd>
              <dt>匯款帳號後五碼</dt><dd>{report.account_suffix ?? '未提供'}</dd>
              <dt>訂單保留截止</dt><dd>{time.format(new Date(report.expires_at))}</dd>
            </dl>
            {report.review_enabled && <>
              {report.review_state === 'pending' && <button type="button" disabled={busy}
                onClick={() => setSelected({id: report.report_id, decision: 'verified'})}>核對銀行入帳</button>}
              <button type="button" disabled={busy}
                onClick={() => setSelected({id: report.report_id, decision: 'rejected'})}>退回回報</button>
              {selected?.id === report.report_id && (
                <form key={selected.decision} className="partnerComposerGrid" onSubmit={event => void review(event, report)}>
                  {selected.decision === 'verified' && <>
                    <label>銀行實收金額<input name="amount" type="number" min="0.01" step="0.01" required disabled={busy}/></label>
                    <label>銀行交易識別碼<input name="reference" required maxLength={200} disabled={busy}/></label>
                    <label><input name="bank-confirmed" type="checkbox" required disabled={busy}/>已比對銀行實際入帳</label>
                  </>}
                  <label>{selected.decision === 'verified' ? '核對備註（選填）' : '退回原因'}
                    <textarea name="note" required={selected.decision === 'rejected'} maxLength={1000} disabled={busy}/>
                  </label>
                  <button disabled={busy}>{selected.decision === 'verified' ? '確認已付款' : '確認退回回報'}</button>
                </form>
              )}
            </>}
          </article>
        ))}
        {reports && (page>0 || reports.length>pageSize) && (
          <nav aria-label="匯款回報分頁">
            <button type="button" disabled={busy || page===0} onClick={() => void load(page-1)}>上一頁</button>
            <span>第 {page+1} 頁</span>
            <button type="button" disabled={busy || reports.length<=pageSize} onClick={() => void load(page+1)}>下一頁</button>
          </nav>
        )}
      </div></section>
    </main>
  );
}
