'use client';

import { useEffect, useImperativeHandle, useRef, useState, type FormEvent, type Ref } from 'react';
import ProductBatchStockAudit from './ProductBatchStockAudit';
import { downloadCsv } from '../../../lib/download-csv';
import { getFulfillmentClient } from '../../../lib/reward-fulfillment-api';

type ProductPeriod = { period_year: number; period_quarter: number | null };

function formatPeriod({period_year, period_quarter}: ProductPeriod) {
  return `${period_year} 年${period_quarter ? `第 ${period_quarter} 季` : '度'}`;
}

type Workspace = {
  plans: (ProductPeriod & { id: string; title: string; enterprise_name: string; committed_quantity: number;
    approved_points: number; received_quantity: number })[];
  receipts: (ProductPeriod & { id: string; title: string; enterprise_name: string; quantity: number; available_quantity: number; reference_note: string | null; physical_batch_label: string | null;
    physical_expires_on: string | null; verified_at: string; catalog_draft_id: string | null; expired: boolean })[];
};

const emptyFilters = {from: '', through: '', expiry: '', catalog: '', catalogId: ''};
type ReceiptPage = {
  receipts: Workspace['receipts'];
  has_more: boolean;
  totals?: {count: number; received: number; available: number};
};
const pageSize = 20;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const verifiedDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});

const errors: Record<string, string> = {
  invalid_product_intake_dates: '請確認驗收日期起日早於或等於迄日。',
  admin_required: '需要協會管理員權限。',
  invalid_product_intake: '請填寫實際驗收數量、批次與驗收紀錄。',
  product_batch_not_eligible: '此批次目前無法連結草稿，請確認商品資格、效期與庫存。',
  product_batch_expired: '此批商品已過有效日期。',
  product_plan_not_eligible: '此商品承諾已不符合驗收條件，請重新讀取清單。',
  product_intake_request_mismatch: '請求與既有驗收紀錄不符，請核對最近批次。',
};

export type ProductIntakeHandle = {
  traceCatalog: (catalogId: string) => void;
  traceReceipt: (receiptId: string, orderId: string) => void;
};

