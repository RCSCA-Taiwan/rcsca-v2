'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { taiwanDate } from '../../../lib/membership';
import { csvCell } from '../../../lib/spreadsheet-csv.mjs';
import { flushSync } from 'react-dom';
import { prepareCommunityImage } from '../../../lib/community-images';
import ServiceSharePhotos from '../../components/ServiceSharePhotos';
import { getFulfillmentClient, type ProductIntakeBatch } from '../../../lib/reward-fulfillment-api';

type ProductEvidence = {
  reference_value_twd: number | null;
  reference_value_evidence: string | null;
  product_evidence: string | null;
  supplement_text: string | null;
};

type Workspace = {
  enterprises: { id: string; name: string; can_submit: boolean }[];
  plans: { id: string; enterprise_id: string; resource_type: 'product' | 'service'; title: string; period_year: number;
    period_quarter: number | null; committed_quantity: number; status: string;
    approved_points: number | null; points_review_note: string | null; supplement_request_id: string | null;
    product_details?: ProductEvidence | null;
    received_quantity?: number | null;
    renewal_source?: { id?: string; period_year: number; period_quarter: number | null } | null }[];
};

type PhotoUploads = { files: File[]; paths: string[] };

const renewalErrors: Record<string, string> = {
  invalid_product_share_renewal: '請核對年度、季度、數量及市價佐證。',
  product_share_renewal_period_not_later: '新承諾週期須在原週期結束後開始。',
  product_share_renewal_source_not_approved: '原承諾尚未核准，請重新讀取共享承諾。',
  product_share_renewal_already_submitted: '這筆商品承諾已有相同期別的提案。',
  product_share_renewal_request_mismatch: '送審資料已變更，請重新讀取後再確認。',
};

const statuses: Record<string, string> = {
  needs_info: '待補件', proposed: '待審核', accepted: '已核准，待驗收', completed: '已完成', withdrawn: '已退回或撤回',
};

function SubmittedProductEvidence({details, label}: {details: ProductEvidence; label: string}) {
  return (
    <details>
      <summary>{label}</summary>
      {details.reference_value_twd !== null && <p>參考市價 NT$ {details.reference_value_twd.toLocaleString('zh-TW')}</p>}
      {details.reference_value_evidence && <p style={{whiteSpace:'pre-wrap'}}>市價佐證：{details.reference_value_evidence}</p>}
      {details.product_evidence && <p style={{whiteSpace:'pre-wrap'}}>其他商品佐證：{details.product_evidence}</p>}
      {details.supplement_text && <p style={{whiteSpace:'pre-wrap'}}>最近一次補件：{details.supplement_text}</p>}
      {Object.values(details).every(value => value === null || value === '') && <p>此承諾沒有已送出的商品佐證。</p>}
    </details>
  );
}

function downloadCsv(rows: (string | number)[][], filename: string) {
  const csv = '\uFEFF' + rows.map(row => row.map(value => csvCell(value)).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url),1000);
}

