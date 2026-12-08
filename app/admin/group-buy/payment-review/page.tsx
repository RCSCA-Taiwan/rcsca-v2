'use client';

import {useEffect, useState} from 'react';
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
  const [error, setError] = useState('');

  useEffect(() => { setReady(true); }, []);

  async function load(nextPage: number) {
    if (loading) return;
    setLoading(true);
    setReports(undefined);
    setError('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('admin_group_buy_formal_payment_queue_v2', {
        p_filter:filter,p_offset:nextPage*pageSize,
      });
      if (error) throw error;
      setPage(nextPage);
      setReports(data ?? []);
    } catch {
      setError('無法讀取匯款回報，請確認團購核帳權限後重試。');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="institutionPage">
      <SiteHeader />
      <section className="portalSection"><div className="portalWrap">
        <h1>正式團購匯款回報</h1>
        <p><a className="textRoute" href="/admin/group-buy/review-v2">返回新制團購後台</a></p>
        <label htmlFor="formal-payment-filter">待處理類型</label>
        <select id="formal-payment-filter" value={filter} disabled={loading} onChange={event => {
          setFilter(event.target.value);
          setReports(undefined);
          setError('');
        }}>
          <option value="all">全部待處理</option>
          <option value="pending">待核對</option>
          <option value="exception">待例外查核</option>
        </select>
        <button type="button" disabled={!ready || loading} onClick={() => void load(0)}>
          {loading ? '查詢中' : '查詢匯款回報'}
        </button>
        {error && <p role="status">{error}</p>}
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
          </article>
        ))}
        {reports && (page>0 || reports.length>pageSize) && (
          <nav aria-label="匯款回報分頁">
            <button type="button" disabled={page===0} onClick={() => void load(page-1)}>上一頁</button>
            <span>第 {page+1} 頁</span>
            <button type="button" disabled={reports.length<=pageSize} onClick={() => void load(page+1)}>下一頁</button>
          </nav>
        )}
      </div></section>
    </main>
  );
}