export default function ProductIntake({ref, onPreview, onOrder}: {
  ref?: Ref<ProductIntakeHandle>;
  onPreview: (catalogId: string) => void;
  onOrder: (orderId: string) => void;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [planId, setPlanId] = useState('');
  const [receiptPage, setReceiptPage] = useState<ReceiptPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [lookup, setLookup] = useState('');
  const [receiptId, setReceiptId] = useState('');
  const [sourceOrderId, setSourceOrderId] = useState('');
  const [sourceVisit, setSourceVisit] = useState(0);
  const [filters, setFilters] = useState(emptyFilters);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const plan = workspace?.plans.find(item => item.id === planId);

  async function loadReceipts(selectedPlan: string, nextOffset: number, exactReceipt = receiptId, criteria = filters) {
    const {data, error} = await getFulfillmentClient().rpc('admin_product_intake_receipt_page_v6', {
      p_plan: exactReceipt ? null : selectedPlan || null, p_offset: nextOffset, p_receipt: exactReceipt || null,
      p_from: exactReceipt ? null : criteria.from || null,
      p_through: exactReceipt ? null : criteria.through || null,
      p_expired: exactReceipt || !criteria.expiry ? null : criteria.expiry === 'expired',
      p_linked: exactReceipt || !criteria.catalog ? null : criteria.catalog === 'linked',
      p_reward: exactReceipt ? null : criteria.catalogId || null,
    });
    if (error) throw error;
    setReceiptPage(data as unknown as ReceiptPage);
    setOffset(nextOffset);
  }

  async function readWorkspace() {
    const { data, error } = await getFulfillmentClient().rpc('admin_product_intake_workspace_v2');
    if (error) throw error;
    return data as unknown as Workspace;
  }

  async function load() {
    const current = await readWorkspace();
    setWorkspace(current);
    const selectedPlan = current.plans.some(item => item.id === planId) ? planId : '';
    setPlanId(selectedPlan);
    setReceiptPage(null);
    await loadReceipts(selectedPlan, 0);
  }

  async function run(action: () => Promise<void>, fallback: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      const message = (error as { message?: string })?.message ?? '';
      setNotice(errors[message] ?? fallback);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const heading = useRef<HTMLHeadingElement>(null);
  useImperativeHandle(ref, () => ({
    traceReceipt(exactReceipt, orderId) {
      heading.current?.focus();
      if (running.current) {
        setNotice('驗收批次正在讀取，完成後請再試一次。');
        return;
      }
      lookupReceipt(exactReceipt, orderId);
    },
    traceCatalog(catalogId) {
      heading.current?.focus();
      if (running.current) {
        setNotice('驗收批次正在讀取，完成後請再試一次。');
        return;
      }
      const criteria = {...emptyFilters, catalogId};
      void run(async () => {
        setNotice('');
        const current = workspace ?? await readWorkspace();
        await loadReceipts('', 0, '', criteria);
        setWorkspace(current);
        setPlanId('');
        setLookup('');
        setReceiptId('');
        setSourceOrderId('');
        setFilters(criteria);
      }, '無法讀取此目錄草稿的驗收批次，請重試。');
    },
  }));

  function selectPlan(selectedPlan: string) {
    void run(async () => {
      setPlanId(selectedPlan);
      setNotice('');
      setReceiptPage(null);
      setLookup('');
      setReceiptId('');
      setSourceOrderId('');
      await loadReceipts(selectedPlan, 0, '');
    }, '無法讀取此商品的批次，請重新讀取。');
  }

  function findReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const exactReceipt = lookup.trim();
    if (!uuidPattern.test(exactReceipt)) {
      setNotice('請輸入完整的驗收批次編號。');
      return;
    }
    lookupReceipt(exactReceipt);
  }

  function lookupReceipt(exactReceipt: string, orderId = '') {
    void run(async () => {
      setNotice('');
      const current = workspace ?? await readWorkspace();
      await loadReceipts(planId, 0, exactReceipt);
      setWorkspace(current);
      setLookup(exactReceipt);
      setReceiptId(exactReceipt);
      setSourceOrderId(orderId);
      if (orderId) setSourceVisit(visit => visit + 1);
    }, '無法查詢驗收批次，請重試。');
  }

  function clearReceiptLookup() {
    void run(async () => {
      setNotice('');
      await loadReceipts(planId, 0, '');
      setLookup('');
      setReceiptId('');
      setSourceOrderId('');
    }, '無法讀取驗收批次清單，請重試。');
  }

  function applyReceiptFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const criteria = {
      from: String(fields.get('verifiedFrom') ?? ''),
      through: String(fields.get('verifiedThrough') ?? ''),
      expiry: String(fields.get('expiry') ?? ''),
      catalog: String(fields.get('catalog') ?? ''),
      catalogId: String(fields.get('catalogId') ?? '').trim().toLowerCase(),
    };
    if (criteria.from && criteria.through && criteria.from > criteria.through) {
      setNotice(errors.invalid_product_intake_dates);
      return;
    }
    if (criteria.catalogId && !uuidPattern.test(criteria.catalogId)) {
      setNotice('請輸入完整的目錄草稿編號。');
      return;
    }
    updateReceiptFilters(criteria);
  }

  function updateReceiptFilters(criteria: typeof emptyFilters) {
    void run(async () => {
      setNotice('');
      await loadReceipts(planId, 0, '', criteria);
      setFilters(criteria);
    }, '無法讀取符合條件的驗收批次，請重試。');
  }

  function changePage(nextOffset: number) {
    void run(async () => {
      setNotice('');
      await loadReceipts(planId, nextOffset);
    }, '無法讀取這一頁，請重試。');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const args = {
      p_plan: plan.id,
      p_quantity: Number(fields.get('quantity')),
      p_batch: String(fields.get('batch') ?? '').trim(),
      p_expires_on: String(fields.get('expires') ?? '') || null,
      p_note: String(fields.get('note') ?? '').trim(),
    };
    void run(async () => {
      const payload = JSON.stringify(args);
      if (request.current?.payload !== payload) request.current = { payload, id: crypto.randomUUID() };
      const { error } = await getFulfillmentClient().rpc('admin_verify_product_intake_v2', {
        ...args, p_operation: request.current.id,
      });
      if (error) throw error;
      request.current = null;
      form.reset();
      try {
        await load();
        setNotice(`已驗收並入庫 ${args.p_quantity} 份商品。`);
      } catch {
        setNotice('已驗收入庫。清單更新失敗，請重新讀取。');
      }
    }, '入庫結果尚未確認。保留原欄位重送會沿用同一筆請求。');
  }

  function linkBatch(receiptId: string) {
    void run(async () => {
      const { error } = await getFulfillmentClient().rpc('admin_link_product_batch_v2', {p_receipt:receiptId});
      if (error) throw error;
      try {
        await load();
        setNotice('已連結至兌換目錄草稿。');
      } catch {
        setNotice('已連結草稿。清單更新失敗，請重新讀取。');
      }
    }, '連結結果尚未確認，請重試或重新讀取清單。');
  }

  const receiptRows = receiptPage?.receipts ?? [];
  const receiptTotals = receiptRows.reduce((totals, receipt) => ({
    received: totals.received + receipt.quantity,
    available: totals.available + receipt.available_quantity,
  }), {received: 0, available: 0});

  function downloadReceipts(rows: Workspace['receipts'], filename: string) {
    if (rows.length === 0) return;
    downloadCsv([
      ['驗收批次編號','企業','商品名稱','承諾期別','批次標記','驗收日期（台北時間）',
        '驗收數量','未分配數量','批次效期','是否已過期','目錄草稿編號'],
      ...rows.map(receipt => [
        receipt.id,receipt.enterprise_name,receipt.title,formatPeriod(receipt),receipt.physical_batch_label ?? '',
        verifiedDate.format(new Date(receipt.verified_at)),receipt.quantity,receipt.available_quantity,
        receipt.physical_expires_on ?? '',receipt.expired ? '是' : '否',receipt.catalog_draft_id ?? '',
      ]),
    ], filename);
  }

  function exportFilteredReceipts() {
    void run(async () => {
      setNotice('');
      const {data, error} = await getFulfillmentClient().rpc('admin_product_intake_receipt_export_v4', {
        p_plan: planId || null, p_from: filters.from || null, p_through: filters.through || null,
        p_expired: filters.expiry ? filters.expiry === 'expired' : null,
        p_linked: filters.catalog ? filters.catalog === 'linked' : null,
        p_reward: filters.catalogId || null,
      });
      if (error) throw error;
      const rows = data as unknown as Workspace['receipts'];
      if (rows.length === 0) {
        setNotice('目前沒有符合條件的批次可匯出。');
        return;
      }
      downloadReceipts(rows, `product-intake-${planId || 'all'}-filtered.csv`);
    }, '無法匯出完整驗收批次，請重試。');
  }

  return <section className="panel" aria-labelledby="enterprise-product-intake" style={{overflowWrap: 'anywhere'}}>
    <h2 ref={heading} id="enterprise-product-intake" tabIndex={-1}>企業商品實體驗收入庫</h2>
    <p>只登錄實際合格的數量，並記下批次、效期及檢查結果。入庫後保留在內部庫存。</p>
    <button type="button" disabled={!ready || busy} onClick={() => void run(async () => {
      await load();
      setNotice('');
    }, '無法讀取商品承諾與驗收批次，請重試。')}>讀取商品承諾及批次</button>
    {workspace?.plans.length === 0 && <p>目前沒有可驗收的商品承諾。</p>}
    {!!workspace?.plans.length && <label><span id="product-intake-plan-label">商品承諾</span><select aria-labelledby="product-intake-plan-label" value={planId} disabled={busy} onChange={event => selectPlan(event.target.value)}>
      <option value="">全部批次／請選擇驗收承諾</option>
      {workspace.plans.map(item => <option key={item.id} value={item.id}>{item.enterprise_name}｜{item.title}｜{formatPeriod(item)}</option>)}
    </select></label>}
    {plan && <>
      <p>承諾 {plan.committed_quantity} 份｜已驗收 {plan.received_quantity} 份｜每份核定 {plan.approved_points} 點</p>
      <form key={plan.id} className="partnerComposerGrid" onSubmit={submit}>
        <label>合格入庫數量<input name="quantity" type="number" min="1" max="2147483647" required disabled={busy}/></label>
        <label>批次識別<input name="batch" maxLength={180} required disabled={busy}/></label>
        <label>有效日期（選填）<input name="expires" type="date" disabled={busy}/></label>
        <label>驗收紀錄<textarea name="note" maxLength={2000} required disabled={busy}
          placeholder="記錄規格核對、包裝狀況與排除的瑕疵數量"/></label>
        <button disabled={busy}>確認驗收入庫</button>
      </form>
    </>}
    {workspace && <form className="partnerComposerGrid" onSubmit={findReceipt}>
      <label>驗收批次編號<input type="search" value={lookup} disabled={busy}
        onChange={event => setLookup(event.target.value)} /></label>
      <button type="submit" disabled={busy || !lookup.trim()}>查詢驗收批次</button>
      <button type="button" disabled={busy || (!lookup && !receiptId)} onClick={clearReceiptLookup}>清除批次查詢</button>
    </form>}
    {workspace && !receiptId && <form key={JSON.stringify(filters)} className="partnerComposerGrid" onSubmit={applyReceiptFilters}>
      <label>驗收日期起日（台北時間）<input name="verifiedFrom" type="date" defaultValue={filters.from} disabled={busy} /></label>
      <label>驗收日期迄日（台北時間）<input name="verifiedThrough" type="date" defaultValue={filters.through} disabled={busy} /></label>
      <label htmlFor="product-intake-expiry">批次有效狀態</label>
      <select id="product-intake-expiry" name="expiry" defaultValue={filters.expiry} disabled={busy}>
        <option value="">所有狀態</option>
        <option value="current">未逾有效日期</option>
        <option value="expired">已過期</option>
      </select>
      <label htmlFor="product-intake-catalog-status">目錄連結狀態</label>
      <select id="product-intake-catalog-status" name="catalog" defaultValue={filters.catalog} disabled={busy}>
        <option value="">所有連結狀態</option>
        <option value="linked">已連結目錄</option>
        <option value="unlinked">尚未連結目錄</option>
      </select>
      <label>目錄草稿編號<input name="catalogId" type="search" defaultValue={filters.catalogId} disabled={busy} /></label>
      <button type="submit" disabled={busy}>套用驗收批次篩選</button>
      <button type="button" disabled={busy} onClick={event => {
        event.currentTarget.form?.reset();
        updateReceiptFilters(emptyFilters);
      }}>清除驗收批次篩選</button>
    </form>}
    {receiptPage && <>
      <h3>{receiptId ? '批次編號查詢結果' : plan ? '此承諾的驗收批次' : '全部驗收批次'}</h3>
      {!receiptId && receiptPage.totals && <p aria-live="polite">符合條件共 {receiptPage.totals.count} 批
        {' · '}驗收 {receiptPage.totals.received} 份 · 未分配 {receiptPage.totals.available} 份
      </p>}
      {receiptPage.receipts.length === 0 && <p>{receiptId ? '找不到此驗收批次。' : '這一頁沒有驗收批次。'}</p>}
      {receiptRows.length > 0 && <>
        <p aria-live="polite">{receiptId ? '查詢結果' : '本頁'} {receiptRows.length} 批
          {' · '}驗收 {receiptTotals.received} 份 · 未分配 {receiptTotals.available} 份
        </p>
        <button type="button" disabled={busy} onClick={() => downloadReceipts(receiptRows,
          receiptId ? `product-intake-receipt-${receiptId.toLowerCase()}.csv`
            : `product-intake-${planId || 'all'}-page-${offset / pageSize + 1}.csv`)}>
          {receiptId ? '下載查詢結果 CSV' : '下載本頁驗收批次 CSV'}
        </button>
      </>}
      {!receiptId && !!receiptPage.totals?.count &&
        <button type="button" disabled={busy} onClick={exportFilteredReceipts}>下載全部符合條件的驗收批次 CSV</button>}
      <ul>{receiptRows.map(receipt => <li key={receipt.id}>
        {receipt.enterprise_name}｜{receipt.title}｜{formatPeriod(receipt)}｜{receipt.physical_batch_label ?? '批次未標記'}｜驗收 {receipt.quantity} 份｜未分配 {receipt.available_quantity} 份
        {receipt.physical_expires_on && `｜效期 ${receipt.physical_expires_on}`}
        {'｜'}{new Date(receipt.verified_at).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' })}
        {receipt.expired && <span>｜已過期</span>}
        <div>驗收批次編號 <code>{receipt.id}</code></div>
        <ProductBatchStockAudit key={sourceOrderId ? sourceVisit : 0} receiptId={receipt.id} initialOrderId={sourceOrderId} onOrder={onOrder} />
        {receipt.reference_note && <details>
          <summary>查看驗收紀錄</summary>
          <p style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>{receipt.reference_note}</p>
        </details>}
        {receipt.catalog_draft_id ? <div>已連結目錄草稿 <code>{receipt.catalog_draft_id}</code>
          <button type="button" disabled={busy} onClick={() => { if (receipt.catalog_draft_id) onPreview(receipt.catalog_draft_id); }}>查閱此草稿的可兌換庫存</button>
        </div> : !receipt.expired &&
          <button type="button" disabled={busy} onClick={() => linkBatch(receipt.id)}>連結至目錄草稿</button>}

      </li>)}</ul>
      {!receiptId && <>
      <button type="button" disabled={busy || offset === 0} onClick={() => changePage(offset - pageSize)}>上一頁</button>
      <button type="button" disabled={busy || !receiptPage.has_more} onClick={() => changePage(offset + pageSize)}>下一頁</button>
      </>}
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