function ProductIntakeBatches({plan}: {
  plan: Pick<Workspace['plans'][number], 'id' | 'title' | 'period_year' | 'period_quarter'>;
}) {
  const [batches, setBatches] = useState<ProductIntakeBatch[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const filterId = useId();
  const [batchLookup, setBatchLookup] = useState('');
  const [expiryFilter, setExpiryFilter] = useState('');
  const today = taiwanDate();
  const normalizedBatchLookup = batchLookup.trim().toLowerCase();
  const visibleBatches = (batches ?? []).filter(batch => {
    const expiry = batch.expires_on == null ? 'unrecorded' : batch.expires_on < today ? 'expired' : 'current';
    return (!normalizedBatchLookup || batch.batch_id === normalizedBatchLookup)
      && (!expiryFilter || expiry === expiryFilter);
  });
  const running = useRef(false);

  async function load() {
    if (running.current) return;
    running.current = true;
    setLoading(true);
    setFailed(false);
    try {
      const {data, error} = await getFulfillmentClient().rpc('partner_product_intake_batch_audit_v2', {p_plan: plan.id});
      if (error) throw error;
      setBatches(data ?? []);
    } catch {
      setFailed(true);
    } finally {
      running.current = false;
      setLoading(false);
    }
  }

  function download() {
    if (!visibleBatches.length) return;
    const period = plan.period_quarter ? `${plan.period_year} 年第 ${plan.period_quarter} 季` : `${plan.period_year} 年度`;
    const rows = [
      ['商品名稱','承諾期別','驗收日期（台北時間）','合格入庫數量','驗收批次編號','批次效期'],
      ...visibleBatches.map(batch => [plan.title,period,batch.verified_on,batch.received_quantity,batch.batch_id,batch.expires_on ?? '']),
    ];
    downloadCsv(rows, `product-intake-${plan.id}.csv`);
  }

  return (
    <details onToggle={event => {
      if (event.currentTarget.open && batches === null && !failed) void load();
    }}>
      <summary>查看實體驗收批次</summary>
      {loading && <p role="status">讀取驗收批次中</p>}
      {failed && <p role="status">暫時無法讀取驗收批次。</p>}
      {(batches !== null || failed) && (
        <button type="button" disabled={loading} onClick={() => void load()}>
          {failed ? '重試讀取驗收批次' : '重新讀取驗收批次'}
        </button>
      )}
      {batches?.length === 0 && <p>目前沒有合格驗收批次。</p>}
      {!!batches?.length && <>
        <label htmlFor={`${filterId}-batch`}>查詢驗收批次編號</label>
        <input id={`${filterId}-batch`} type="search" value={batchLookup}
          onChange={event => setBatchLookup(event.target.value)} />
        <label htmlFor={`${filterId}-expiry`}>批次效期篩選</label>
        <select id={`${filterId}-expiry`} value={expiryFilter} onChange={event => setExpiryFilter(event.target.value)}>
          <option value="">所有批次效期</option>
          <option value="current">效期未過</option>
          <option value="expired">效期已過</option>
          <option value="unrecorded">未登錄效期</option>
        </select>
        <button type="button" disabled={!batchLookup && !expiryFilter} onClick={() => {
          setBatchLookup('');
          setExpiryFilter('');
        }}>清除批次篩選</button>
        {visibleBatches.length === 0 && <p role="status">沒有符合篩選條件的驗收批次。</p>}
      </>}
      {visibleBatches.length > 0 && <button type="button" onClick={download}>下載驗收批次 CSV</button>}
      {visibleBatches.length > 0 && <ul aria-label="實體驗收批次">
        {visibleBatches.map(batch => <li key={batch.batch_id}>
          <time dateTime={batch.verified_on}>{batch.verified_on}</time> · 合格入庫 {batch.received_quantity} 份
          {batch.expires_on && <> · 批次效期 <time dateTime={batch.expires_on}>{batch.expires_on}</time></>}
          {batch.expires_on && batch.expires_on < today && <> · 效期已過</>}
          <div>驗收批次編號 <code style={{overflowWrap:'anywhere'}}>{batch.batch_id}</code></div>
        </li>)}
      </ul>}
    </details>
  );
}

function intakeProgress(received: number | null | undefined, committed: number) {
  if (received == null) return null;
  if (received === 0) return 'pending';
  return received < committed ? 'partial' : 'fulfilled';
}

function ProductRenewalHistory({source, openPlan, busy}: {
  source: Pick<Workspace['plans'][number], 'id' | 'title'>;
  openPlan: (id: string) => void;
  busy: boolean;
}) {
  const [rows, setRows] = useState<Pick<Workspace['plans'][number], 'id' | 'period_year' | 'period_quarter' | 'status' | 'committed_quantity' | 'received_quantity'>[] | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [quarterFilter, setQuarterFilter] = useState('');
  const [intakeFilter, setIntakeFilter] = useState('');
  const filterId = useId();
  const years = [...new Set(rows?.map(row => row.period_year))].sort((a,b) => b-a);
  const visibleRows = rows?.filter(row =>
    (!statusFilter || row.status === statusFilter)
    && (!yearFilter || String(row.period_year) === yearFilter)
    && (!quarterFilter || String(row.period_quarter ?? 0) === quarterFilter)
    && (!intakeFilter || intakeProgress(row.received_quantity, row.committed_quantity) === intakeFilter)
  ) ?? [];
  const intakeTotals = visibleRows.reduce((totals, row) => {
    if (row.received_quantity == null) return totals;
    return {
      count: totals.count + 1,
      committed: totals.committed + row.committed_quantity,
      received: totals.received + row.received_quantity,
      remaining: totals.remaining + Math.max(0, row.committed_quantity - row.received_quantity),
    };
  }, {count: 0, committed: 0, received: 0, remaining: 0});
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const [exportingBatches, setExportingBatches] = useState(false);
  const [batchExportNotice, setBatchExportNotice] = useState('');
  const batchPlans = visibleRows.filter(row => (row.received_quantity ?? 0) > 0);

  async function exportBatches() {
    setExportingBatches(true);
    setBatchExportNotice('');
    try {
      const client = getFulfillmentClient();
      const records: (string | number)[][] = [
        ['原承諾編號','續期承諾編號','年度','季度','驗收日期（台北時間）','合格入庫數量','驗收批次編號','批次效期'],
      ];
      for (const plan of batchPlans) {
        const {data, error} = await client.rpc('partner_product_intake_batch_audit_v2', {p_plan: plan.id});
        if (error) throw error;
        const batches = data ?? [];
        if (batches.reduce((total, batch) => total + batch.received_quantity, 0) !== plan.received_quantity) {
          setBatchExportNotice('驗收批次與清單數量不符，請重新讀取續期歷程後再匯出。');
          return;
        }
        for (const batch of batches) {
          records.push([source.id,plan.id,plan.period_year,plan.period_quarter ?? '整年度',
            batch.verified_on,batch.received_quantity,batch.batch_id,batch.expires_on ?? '']);
        }
      }
      downloadCsv(records, `product-renewal-batches-${source.id}.csv`);
    } catch {
      setBatchExportNotice('暫時無法匯出續期驗收批次，請重試。');
    } finally {
      setExportingBatches(false);
    }
  }

  async function load() {
    setLoading(true);
    setFailed(false);
    try {
      const {data, error} = await getFulfillmentClient().rpc('partner_product_renewal_progress_v2', {p_source: source.id});
      if (error) throw error;
      setRows(data ?? []);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <details>
      <summary>查閱完整續期歷程</summary>
      <button type="button" disabled={loading || busy || exportingBatches} onClick={() => void load()}>
        {loading ? '讀取中' : '讀取續期歷程'}
      </button>
      {failed && <p role="status">暫時無法讀取續期歷程，請重試。</p>}
      {rows?.length === 0 && <p>目前沒有後續商品承諾。</p>}
      {!!rows?.length && <>
        <label htmlFor={filterId}>續期審核狀態</label>
        <select id={filterId} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
          <option value="">所有續期狀態</option>
          {Object.entries(statuses).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <label htmlFor={`${filterId}-year`}>續期年度</label>
        <select id={`${filterId}-year`} value={yearFilter} onChange={event => setYearFilter(event.target.value)}>
          <option value="">所有續期年度</option>
          {years.map(year => <option key={year} value={year}>{year} 年</option>)}
        </select>
        <label htmlFor={`${filterId}-quarter`}>續期週期</label>
        <select id={`${filterId}-quarter`} value={quarterFilter} onChange={event => setQuarterFilter(event.target.value)}>
          <option value="">所有續期週期</option>
          <option value="0">整年度</option>
          {[1,2,3,4].map(quarter => <option key={quarter} value={quarter}>第 {quarter} 季</option>)}
        </select>
        <label htmlFor={`${filterId}-intake`}>續期實體驗收進度</label>
        <select id={`${filterId}-intake`} value={intakeFilter} onChange={event => setIntakeFilter(event.target.value)}>
          <option value="">所有驗收進度</option>
          <option value="pending">待實體驗收</option>
          <option value="partial">部分驗收</option>
          <option value="fulfilled">已達承諾數量</option>
        </select>
        <button type="button" disabled={!statusFilter && !yearFilter && !quarterFilter && !intakeFilter} onClick={() => {
          setStatusFilter('');
          setYearFilter('');
          setQuarterFilter('');
          setIntakeFilter('');
        }}>清除續期篩選</button>
        {visibleRows.length === 0 && <p>沒有符合篩選條件的續期提案。</p>}
      </>}
      {intakeTotals.count > 0 && <p aria-live="polite">符合篩選的續期驗收 {intakeTotals.count} 筆
        {' · '}承諾 {intakeTotals.committed} 份 · 合格入庫 {intakeTotals.received} 份 · 尚差 {intakeTotals.remaining} 份
      </p>}
      {visibleRows.length > 0 && <button type="button" disabled={busy || loading} onClick={() => downloadCsv([
        ['原承諾編號','續期承諾編號','年度','季度','審核狀態','承諾數量','合格入庫數量','尚差數量'],
        ...visibleRows.map(row => [source.id,row.id,row.period_year,row.period_quarter ?? '整年度',
          statuses[row.status] ?? row.status,row.committed_quantity,row.received_quantity ?? '',
          row.received_quantity == null ? '' : Math.max(0, row.committed_quantity - row.received_quantity)]),
      ], `product-renewals-${source.id}.csv`)}>下載續期歷程 CSV</button>}
      {batchPlans.length > 0 && <button type="button" disabled={busy || loading || exportingBatches}
        onClick={() => void exportBatches()}>
        {exportingBatches ? '正在匯出續期驗收批次' : '下載篩選結果驗收批次 CSV'}
      </button>}
      {batchExportNotice && <p role="status">{batchExportNotice}</p>}
      {visibleRows.length > 0 && <ul aria-label="完整續期紀錄">
        {visibleRows.map(row => <li key={row.id}>
          <button type="button" disabled={busy || loading} onClick={() => openPlan(row.id)}>
            開啟 {row.period_year} 年{row.period_quarter ? `第 ${row.period_quarter} 季` : '度'}提案
          </button>
          {' · '}{statuses[row.status]}{' · '}承諾 {row.committed_quantity} 份
          {row.received_quantity != null && <> · 合格入庫 {row.received_quantity} 份</>}
          {!!row.received_quantity && (
            <ProductIntakeBatches key={row.received_quantity} plan={{...row, title: source.title}} />
          )}
        </li>)}
      </ul>}
    </details>
  );
}

export default function ServiceCommitments() {
  const filtersId = useId();
  const [newProduct, setNewProduct] = useState(false);
  const [planLookup, setPlanLookup] = useState('');
  const [nameFilter, setNameFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [intakeFilter, setIntakeFilter] = useState('');
  const [data, setData] = useState<Workspace | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const [notice, setNotice] = useState<ReactNode>('');
  const [renewalPlan, setRenewalPlan] = useState<string | null>(null);
  const [openRenewalDrafts, setOpenRenewalDrafts] = useState<Set<string>>(() => new Set());
  const running = useRef(false);
  const photoUploads = useRef<PhotoUploads>({ files: [], paths: [] });
  const supplementAwaitingReadback = useRef<{planId: string; requestId: string} | null>(null);
  const supplementRequests = useRef(new WeakMap<HTMLFormElement, { payload: string; id: string }>());
  const [supplementPhotoNames, setSupplementPhotoNames] = useState<Record<string, string[]>>({});
  const supplementUploads = useRef(new WeakMap<HTMLFormElement, PhotoUploads>());
  const productAwaitingReadback = useRef<string | null>(null);
  const renewalAwaitingReadback = useRef<string | null>(null);
  const renewalRequests = useRef(new Map<string, { payload: string; id: string }>());
  const request = useRef<{ payload: string; id: string } | null>(null);

  async function load() {
    const result = await getFulfillmentClient().rpc('partner_service_share_workspace_v2');
    if (result.error) throw result.error;
    const workspace = result.data as unknown as Workspace;
    setData(workspace);
    return workspace;
  }

  async function run(action: () => Promise<void>, fallback: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      const code = (error as { message?: string })?.message;
      setNotice(code === 'enterprise_editor_required'
        ? '須由已核准企業的管理員或編輯者送審。'
        : code === 'service_share_photo_limit' ? '同一筆承諾含首次送審及補件最多五張照片，請減少本次附圖。'
        : code === 'invalid_service_share_photos' ? '照片無法附加，請重新選擇照片。'
        : code === 'invalid_product_share_evidence' ? '其他商品佐證最多 2,000 字。'
        : code === 'product_share_evidence_mismatch' ? '補件已送出，請重新讀取承諾確認已送出的佐證。'
        : code === 'invalid_product_share_plan' ? '請核對商品介紹、規格、期別、數量與市價佐證。'
        : code === 'product_share_plan_request_mismatch' ? '這筆商品承諾已送出，請重新讀取確認。'
        : code === 'invalid_service_share_plan' ? '請核對服務說明、規格、期別、名額與市價佐證。'
        : (code && renewalErrors[code]) || fallback);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function uploadPhotos(client: ReturnType<typeof getFulfillmentClient>, uploads: PhotoUploads) {
    if (uploads.files.length > uploads.paths.length) {
      const { data, error } = await client.auth.getUser();
      if (error || !data.user) throw error ?? Error('login_required');
      for (const file of uploads.files.slice(uploads.paths.length)) {
        const prepared = await prepareCommunityImage(file);
        try {
          const path = `${data.user.id}/${crypto.randomUUID()}.jpg`;
          const upload = await client.storage.from('service-share-photos').upload(path,prepared.blob,{contentType:'image/jpeg'});
          if (upload.error) throw upload.error;
          uploads.paths.push(path);
        } finally {
          URL.revokeObjectURL(prepared.url);
        }
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const field = (key: string) => String(fields.get(key) ?? '').trim();
    const args = {
      p_enterprise: field('enterprise'), p_title: field('title'), p_description: field('description'),
      p_specification: field('specification'), p_year: Number(field('year')), p_quarter: Number(field('quarter')) || null,
      p_quantity: Number(field('quantity')), p_reference_value: Number(field('value')), p_reference_evidence: field('evidence'),
    };
    const files = fields.getAll('photos').filter((file): file is File => file instanceof File && !!file.name);
    if (files.length > 5) {
      setNotice('每筆承諾最多五張照片。');
      return;
    }
    void run(async () => {
      const client = getFulfillmentClient();
      await uploadPhotos(client, photoUploads.current);
      const argsWithPhotos = { ...args, p_photos: photoUploads.current.paths };
      const productEvidence = newProduct ? field('productEvidence') : '';
      const payload = JSON.stringify([newProduct, argsWithPhotos, productEvidence]);
      if (request.current?.payload !== payload) request.current = { payload, id: crypto.randomUUID() };
      const submission = {...argsWithPhotos, p_operation: request.current.id};
      const {data: planId, error} = newProduct
        ? await client.rpc('partner_submit_product_share_v2', {...submission, p_evidence: productEvidence})
        : await client.rpc('partner_submit_service_share_with_photos_v2', submission);
      if (error) throw error;
      request.current = null;
      photoUploads.current = { files: [], paths: [] };
      form.reset();
      if (newProduct) productAwaitingReadback.current = planId;
      try {
        const workspace = await load();
        if (newProduct && planId) showProductConfirmation(workspace, planId);
        else setNotice('服務承諾已送交協會審核。');
      } catch {
        setNotice(newProduct ? '商品承諾已送審。清單更新失敗，請重新讀取。' : '服務承諾已送審。清單更新失敗，請重新讀取。');
      }
    }, '送審結果尚未確認。保留原欄位重送會沿用同一筆請求。');
  }

  function resubmit(event: FormEvent<HTMLFormElement>, planId: string, requestId: string, product: boolean) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const content = String(fields.get('supplement') ?? '').trim();
    const evidence = String(fields.get('productEvidence') ?? '').trim();
    if (!content) {
      setNotice('請填寫補件內容。');
      return;
    }
    const uploads = supplementUploads.current.get(form) ?? {files: [], paths: []};
    if (uploads.files.length > 5) {
      setNotice('每筆承諾最多五張照片。');
      return;
    }
    void run(async () => {
      const client = getFulfillmentClient();
      await uploadPhotos(client, uploads);
      const args = { p_plan: planId, p_request: requestId, p_content: content, p_photos: uploads.paths };
      const payload = JSON.stringify({ ...args, evidence });
      const previous = supplementRequests.current.get(form);
      const operation = previous?.payload === payload ? previous : { payload, id: crypto.randomUUID() };
      supplementRequests.current.set(form, operation);
      const submission = { ...args, p_operation: operation.id };
      const { error } = product
        ? await client.rpc('partner_resubmit_product_share_v2', { ...submission, p_evidence: evidence })
        : await client.rpc('partner_resubmit_service_share_with_photos_v2', submission);
      if (error?.message === 'service_share_plan_changed') {
        setNotice('補件狀態已變更，請重新讀取承諾。');
        return;
      }
      if (error) throw error;
      supplementRequests.current.delete(form);
      supplementUploads.current.delete(form);
      setSupplementPhotoNames(current => ({...current, [requestId]: []}));
      form.reset();
      supplementAwaitingReadback.current = {planId, requestId};
      try {
        showSupplementConfirmation(await load(), planId, requestId);
      } catch {
        setNotice('補件已送出。清單更新失敗，請重新讀取。');
      }
    }, '補件結果尚未確認。保留原欄位重送會沿用同一筆請求。');
  }

  function showSupplementConfirmation(workspace: Workspace, planId: string, requestId: string) {
    const proposal = workspace.plans.find(plan => plan.id === planId);
    if (!proposal || (proposal.status === 'needs_info' && proposal.supplement_request_id === requestId)) {
      setNotice('補件已送出。清單尚未顯示更新，可重新讀取。');
      return;
    }
    supplementAwaitingReadback.current = null;
    setNotice(<>
      {proposal.status === 'proposed' ? '補件已送出，原承諾已回到待審核。'
        : `補件已送出。原承諾目前狀態：${statuses[proposal.status] ?? '請查看承諾'}。`}{' '}
      <a onClick={revealLinkedPlan} href={`#share-commitment-${planId}`}>查看本次補件的承諾</a>
    </>);
  }

  function showProductConfirmation(workspace: Workspace, planId: string) {
    const proposal = workspace.plans.find(plan => plan.id === planId && plan.resource_type === 'product');
    if (!proposal) {
      setNotice('商品承諾已送審。清單尚未顯示這筆提案，可重新讀取。');
      return;
    }
    productAwaitingReadback.current = null;
    setNotice(<>
      商品承諾已送交協會審核。{' '}
      <a onClick={revealLinkedPlan} href={`#share-commitment-${planId}`}>查看本次新增的商品承諾</a>
    </>);
  }

  function showRenewalConfirmation(workspace: Workspace, planId: string) {
    const proposal = workspace.plans.find(plan => plan.id === planId);
    if (!proposal) {
      renewalAwaitingReadback.current = planId;
      setNotice('新一期商品承諾已送審。清單尚未顯示這筆提案，可重新讀取。');
      return;
    }
    renewalAwaitingReadback.current = null;
    setNotice(<>
      新一期商品承諾已送交協會審核。{' '}
      {proposal.period_year} 年{proposal.period_quarter ? `第 ${proposal.period_quarter} 季` : '度'}
      {' · '}承諾 {proposal.committed_quantity} 份{' '}
      <a onClick={revealLinkedPlan} href={`#share-commitment-${planId}`}>查看本次送審提案</a>
    </>);
  }

  function renew(event: FormEvent<HTMLFormElement>, source: Workspace['plans'][number]) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const field = (key: string) => String(fields.get(key) ?? '').trim();
    const value = field('value');
    const evidence = field('referenceEvidence');
    if (Boolean(value) !== Boolean(evidence)) {
      setNotice('參考市價與市價佐證需一起填寫。');
      return;
    }
    const year = Number(field('year'));
    const quarter = Number(field('quarter')) || null;
    const startsAt = year * 4 + (quarter ?? 1);
    const sourceEndsAt = source.period_year * 4 + (source.period_quarter ?? 4);
    if (startsAt <= sourceEndsAt) {
      setNotice(renewalErrors.product_share_renewal_period_not_later);
      return;
    }
    const args = {
      p_source_plan: source.id, p_year: year, p_quarter: quarter,
      p_quantity: Number(field('quantity')), p_reference_value: value ? Number(value) : null,
      p_reference_evidence: evidence, p_evidence: field('productEvidence'),
    };
    const payload = JSON.stringify(args);
    const previous = renewalRequests.current.get(source.id);
    const existing = data?.plans.find(plan => plan.renewal_source?.id === source.id
      && plan.period_year === year && plan.period_quarter === quarter && plan.status !== 'withdrawn');
    if (existing && (existing.id !== previous?.id || previous.payload !== payload)) {
      setNotice(<>
        {renewalErrors.product_share_renewal_already_submitted}{' '}
        <a onClick={revealLinkedPlan} href={`#share-commitment-${existing.id}`}>查看已送出的同一期提案</a>
      </>);
      return;
    }
    void run(async () => {
      const operation = previous?.payload === payload ? previous : { payload, id: crypto.randomUUID() };
      renewalRequests.current.set(source.id, operation);
      const { error } = await getFulfillmentClient().rpc('partner_renew_product_share_v2', {
        ...args, p_operation: operation.id,
      });
      if (error) throw error;
      renewalRequests.current.delete(source.id);
      setRenewalPlan(null);
      setOpenRenewalDrafts(current => {
        const remaining = new Set(current);
        remaining.delete(source.id);
        return remaining;
      });
      try {
        const workspace = await load();
        showRenewalConfirmation(workspace, operation.id);
      } catch {
        renewalAwaitingReadback.current = operation.id;
        setNotice('新一期商品承諾已送審。清單更新失敗，請重新讀取。');
      }
    }, '送審結果尚未確認。保留原欄位重送會沿用同一筆請求。');
  }

  const companies = data?.enterprises.filter(company => company.can_submit) ?? [];
  const years = [...new Set(data?.plans.map(plan => plan.period_year))].sort((a,b) => b-a);
  const searchName = nameFilter.trim().toLocaleLowerCase('zh-TW');
  const visiblePlans = new Set(data?.plans.filter(plan => {
    if (searchName && !plan.title.toLocaleLowerCase('zh-TW').includes(searchName)) return false;
    if (yearFilter && String(plan.period_year) !== yearFilter) return false;
    if (statusFilter && plan.status !== statusFilter) return false;
    return !intakeFilter || intakeProgress(plan.received_quantity, plan.committed_quantity) === intakeFilter;
  }).map(plan => plan.id));

  const intakeReport = (data?.plans ?? []).flatMap(plan => {
    if (!visiblePlans.has(plan.id) || plan.received_quantity == null) return [];
    const company = data?.enterprises.find(enterprise => enterprise.id === plan.enterprise_id);
    return [{
      id: plan.id,
      company: company?.name ?? '',
      title: plan.title,
      period: plan.period_quarter ? `${plan.period_year} 年第 ${plan.period_quarter} 季` : `${plan.period_year} 年度`,
      committed: plan.committed_quantity,
      received: plan.received_quantity,
      remaining: Math.max(0, plan.committed_quantity - plan.received_quantity),
    }];
  });
  const intakeTotals = intakeReport.reduce((totals, row) => ({
    committed: totals.committed + row.committed,
    received: totals.received + row.received,
    remaining: totals.remaining + row.remaining,
  }), {committed: 0, received: 0, remaining: 0});

  function resetFilters() {
    setNameFilter('');
    setYearFilter('');
    setStatusFilter('');
    setIntakeFilter('');
  }

  function findCommitment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = planLookup.trim().toLowerCase();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
      setNotice('請輸入完整的承諾編號。');
      return;
    }
    void lookupCommitment(id, false);
  }

  function lookupCommitment(id: string, focusResult: boolean) {
    return run(async () => {
      const {data: result, error} = await getFulfillmentClient().rpc('partner_share_commitment_by_id_v2', {p_plan: id});
      if (error) throw error;
      if (!result) {
        setNotice('查無這筆企業共享承諾。');
        return;
      }
      const plan = result as Workspace['plans'][number];
      function storePlan() {
        setData(current => {
          if (!current) return current;
          if (current.plans.some(item => item.id === id)) {
            return {...current, plans: current.plans.map(item => item.id === id ? plan : item)};
          }
          return {...current, plans: [...current.plans, plan]};
        });
      }
      if (focusResult) {
        flushSync(() => {
          storePlan();
          resetFilters();
          setNotice('');
        });
        document.getElementById(`share-commitment-${id}`)?.focus();
      } else {
        storePlan();
        setNotice(<a href={`#share-commitment-${id}`} onClick={revealLinkedPlan}>查看查到的承諾</a>);
      }
    }, '暫時無法查詢承諾編號，請重試。');
  }

  function revealLinkedPlan(event: React.MouseEvent<HTMLAnchorElement>) {
    const id = event.currentTarget.hash.slice(1);
    if (document.getElementById(id)?.hidden) flushSync(resetFilters);
  }


  return <section className="panel" aria-labelledby="partner-share-plan-heading">
    <h2 id="partner-share-plan-heading">企業共享承諾</h2>
    <p>依季度或年度提交商品或服務承諾，或從已核准商品承諾提出新一期承諾，由協會審核。</p>
    <button type="button" disabled={!ready || busy} onClick={() => void run(async () => {
      const workspace = await load();
      const planId = renewalAwaitingReadback.current;
      const pendingSupplement = supplementAwaitingReadback.current;
      if (pendingSupplement) showSupplementConfirmation(workspace, pendingSupplement.planId, pendingSupplement.requestId);
      else if (productAwaitingReadback.current) showProductConfirmation(workspace, productAwaitingReadback.current);
      else if (planId) showRenewalConfirmation(workspace, planId);
      else setNotice('');
    }, '無法讀取企業共享承諾，請重試。')}>讀取共享承諾</button>
    {data && <>
      <form onSubmit={findCommitment}>
        <label>完整承諾編號 <input value={planLookup} maxLength={40}
          onChange={event => setPlanLookup(event.target.value)} disabled={busy} /></label>
        <button disabled={busy}>查詢承諾編號</button>
      </form>
      {companies.length > 0 ? (
        <>
        <button type="button" disabled={busy} onClick={() => {
          photoUploads.current = {files: [], paths: []};
          request.current = null;
          setNewProduct(current => !current);
        }}>{newProduct ? '切換為新增服務承諾' : '新增商品承諾'}</button>
        <form key={newProduct ? 'product' : 'service'} className="partnerComposerGrid"
          aria-label={newProduct ? '新增商品承諾' : '新增服務承諾'} onSubmit={submit}>
          <fieldset disabled={busy} className="partnerComposerGrid">
          <label>企業<select name="enterprise" required defaultValue=""><option value="">請選擇</option>
            {companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
          </select></label>
          <label>{newProduct ? '商品名稱' : '服務名稱'}<input name="title" required maxLength={180}/></label>
          <label>{newProduct ? '商品介紹' : '服務介紹'}<textarea name="description" required maxLength={4000}/></label>
          <label>{newProduct ? '商品規格' : '服務規格'}<textarea name="specification" required maxLength={4000}
            placeholder={newProduct ? '例如尺寸、包裝與保存條件' : '例如時長、地點、包含項目、適用日期與預約條件'}/></label>
          <label>年度<input name="year" type="number" required min="2026" max="2100"/></label>
          <label>承諾週期<select name="quarter" defaultValue=""><option value="">整年度</option>
            {[1, 2, 3, 4].map(quarter => <option key={quarter} value={quarter}>第 {quarter} 季</option>)}
          </select></label>
          <label>{newProduct ? '承諾數量' : '承諾名額'}<input name="quantity" type="number" required min="1" max="2147483647"/></label>
          <label>參考市價（新台幣）<input name="value" type="number" required min="1" max="9999999999"/></label>
          <label>市價佐證<textarea name="evidence" required maxLength={2000}/></label>
          {newProduct && <label>其他商品佐證（選填）<textarea name="productEvidence" maxLength={2000}/></label>}
          <label>{newProduct ? '商品照片（最多五張）' : '服務照片（最多五張）'}<input name="photos" type="file" multiple disabled={busy}
            accept="image/jpeg,image/png,image/webp" onChange={event => {
              photoUploads.current = { files: Array.from(event.target.files ?? []), paths: [] };
            }}/></label>
          <button disabled={busy}>{newProduct ? '送出商品承諾' : '送出服務承諾'}</button>
          </fieldset>
        </form>
        </>
      ) : <p>已核准企業的管理員或編輯者可送審。</p>}
      {data.plans.length === 0 ? <p>目前沒有共享承諾紀錄。</p> : (
        <fieldset>
          <legend>篩選共享承諾</legend>
          <label htmlFor={`${filtersId}-name`}>商品或服務名稱</label>
          <input id={`${filtersId}-name`} type="search" value={nameFilter} maxLength={180}
            onChange={event => setNameFilter(event.target.value)} />
          <label htmlFor={`${filtersId}-year`}>承諾年度</label>
          <select id={`${filtersId}-year`} value={yearFilter} onChange={event => setYearFilter(event.target.value)}>
            <option value="">所有年度</option>
            {years.map(year => <option key={year} value={year}>{year} 年</option>)}
          </select>
          <label htmlFor={`${filtersId}-status`}>承諾狀態</label>
          <select id={`${filtersId}-status`} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
            <option value="">所有狀態</option>
            {Object.entries(statuses).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <label htmlFor={`${filtersId}-intake`}>商品實體驗收進度</label>
          <select id={`${filtersId}-intake`} value={intakeFilter} onChange={event => setIntakeFilter(event.target.value)}>
            <option value="">所有驗收進度</option>
            <option value="pending">待實體驗收</option>
            <option value="partial">部分驗收</option>
            <option value="fulfilled">已達承諾數量</option>
          </select>
          <button type="button" onClick={resetFilters} disabled={!nameFilter && !yearFilter && !statusFilter && !intakeFilter}>清除承諾篩選</button>
          {visiblePlans.size === 0 && <p>沒有符合篩選條件的共享承諾。</p>}
          {intakeReport.length > 0 && <>
            <p aria-live="polite">符合篩選的驗收承諾 {intakeReport.length} 筆
              {' · '}承諾 {intakeTotals.committed} 份
              {' · '}合格入庫 {intakeTotals.received} 份
              {' · '}尚差 {intakeTotals.remaining} 份
            </p>
            <button type="button" disabled={busy} onClick={() => downloadCsv([
              ['企業','商品名稱','承諾期別','承諾數量','合格入庫數量','尚差數量','承諾編號'],
              ...intakeReport.map(row => [row.company,row.title,row.period,row.committed,row.received,row.remaining,row.id]),
            ], 'product-intake-progress.csv')}>下載篩選結果驗收進度 CSV</button>
          </>}
        </fieldset>
      )}
      {data.plans.map(plan => {
        const renewals = data.plans.filter(item => item.renewal_source?.id === plan.id);
        const status = plan.status === 'accepted' && (plan.received_quantity ?? 0) > 0
          ? '已核准' : statuses[plan.status];
        return <article key={plan.id} id={`share-commitment-${plan.id}`} tabIndex={-1} hidden={!visiblePlans.has(plan.id)}>
        <h3>{plan.title}</h3>
        <p style={{overflowWrap:'anywhere'}}>承諾編號 {plan.id}</p>
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          await navigator.clipboard.writeText(plan.id);
          setNotice('已複製承諾編號。');
        }, '無法複製承諾編號，可選取畫面上的編號手動複製。')}>複製承諾編號</button>
        <ServiceSharePhotos planId={plan.id} product={plan.resource_type === 'product'}/>
        {plan.product_details && <SubmittedProductEvidence details={plan.product_details} label="已送出的商品佐證" />}
        <p>{data.enterprises.find(company => company.id === plan.enterprise_id)?.name} · {plan.period_year} 年{plan.period_quarter ? `第 ${plan.period_quarter} 季` : '度'} · {plan.committed_quantity} {plan.resource_type === 'product' ? '份' : '席'} · {status}</p>
        {plan.renewal_source && <p>續自：{plan.renewal_source.period_year} 年{plan.renewal_source.period_quarter
          ? `第 ${plan.renewal_source.period_quarter} 季` : '度'}</p>}
        {plan.renewal_source?.id && (
          data.plans.some(item => item.id === plan.renewal_source?.id)
            ? <a onClick={revealLinkedPlan} href={`#share-commitment-${plan.renewal_source.id}`}>查看原商品承諾</a>
            : <button type="button" disabled={busy} onClick={() => {
              const sourceId = plan.renewal_source?.id;
              if (sourceId) void lookupCommitment(sourceId, true);
            }}>查看原商品承諾</button>
        )}
        {renewals.length > 0 && <ul aria-label="後續商品承諾">
          {renewals.map(item => <li key={item.id}>
            <a onClick={revealLinkedPlan} href={`#share-commitment-${item.id}`}>查看後續承諾：{item.period_year} 年{item.period_quarter
              ? `第 ${item.period_quarter} 季` : '度'}</a>
            {' · '}{statuses[item.status]}
          </li>)}
        </ul>}
        {plan.resource_type === 'product' && ['accepted','completed'].includes(plan.status) && (
          <ProductRenewalHistory source={plan} busy={busy} openPlan={id => void lookupCommitment(id, true)} />
        )}
        {plan.received_quantity != null && (
          <>
            <p>實體驗收 {plan.received_quantity}／{plan.committed_quantity} 份
              {plan.received_quantity >= plan.committed_quantity ? ' · 已達承諾數量' : ''}
            </p>
            {plan.received_quantity > 0 && <ProductIntakeBatches key={plan.received_quantity} plan={plan} />}
          </>
        )}
        {plan.approved_points != null && <p>核定 {plan.approved_points} 點</p>}
        {plan.points_review_note && <p>審核說明：{plan.points_review_note}</p>}
        {plan.resource_type === 'product' && ['accepted', 'completed'].includes(plan.status)
          && (plan.period_year < 2100 || (plan.period_quarter ?? 4) < 4)
          && companies.some(company => company.id === plan.enterprise_id) && (
          <>
            <button type="button" disabled={busy} aria-expanded={renewalPlan === plan.id}
              aria-controls={openRenewalDrafts.has(plan.id) ? `renewal-form-${plan.id}` : undefined}
              onClick={() => {
                setOpenRenewalDrafts(current => current.has(plan.id) ? current : new Set(current).add(plan.id));
                setRenewalPlan(current => current === plan.id ? null : plan.id);
              }}>填寫新一期商品承諾</button>
            {openRenewalDrafts.has(plan.id) && (
              <div hidden={renewalPlan !== plan.id}>
                <form id={`renewal-form-${plan.id}`} className="partnerComposerGrid"
                  aria-labelledby={`renewal-heading-${plan.id}`} onSubmit={event => renew(event, plan)}
                  onReset={() => setNotice('已清除這筆續期表單。')}>
                  <h4 id={`renewal-heading-${plan.id}`}>續期提案：{plan.title}</h4>
                  <p>來源期別：{plan.period_year} 年{plan.period_quarter ? `第 ${plan.period_quarter} 季` : '度'}
                    {' · '}原承諾 {plan.committed_quantity} 份</p>
                  {plan.product_details && <SubmittedProductEvidence details={plan.product_details} label="查看原期商品佐證" />}
                  <label>新一期年度<input name="year" type="number" min={plan.period_year} max="2100"
                    defaultValue={plan.period_quarter && plan.period_quarter < 4 ? plan.period_year : plan.period_year + 1}
                    required disabled={busy}/></label>
                  <label>新一期週期<select name="quarter" aria-label="新一期週期" disabled={busy}
                    defaultValue={plan.period_quarter == null ? '' : plan.period_quarter % 4 + 1}>
                    <option value="">整年度</option>
                    {[1, 2, 3, 4].map(quarter => <option key={quarter} value={quarter}>第 {quarter} 季</option>)}
                  </select></label>
                  <label>新一期承諾數量<input name="quantity" type="number" min="1" max="2147483647" required disabled={busy}/></label>
                  <label>新一期參考市價（新台幣）<input name="value" type="number" min="1" max="9999999999" disabled={busy}/></label>
                  <label>新一期市價佐證<textarea name="referenceEvidence" maxLength={2000} disabled={busy}/></label>
                  <label>新一期其他商品佐證<textarea name="productEvidence" maxLength={2000} disabled={busy}/></label>
                  <button disabled={busy}>送出新一期商品承諾</button>
                  <button type="reset" disabled={busy}>清除這筆續期表單</button>
                </form>
              </div>
            )}
          </>
        )}
        {plan.status === 'needs_info' && plan.supplement_request_id && companies.some(company => company.id === plan.enterprise_id) && (
          <form key={plan.supplement_request_id} className="partnerComposerGrid"
            aria-label={`補件：${plan.title}`} onSubmit={event => {
            if (plan.supplement_request_id) resubmit(event, plan.id, plan.supplement_request_id, plan.resource_type === 'product');
          }}>
            {plan.product_details && <SubmittedProductEvidence details={plan.product_details} label="查看目前商品佐證" />}
            <label>補件內容<textarea name="supplement" required maxLength={4000} disabled={busy}/></label>
            {plan.resource_type === 'product' && (
              <label htmlFor={`product-evidence-${plan.id}`}>其他商品佐證（選填）
                <textarea id={`product-evidence-${plan.id}`} name="productEvidence" maxLength={2000} disabled={busy}
                  aria-describedby={`product-evidence-help-${plan.id}`}
                  placeholder="例如規格文件編號、包裝標示或品管紀錄"/>
              </label>
            )}
            {plan.resource_type === 'product' && <p id={`product-evidence-help-${plan.id}`}>留白會保留原有的其他商品佐證。</p>}
            <label>補件照片（整筆承諾合計最多五張）<input type="file" name="supplementPhotos" multiple disabled={busy}
              accept="image/jpeg,image/png,image/webp" onChange={event => {
                const {form, files: selected} = event.currentTarget;
                if (!form || !plan.supplement_request_id) return;
                const files = Array.from(selected ?? []);
                supplementUploads.current.set(form, {files, paths: []});
                const requestId = plan.supplement_request_id;
                setSupplementPhotoNames(current => ({...current, [requestId]: files.map(file => file.name)}));
              }}/></label>
            {!!supplementPhotoNames[plan.supplement_request_id]?.length && <>
              <p>本次選取 {supplementPhotoNames[plan.supplement_request_id].length} 張補件照片</p>
              <ul aria-label="本次補件照片">
                {supplementPhotoNames[plan.supplement_request_id].map((name, index) =>
                  <li key={index} style={{overflowWrap:'anywhere'}}>{name}</li>)}
              </ul>
              <button type="button" disabled={busy} onClick={event => {
                const form = event.currentTarget.form;
                const input = form?.elements.namedItem('supplementPhotos');
                if (!form || !(input instanceof HTMLInputElement) || !plan.supplement_request_id) return;
                const requestId = plan.supplement_request_id;
                input.value = '';
                supplementUploads.current.delete(form);
                setSupplementPhotoNames(current => ({...current, [requestId]: []}));
              }}>移除本次選取的補件照片</button>
            </>}
            <button disabled={busy}>補件並送回審核</button>
          </form>
        )}
      </article>;
      })}
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
