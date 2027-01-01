'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import ServiceSharePhotos from '../../components/ServiceSharePhotos';
import { getFulfillmentClient } from '../../../lib/reward-fulfillment-api';

type Plan = {
  id: string;
  resource_type?: 'product' | 'service';
  title: string;
  description: string | null;
  specification?: string | null;
  supplement_text?: string | null;
  product_evidence?: string | null;
  updated_at: string;
  enterprise_name: string;
  period_year: number;
  period_quarter: number | null;
  committed_quantity: number;
  renewal_source?: {
    period_year: number;
    period_quarter: number | null;
    committed_quantity: number;
    approved_points: number | null;
  } | null;
  reference_value_twd: number | null;
  reference_value_evidence: string | null;
  policy_id: string | null;
  points_per_twd: number | null;
  rounding_increment: number | null;
  suggested_points: number | null;
};

type Queue = { enterprises: { id: string; name: string }[]; plans: Plan[] };

const errors: Record<string, string> = {
  service_share_plan_changed: '承諾內容或狀態已變更，請重新讀取清單。',
  invalid_service_supplement: '請填寫需補件的內容，最多 2,000 字。',
  admin_required: '需要協會管理員權限。',
  invalid_service_share_plan: '請填妥服務、承諾期間、名額、整數參考市價與佐證。',
  service_share_enterprise_not_eligible: '此企業目前無法登錄，請重新查詢。',
  service_share_plan_not_reviewable: '此承諾已無法審核，請重新讀取清單。',
  service_share_suggestion_changed: '目前換算政策或建議點數已變更，請重新讀取清單後審核。',
  service_share_review_reason_required: '無建議值或核定點數與建議不同時，請填寫原因。',
  invalid_service_share_review: '核准時請填寫正整數點數。退回時請清空點數並填寫原因。',
};

