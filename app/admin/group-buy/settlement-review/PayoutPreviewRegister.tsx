'use client';

import {useRef,useState,type FormEvent} from 'react';
import {csvCell} from '../../../../lib/spreadsheet-csv.mjs';
import SnapshotBreakdown from './SnapshotBreakdown';
import {getFulfillmentClient} from '../../../../lib/reward-fulfillment-api';

type Receipt = {
  proposal_id:string;snapshot_id:string;title:string;confirmed_at:string;amount:number;reference:string|null;
  captured_at:string;product_net:number;shipping_balance:number;
};
type Totals = {count:number;positive:number;zero:number;amount:number};
type Filters = {kind:string;lookup:string;from:string;through:string};
const pageSize = 25;
const currency = new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD',maximumFractionDigits:2});
const dateTime = new Intl.DateTimeFormat('zh-TW',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Taipei'});

export default function PayoutPreviewRegister({disabled}: {disabled:boolean}) {
  const running = useRef(false);
  const [page,setPage] = useState<{rows:Receipt[];offset:number;filters:Filters;totals:Totals}|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');

  async function load(offset:number,filters:Filters) {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_payout_preview_register_v6',{
        p_offset:offset,p_kind:filters.kind,p_lookup:filters.lookup,p_from:filters.from || null,p_through:filters.through || null,
      });
      if (error || !data) throw error ?? new Error('Missing payout register results');
      setPage({...data,offset,filters});
    } catch (error) {
      setPage(null);
      setError((error as {message?:string})?.message === 'group_buy_payout_register_invalid_dates'
        ? '開始日期不得晚於結束日期。' : '無法讀取撥款驗收清單，請確認結算權限後重試。');
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  function search(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void load(0,{kind:String(fields.get('kind')),lookup:String(fields.get('lookup')).trim(),from:String(fields.get('from')),through:String(fields.get('through'))});
  }

  function downloadReceipts(receipts:Pick<Receipt,'title'|'proposal_id'|'snapshot_id'|'confirmed_at'|'amount'|'reference'>[],filename:string) {
    const rows = [
      ['檔次名稱','檔次編號','快照編號','確認時間（ISO 8601）','驗收方式','幣別','測試商品撥款金額','測試交易識別碼'],
      ...receipts.map(receipt => [
        receipt.title,receipt.proposal_id,receipt.snapshot_id,receipt.confirmed_at,
        receipt.amount === 0 ? '商品零額，無銀行交易' : '測試撥款','TWD',receipt.amount,receipt.reference,
      ]),
    ];
    const csv = '\uFEFF' + rows.map(row => row.map(value =>
      typeof value === 'number' ? String(value) : csvCell(value)
    ).join(',')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
  }

  function downloadPage() {
    if (!page?.rows.length || disabled || busy) return;
    downloadReceipts(page.rows.slice(0,pageSize),`group-buy-payout-preview-register-page-${page.offset/pageSize+1}.csv`);
  }

  async function downloadAll() {
    if (!page?.totals.count || disabled || running.current) return;
    const {filters} = page;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const {data,error} = await getFulfillmentClient().rpc('admin_group_buy_payout_preview_export_v2',{
        p_kind:filters.kind,p_lookup:filters.lookup,p_from:filters.from || null,p_through:filters.through || null,
      });
      if (error) throw error;
      if (data?.length) downloadReceipts(data,'group-buy-payout-preview-register-filtered.csv');
      else setError('目前沒有符合條件的紀錄，請重新查詢。');
    } catch {
      setError('無法匯出符合條件的撥款驗收紀錄。');
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  return <section aria-label="團購撥款驗收清單" aria-busy={busy}>
    <h2>團購撥款驗收清單</h2>
    <form className="partnerComposerGrid" onSubmit={search}>
      <div><label htmlFor="payout-register-kind">驗收類型</label>
      <select id="payout-register-kind" name="kind" defaultValue="all" disabled={disabled || busy}>
        <option value="all">全部</option><option value="positive">正額測試撥款</option><option value="zero">零額結案</option>
      </select></div>
      <label>快照編號或測試交易識別碼<input name="lookup" maxLength={69} disabled={disabled || busy} /></label>
      <label>確認起日（台灣時間）<input name="from" type="date" disabled={disabled || busy} /></label>
      <label>確認迄日（台灣時間）<input name="through" type="date" disabled={disabled || busy} /></label>
      <button disabled={disabled || busy}>查詢已確認撥款驗收</button>
    </form>
    {!!page?.rows.length && <button type="button" disabled={disabled || busy} onClick={downloadPage}>
      下載此頁撥款驗收清單 CSV
    </button>}
    {!!page?.totals.count && <button type="button" disabled={disabled || busy} onClick={() => void downloadAll()}>
      下載全部符合條件的撥款驗收 CSV
    </button>}
    {page && <dl aria-label="符合條件的撥款驗收合計">
      <dt>符合條件總筆數</dt><dd>{page.totals.count}</dd>
      <dt>正額測試撥款筆數</dt><dd>{page.totals.positive}</dd>
      <dt>零額結案筆數</dt><dd>{page.totals.zero}</dd>
      <dt>測試商品撥款總額</dt><dd>{currency.format(page.totals.amount)}</dd>
    </dl>}
    {error && <p role="status">{error}</p>}
    {page && (page.rows.length ? <ol>{page.rows.slice(0,pageSize).map(receipt => <li key={receipt.snapshot_id}>
      <h3>{receipt.title}</h3>
      <dl>
        <dt>快照編號</dt><dd style={{overflowWrap:'anywhere'}}>{receipt.snapshot_id}</dd>
        <dt>驗收時間（台灣時間）</dt>
        <dd><time dateTime={receipt.confirmed_at}>{dateTime.format(new Date(receipt.confirmed_at))}</time></dd>
        <dt>測試商品撥款金額</dt><dd>{currency.format(receipt.amount)}</dd>
        {receipt.reference
          ? <><dt>測試交易識別碼</dt><dd style={{overflowWrap:'anywhere'}}>{receipt.reference}</dd></>
          : <><dt>結案方式</dt><dd>商品零額，無銀行交易</dd></>}
      </dl>
      <details>
        <summary>查看已驗收快照</summary>
        <dl>
          <dt>原快照商品淨額</dt><dd>{currency.format(receipt.product_net)}</dd>
          <dt>原快照運費餘額</dt><dd>{currency.format(receipt.shipping_balance)}</dd>
          <dt>快照保存時間（台灣時間）</dt>
          <dd><time dateTime={receipt.captured_at}>{dateTime.format(new Date(receipt.captured_at))}</time></dd>
        </dl>
        <SnapshotBreakdown proposalId={receipt.proposal_id} snapshot={{
          id:receipt.snapshot_id,captured_at:receipt.captured_at,product_net:receipt.product_net,shipping_balance:receipt.shipping_balance,
        }} />
      </details>
    </li>)}</ol> : <p>此頁沒有已確認的撥款驗收紀錄。</p>)}
    {!!page?.offset && <button type="button" disabled={disabled || busy} onClick={() => void load(page.offset-pageSize,page.filters)}>上一頁撥款驗收</button>}
    {page && page.rows.length>pageSize && <button type="button" disabled={disabled || busy}
      onClick={() => void load(page.offset+pageSize,page.filters)}>下一頁撥款驗收</button>}
  </section>;
}