export default function ServiceSharePlans() {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [search, setSearch] = useState('');
  const [planId, setPlanId] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const running = useRef(false);
  const pending = useRef<{ payload: string; id: string } | null>(null);
  const plan = queue?.plans.find(item => item.id === planId);

  async function load() {
    const { data, error } = await getFulfillmentClient().rpc('admin_service_share_plan_queue_v2', {
      p_enterprise_search: search.trim(),
    });
    if (error) throw error;
    const next = data as unknown as Queue;
    setQueue(next);
    setPlanId(current => next.plans.some(item => item.id === current) ? current : '');
  }

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      const message = (error as { message?: string })?.message ?? '';
      setNotice(errors[message] ?? '操作尚未確認。保留原欄位重送會沿用同一筆請求。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function operation(args: object) {
    const payload = JSON.stringify(args);
    if (pending.current?.payload !== payload) pending.current = { payload, id: crypto.randomUUID() };
    return pending.current.id;
  }

  async function finish(form: HTMLFormElement, message: string) {
    pending.current = null;
    form.reset();
    try {
      await load();
      setNotice(message);
    } catch {
      setQueue(null);
      setNotice(message + ' 清單更新失敗，請重新讀取。');
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const args = {
      p_enterprise: String(fields.get('enterprise')),
      p_title: String(fields.get('title')).trim(),
      p_description: String(fields.get('description')).trim(),
      p_year: Number(fields.get('year')),
      p_quarter: Number(fields.get('quarter')) || null,
      p_quantity: Number(fields.get('quantity')),
      p_reference_value: Number(fields.get('value')),
      p_reference_evidence: String(fields.get('evidence')).trim(),
    };
    void run(async () => {
      const { error } = await getFulfillmentClient().rpc('admin_create_service_share_plan_v2', {
        ...args, p_operation: operation(args),
      });
      if (error) throw error;
      await finish(form, '服務承諾已登錄，等待點數審核。');
    });
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!plan) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const args = {
      p_plan: plan.id,
      p_decision: String(fields.get('decision')),
      p_points: fields.get('points') ? Number(fields.get('points')) : null,
      p_note: String(fields.get('note')).trim(),
      p_expected_policy: plan.policy_id,
      p_expected_suggestion: plan.suggested_points,
      p_expected_updated_at: plan.updated_at,
    };
    void run(async () => {
      if (args.p_decision === 'needs_info') {
        const { error } = await getFulfillmentClient().rpc('admin_request_service_share_supplement_v2', {
          p_plan: args.p_plan, p_operation: operation(args),
          p_expected_updated_at: args.p_expected_updated_at, p_note: args.p_note,
        });
        if (error) throw error;
        await finish(form, '已請企業補件。');
        return;
      }
      const { error } = await getFulfillmentClient().rpc('admin_review_service_share_plan_version_v2', {
        ...args, p_operation: operation(args),
      });
      if (error) throw error;
      await finish(form, args.p_decision === 'approved' ? (plan.resource_type==='product'?'商品承諾已核准，待實體驗收。':'已核准，可接續辦理服務批次驗收。') : '已記錄退回。');
    });
  }

  return (
    <section className="panel" aria-labelledby="admin-share-plan-heading">
      <h2 id="admin-share-plan-heading">企業共享承諾與點數審核</h2>
      <form className="partnerComposerGrid" onSubmit={event => {
        event.preventDefault();
        void run(async () => { await load(); setNotice(''); });
      }}>
        <label>企業名稱或統編<input value={search} onChange={event => setSearch(event.target.value)} maxLength={180}/></label>
        <button disabled={!ready || busy}>查詢企業及待審承諾</button>
      </form>
      {queue && (
        <>
          <h3>登錄服務承諾</h3>
          {queue.enterprises.length === 0 && <p>查無已核准的企業，請調整搜尋條件。</p>}
          {queue.enterprises.length > 0 && (
            <form className="partnerComposerGrid" onSubmit={create}>
              <label>企業<select name="enterprise" required defaultValue=""><option value="">請選擇</option>
                {queue.enterprises.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>
              <label>名稱<input name="title" maxLength={180} required/></label>
              <label>服務描述<textarea name="description" maxLength={4000} required/></label>
              <label>年度<input name="year" type="number" min={2026} max={2100} required/></label>
              <label>承諾週期<select name="quarter" defaultValue="">
                <option value="">整年度</option>{[1, 2, 3, 4].map(quarter => <option key={quarter} value={quarter}>第 {quarter} 季</option>)}
              </select></label>
              <label>承諾名額<input name="quantity" type="number" min="1" max="2147483647" required/></label>
              <label>參考市價（新台幣）<input name="value" type="number" min="1" max="9999999999" required/></label>
              <label>市價佐證<textarea name="evidence" maxLength={2000} required/></label>
              <button disabled={busy}>送交審核</button>
            </form>
          )}
          <h3>審核待審承諾</h3>
          {queue.plans.length === 0 && <p>目前沒有待審的共享承諾。</p>}
          {queue.plans.length > 0 && (
            <label>待審承諾<select value={planId} onChange={event => setPlanId(event.target.value)} disabled={busy}>
              <option value="">請選擇</option>
              {queue.plans.map(item => <option key={item.id} value={item.id}>{item.enterprise_name}｜{item.resource_type==='product'?'商品':'服務'}｜{item.title}｜{item.period_year} 年{item.period_quarter ? `第 ${item.period_quarter} 季` : '度'}</option>)}
            </select></label>
          )}
          {plan && (
            <>
              <p>{plan.period_year} 年{plan.period_quarter ? `第 ${plan.period_quarter} 季` : '度'} · 承諾 {plan.committed_quantity} {plan.resource_type==='product'?'份':'席'}</p>
              {plan.renewal_source && <p>
                來源承諾：{plan.renewal_source.period_year} 年{plan.renewal_source.period_quarter
                  ? `第 ${plan.renewal_source.period_quarter} 季` : '度'}
                {' · '}承諾 {plan.renewal_source.committed_quantity} 份
                {' · '}{plan.renewal_source.approved_points == null
                  ? '尚無核定點數' : `核定 ${plan.renewal_source.approved_points} 點`}
              </p>}
              <p>{plan.description}</p>
              <div role="group" aria-label="待審承諾照片">
                <ServiceSharePhotos key={plan.id} planId={plan.id} product={plan.resource_type==='product'}/>
              </div>
              {plan.specification && <p>{plan.resource_type === 'product' ? '商品規格' : '服務規格'}：{plan.specification}</p>}
              {plan.supplement_text && <p style={{whiteSpace:"pre-wrap"}}>企業最新補件：{plan.supplement_text}</p>}
              {plan.product_evidence && <p style={{whiteSpace:"pre-wrap"}}>其他商品佐證：{plan.product_evidence}</p>}
              <p>參考市價 {plan.reference_value_twd == null ? '未提供' : `NT$ ${plan.reference_value_twd}`} · {plan.reference_value_evidence || '未提供佐證'}</p>
              <p>{plan.suggested_points != null
                ? `建議 ${plan.suggested_points} 點（每元 ${plan.points_per_twd} 點，進位至 ${plan.rounding_increment} 點的倍數）`
                : plan.policy_id ? '此政策無法計算有效的建議點數。' : '目前無有效換算政策，請手動核定並記錄原因。'}</p>
              {plan.policy_id && <p>換算政策版本 {plan.policy_id}</p>}
              <form key={plan.id} className="partnerComposerGrid" onSubmit={review}>
                <label>審核結果<select name="decision"><option value="approved">核准</option><option value="needs_info">請企業補件</option><option value="rejected">退回</option></select></label>
                <label>核定點數<input name="points" type="number" min="1" max="2147483647"/></label>
                <label>審核原因<textarea name="note" maxLength={2000}/></label>
                <button disabled={busy}>儲存審核結果</button>
              </form>
            </>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
