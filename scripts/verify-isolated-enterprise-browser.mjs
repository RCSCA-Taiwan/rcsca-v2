import {legacyCSVTemplate} from '../lib/legacy-member-import.mjs';
import {memberCSVTemplate,parseCSVMatrix} from '../lib/member-import.mjs';
import { spawn, spawnSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { chromium, expect } from "@playwright/test";

const [container, workdir] = process.argv.slice(2);
if (!container?.startsWith("supabase_db_rcsca-canonical-replay-") || !workdir?.includes("rcsca-canonical-replay-")) throw new Error("Disposable replay stack required");
const status = spawnSync("npx", ["-y", "supabase@2.116.0", "status", "--workdir", workdir, "-o", "json"], { encoding: "utf8" });
if (status.status !== 0) throw new Error("Unable to inspect disposable stack");
const env = JSON.parse(status.stdout);
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.API_URL)) throw new Error("Loopback Supabase API required");
const publicKey = env.PUBLISHABLE_KEY || env.ANON_KEY;
if (!publicKey || !env.SERVICE_ROLE_KEY) throw new Error("Disposable stack API keys missing");
const auth = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const password = `Replay-${randomUUID()}!`;
const workerToken=randomBytes(32).toString('hex');
const company = `Browser enterprise ${randomUUID()}`;
const shareTitle = `Browser sharing ${randomUUID()}`;
const users = [];
let server, browser;
const diagnosticPages = [];
function sql(query) {
  const r = spawnSync("docker", ["exec", "-i", container, "psql", "-X", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"], { input: query, encoding: "utf8", timeout: 15000 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}
async function user(role) {
  const email = `${role}-${randomUUID()}@example.test`;
  const { data, error } = await auth.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  return { id: data.user.id, email };
}
async function login(page, person, next) {
  await page.goto(`http://127.0.0.1:3301/login?next=${encodeURIComponent(next)}`);
  await page.getByRole("button", { name: "Email＋密碼" }).click();
  await page.locator('input[type="email"]').fill(person.email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: "登入", exact: true }).click();
  await expect(page).toHaveURL(`http://127.0.0.1:3301${next}`, { timeout: 30000 });
}
try {
  const owner = await user("enterprise"), admin = await user("reviewer"), member = await user("member");
  sql(`insert into public.memberships(user_id,membership_type,status) values('${member.id}','annual','active')
    on conflict(user_id) do update set membership_type='annual',status='active';`);
  sql(`insert into public.admin_roles(user_id,role_key) values('${admin.id}','enterprise_reviewer'),('${admin.id}','outcome_reviewer');
    insert into public.enterprise_applications(requester_user_id,company_name,tax_id,contact_name,contact_email)
    values('${owner.id}','${company}','${randomUUID()}','Replay contact','${owner.email}');`);
  sql(`update private.admin_mail_worker_config set token_hash=sha256(convert_to('${workerToken}','UTF8')),vault_secret_id=vault.create_secret('${workerToken}') where singleton;`);
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", "3301"], {
    env: { ...process.env, VERCEL_ENV:'production',RCSCA_MAIL_WORKER_SECRET:workerToken, NEXT_PUBLIC_SUPABASE_URL: env.API_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey, NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (v) => { serverLog = (serverLog + v).slice(-4000); });
  const deadline = Date.now() + 60000;
  while (true) {
    try { if ((await fetch("http://127.0.0.1:3301/api/health")).ok) break; } catch {}
    if (Date.now() > deadline || server.exitCode !== null) throw new Error("Isolated Next.js server did not become ready");
    await new Promise((r) => setTimeout(r,500));
  }
  const pausedWorker=await fetch('http://127.0.0.1:3301/api/internal/admin-mail/run',{method:'POST',headers:{Authorization:`Bearer ${workerToken}`}});
  expect(pausedWorker.status).toBe(200);
  expect(await pausedWorker.json()).toEqual({state:'paused',processed:0});
  expect(sql('select worker_seen_at is not null from private.admin_mail_worker_config where singleton')).toBe('t');
  console.log('PASS: real authenticated worker HTTP → invoker RPC → capability-guarded DB heartbeat returns paused without claiming mail or opening SMTP');
  const signedHeaders=JSON.parse(sql('select private.make_admin_mail_tick(true)'));
  expect(JSON.stringify(signedHeaders)).not.toContain(workerToken);
  // Verification remains SMTP-free even if delivery is enabled concurrently.
  sql('update private.admin_mail_control set automatic_enabled=true where singleton');
  const signedCalls=await Promise.all([1,2].map(()=>fetch('http://127.0.0.1:3301/api/internal/admin-mail/run',{method:'POST',headers:signedHeaders})));
  expect(signedCalls.map(r=>r.status).sort()).toEqual([200,401]);
  const verified=signedCalls.find(r=>r.status===200);
  expect(await verified.json()).toEqual({state:'verified',processed:0});
  expect(sql('select count(*) from private.admin_mail_runs')).toBe('0');
  sql('update private.admin_mail_control set automatic_enabled=false where singleton');
  console.log('PASS: real SQL HMAC → HTTP verification → atomic DB nonce consume accepts only one concurrent replay; verification never starts a mail run, even with auto enabled');
  const testEnv = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: env.API_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey, RCSCA_E2E_BASE_URL: "http://127.0.0.1:3301",
    RCSCA_E2E_EMAIL: member.email, RCSCA_E2E_PASSWORD: password };
  browser = await chromium.launch();
  // Real mobile history flow uses only generated accounts in the disposable stack.
  const historyAdmin=await user('history-reviewer'),historyMember=await user('history-member');
  sql(`insert into public.admin_roles(user_id,role_key) values('${historyAdmin.id}','admin');`);
  const historyName=`Synthetic history ${randomUUID()}`;
  const historyAdminPage=await (await browser.newContext({viewport:{width:390,height:844}})).newPage();diagnosticPages.push(historyAdminPage);
  await login(historyAdminPage,historyAdmin,'/admin/queue');
  // Exercise the actual mobile checkout and fulfillment routes against disposable stock.
  const packingMember=await user('packing-member');
  const packingYear=Number(new Intl.DateTimeFormat('en',{timeZone:'Asia/Taipei',year:'numeric'}).format(new Date()));
  const packingItems=['A','B'].map(label=>({title:'Packing fixture '+label,batch:'PACK-'+label,
    enterprise:randomUUID(),plan:randomUUID(),receipt:''}));
  sql(`insert into public.memberships(user_id,membership_type,status)
      values('${packingMember.id}','annual','active');
    insert into private.membership_register(user_id,membership_year,membership_type,full_name,member_since,confirmed_by)
      values('${packingMember.id}',${packingYear},'annual','Packing member','${packingYear}-01-01','${historyAdmin.id}');
    insert into public.point_transactions(user_id,tx_type,points,source_type)
      values('${packingMember.id}','earn',300,'test');
    insert into private.enterprise_product_delivery_policy_v2(fee_ntd,checkout_preview_enabled) values(0,true);
    insert into private.enterprise_product_checkout_preview_v2(user_id) values('${packingMember.id}');
    select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);`
    +packingItems.map((item,index)=>`
      insert into public.enterprises(id,tax_id,legal_name)
        values('${item.enterprise}','${['98324573','98324574'][index]}','${item.title}');
      insert into public.enterprise_share_plans(id,enterprise_id,period_year,resource_type,title,approved_points,committed_quantity,status)
        values('${item.plan}','${item.enterprise}',${packingYear},'product','${item.title}',30,4,'accepted');
`).join('\n'));
  for (const [path, label, anchor] of [
    ['/admin/partners','準備企業共享承諾資料','enterprise-commitments'],
    ['/admin/rewards','準備商品入庫資料','product-intake'],
    ['/admin/rewards','準備服務名額資料','service-capacity'],
    ['/admin/group-buy/review-v2','準備團購提案資料','group-buy-proposals'],
  ]) {
    await historyAdminPage.goto(`http://127.0.0.1:3301${path}`);
    await historyAdminPage.getByRole('link',{name:label,exact:true}).click();
    await expect(historyAdminPage).toHaveURL(`http://127.0.0.1:3301/admin/data-readiness#${anchor}`);
    await expect(historyAdminPage.locator(`#${anchor}`).getByRole('link',{name:/下載.*欄位表 CSV/})).toBeVisible();
  }
  const preparation=historyAdminPage.getByRole('region',{name:'新制資料準備',exact:true});
  for (const [title, filename, field] of [
    ['企業合作夥伴註冊','enterprise-registration','窗口姓名'],
    ['企業共享承諾','enterprise-commitments','承諾年度'],
    ['商品驗收入庫','product-intake','合格驗收量'],
    ['服務名額與核銷準備','service-capacity','已確認名額'],
    ['會員團購提案','group-buy-proposals','市售價佐證'],
  ]) {
    const pendingWorksheet=historyAdminPage.waitForEvent('download');
    await preparation.getByRole('link',{name:`下載${title}欄位表 CSV`,exact:true}).click();
    const worksheet=await pendingWorksheet;
    expect(worksheet.suggestedFilename()).toBe(`rcsca-${filename}.csv`);
    const worksheetChunks=[];
    for await(const chunk of await worksheet.createReadStream()) worksheetChunks.push(chunk);
    const fields=parseCSVMatrix(Buffer.concat(worksheetChunks).toString('utf8').replace(/^\uFEFF/,''));
    expect(fields).toHaveLength(1);
    expect(fields[0]).toContain(field);
    if (filename==='enterprise-registration') {
      expect(fields[0]).toEqual(expect.arrayContaining([
        '統一編號','產業類別','聯絡 Email','提供類型','每期提供數量','預計提供月份或季度',
      ]));
    }
    if (filename==='enterprise-commitments') {
      expect(fields[0]).toContain('原承諾編號（續期時）');
    }
    if (filename==='product-intake') {
      expect(fields[0]).toEqual(expect.arrayContaining([
        '承諾總量','實際送達量','合格驗收量','未入庫量','未入庫原因與處置',
        '規格與包裝檢查','缺損紀錄','批次標記','效期','驗收批次編號','目錄草稿編號',
      ]));
    }
    if (filename==='service-capacity') {
      expect(fields[0]).toEqual(expect.arrayContaining([
        '確認依據','場次開始時間（台灣時間）','單場名額','憑證到期日',
        '攝影交付照片數','攝影精修照片數','住宿房型','住宿早餐','住宿稅費','訂房確認方式',
      ]));
      expect(fields[0].some(label=>label.includes('序號') || label==='業者憑證')).toBe(false);
    }
    if (filename==='group-buy-proposals') {
      for (const method of ['宅配','超商取貨']) {
        expect(fields[0]).toEqual(expect.arrayContaining([
          `是否提供${method}`, `${method}每箱運費`, `${method}每箱最多份數`, `${method}免運份數（選填）`,
        ]));
      }
      for (const item of [1,2]) {
        expect(fields[0]).toEqual(expect.arrayContaining(
          ['名稱','說明','參考價值','交付方式','照片檔名'].map(label=>`第 ${item} 件共享品${label}`)
        ));
      }
    }
  }
  await expect(preparation.getByRole('link',{name:'新制團購提案',exact:true})).toHaveAttribute('href','/group-buy/submit-v2');
  console.log('PASS: admin preparation links and five blank worksheets support offline data collection');

  for (const [path, title, filename] of [
    ['/1percent-partner/apply','企業合作夥伴註冊','enterprise-registration'],
    ['/1percent-partner/offers','企業共享承諾','enterprise-commitments'],
    ['/group-buy/submit-v2','會員團購提案','group-buy-proposals'],
  ]) {
    await historyAdminPage.goto(`http://127.0.0.1:3301${path}`);
    const worksheetLink=historyAdminPage.getByRole('link',{name:`下載${title}欄位表 CSV`,exact:true});
    await expect(worksheetLink).toHaveAttribute('download',`rcsca-${filename}.csv`);
    const [worksheet]=await Promise.all([historyAdminPage.waitForEvent('download'),worksheetLink.click()]);
    expect(worksheet.suggestedFilename()).toBe(`rcsca-${filename}.csv`);
  }
  const publicCatalogPage=await browser.newPage({viewport:{width:390,height:844}});
  try {
    await publicCatalogPage.goto('http://127.0.0.1:3301/group-buy');
    const applicantTerms=publicCatalogPage.getByRole('region',{name:'新制發起資格與費用',exact:true});
    await expect(applicantTerms).toContainText('企業／店家每檔基本費 NT$2,000，每筆有效成交訂單另計 NT$20');
    await expect(applicantTerms).toContainText('有效個人會員每檔行政費 NT$1,000，另須免費提供兩件實體共享品');
    await expect(applicantTerms).toContainText('送件時無須繳費');
    await expect(publicCatalogPage.getByText('正式交易待協會公告。',{exact:false})).toBeVisible();
    const previewNav=publicCatalogPage.getByRole('navigation',{name:'新制團購驗收',exact:true});
    await expect(previewNav).toContainText('驗收單不收款、不出貨');
    await previewNav.getByRole('link',{name:'新制團購申請驗收 →',exact:true}).click();
    await expect(publicCatalogPage.getByRole('heading',{name:'共享團購申請驗收',exact:true})).toBeVisible();
    await expect(publicCatalogPage.getByText('此入口供授權人員驗收申請流程。正式收件待協會公告。',{exact:true})).toBeVisible();
    await expect(publicCatalogPage.getByRole('button',{name:'送交審核',exact:true})).toHaveCount(0);
    await publicCatalogPage.getByRole('link',{name:'返回共享團購',exact:true}).click();
    await previewNav.getByRole('link',{name:'下單驗收 →',exact:true}).click();
    await expect(publicCatalogPage.getByRole('heading',{name:'共享團購下單驗收',exact:true})).toBeVisible();
    await expect(publicCatalogPage.getByText('請使用合成收件資料。驗收單不收款、不出貨。',{exact:true})).toBeVisible();
    await expect(publicCatalogPage.getByRole('button',{name:'確認保留驗收單',exact:true})).toHaveCount(0);
  } finally {
    await publicCatalogPage.close();
  }

  const anonymousSharingPage=await browser.newPage({viewport:{width:390,height:844}});
  try {
    await anonymousSharingPage.goto('http://127.0.0.1:3301/shared-products');
    await expect(anonymousSharingPage.getByText('請登入並確認本年度會籍有效。',{exact:true})).toBeVisible();
    await expect(anonymousSharingPage.getByRole('button',{name:'確認兌換',exact:true})).toHaveCount(0);
    await anonymousSharingPage.getByRole('link',{name:'共享服務與我的服務券',exact:true}).click();
    await expect(anonymousSharingPage.getByText('請登入查詢服務券，或稍後重試。',{exact:true})).toBeVisible();
    await expect(anonymousSharingPage.getByRole('button',{name:'兌換服務券',exact:true})).toHaveCount(0);
    await expect(anonymousSharingPage.locator('main code')).toHaveCount(0);
  } finally {
    await anonymousSharingPage.close();
  }

  // Capture real receipt IDs generated by the admin form before checking out as a member.
  await historyAdminPage.goto('http://127.0.0.1:3301/admin/rewards');
  const intakePanel=historyAdminPage.getByRole('region',{name:'企業商品實體驗收入庫',exact:true});
  await intakePanel.getByRole('button',{name:'讀取商品承諾及批次',exact:true}).click();
  const planSelect=intakePanel.getByRole('combobox',{name:'商品承諾',exact:true});
  for (const item of packingItems) {
    await planSelect.selectOption(item.plan);
    await expect(intakePanel.getByRole('heading',{name:'此承諾的驗收批次',exact:true})).toBeVisible();
    await intakePanel.getByLabel('合格入庫數量',{exact:true}).fill('4');
    await intakePanel.getByLabel('批次識別',{exact:true}).fill(item.batch);
    await intakePanel.getByLabel('有效日期（選填）',{exact:true}).fill('2099-12-31');
    await intakePanel.getByLabel('驗收紀錄',{exact:true}).fill('Synthetic physical inventory checked');
    await intakePanel.getByRole('button',{name:'確認驗收入庫',exact:true}).click();
    await expect(intakePanel.getByRole('status')).toHaveText('已驗收並入庫 4 份商品。');
    const batchRow=intakePanel.getByRole('listitem').filter({hasText:item.batch});
    await expect(batchRow).toContainText('驗收 4 份｜未分配 4 份');
    await expect(intakePanel.getByRole('listitem')).toHaveCount(1);
    await batchRow.getByText('查看驗收紀錄',{exact:true}).click();
    await expect(batchRow.getByText('Synthetic physical inventory checked',{exact:true})).toBeVisible();
    await batchRow.getByRole('button',{name:'連結至目錄草稿',exact:true}).click();
    await expect(batchRow).toContainText('已連結目錄草稿');
    item.receipt=sql(`select id from public.enterprise_share_receipts
      where plan_id='${item.plan}' and physical_batch_label='${item.batch}'`);
    expect(item.receipt).toMatch(/^[a-f0-9-]{36}$/);
  }
  await planSelect.selectOption('');
  await expect(intakePanel.getByRole('heading',{name:'全部驗收批次',exact:true})).toBeVisible();
  for (const item of packingItems) {
    await expect(intakePanel.getByRole('listitem').filter({hasText:item.batch})).toContainText('已連結目錄草稿');
  }
  expect(sql(`select count(*) from public.reward_catalog c join public.enterprise_reward_stock_catalog_v2 l on l.reward_id=c.id
    where l.receipt_id in ('${packingItems[0].receipt}','${packingItems[1].receipt}') and c.status='draft'`)).toBe('2');
  console.log('PASS: mobile admin intake verifies two enterprise batches, reads inspection notes and links private catalog drafts');
  await planSelect.selectOption(packingItems[0].plan);
  const catalogLinkFilter=intakePanel.getByLabel('目錄連結狀態',{exact:true});
  const applyCatalogLinkFilter=intakePanel.getByRole('button',{name:'套用驗收批次篩選',exact:true});
  await catalogLinkFilter.selectOption('unlinked');
  await applyCatalogLinkFilter.click();
  await expect(intakePanel.getByText('符合條件共 0 批 · 驗收 0 份 · 未分配 0 份',{exact:true})).toBeVisible();
  await catalogLinkFilter.selectOption('linked');
  await applyCatalogLinkFilter.click();
  await expect(intakePanel.getByText('符合條件共 1 批 · 驗收 4 份 · 未分配 4 份',{exact:true})).toBeVisible();
  const intakeLinkedDownloadEvent=historyAdminPage.waitForEvent('download');
  await intakePanel.getByRole('button',{name:'下載全部符合條件的驗收批次 CSV',exact:true}).click();
  const intakeLinkedFile=await intakeLinkedDownloadEvent;
  const intakeLinkedChunks=[];
  for await(const chunk of await intakeLinkedFile.createReadStream()) intakeLinkedChunks.push(chunk);
  const intakeLinkedRows=parseCSVMatrix(Buffer.concat(intakeLinkedChunks).toString('utf8').replace(/^\uFEFF/,''));
  expect(intakeLinkedRows.slice(1).map(row=>row[0])).toEqual([packingItems[0].receipt]);
  expect(intakeLinkedRows[1][10]).toBe(sql(`select reward_id from public.enterprise_reward_stock_catalog_v2
    where receipt_id='${packingItems[0].receipt}'`));
  await intakePanel.getByRole('button',{name:'清除驗收批次篩選',exact:true}).click();
  await expect(catalogLinkFilter).toHaveValue('');
  await planSelect.selectOption('');
  console.log('PASS: admin intake filters linked batches and exports the matching draft identifier');


  const packingPage=await browser.newPage({viewport:{width:390,height:844}});
  diagnosticPages.push(packingPage);
  sql(`delete from private.enterprise_product_checkout_preview_v2 where user_id='${packingMember.id}'`);
  await login(packingPage,packingMember,'/shared-products');
  await expect(packingPage.getByText('目前開放試算，兌換尚未開放。',{exact:true})).toBeVisible();
  await packingPage.getByLabel('Packing fixture A數量',{exact:true}).fill('2');
  await expect(packingPage.getByText('預估扣除 60 點',{exact:true})).toBeVisible();
  await expect(packingPage.getByRole('button',{name:'確認兌換',exact:true})).toHaveCount(0);
  expect(sql(`select count(*) from private.enterprise_product_orders_v2 where user_id='${packingMember.id}'`)).toBe('0');
  sql(`insert into private.enterprise_product_checkout_preview_v2(user_id) values('${packingMember.id}')`);
  const productCatalogEndpoint='**/rest/v1/rpc/member_enterprise_product_catalog_v2';
  const reloadProductCatalog=packingPage.getByRole('button',{name:'重新讀取商品目錄',exact:true});
  await packingPage.route(productCatalogEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic catalog failure'}}),{times:1});
  await reloadProductCatalog.click();
  await expect(packingPage.getByText('商品目錄暫時無法讀取，請重新讀取。',{exact:true})).toBeVisible();
  await expect(packingPage.getByLabel('Packing fixture A數量',{exact:true})).toHaveValue('2');
  await expect(packingPage.getByRole('button',{name:'確認兌換',exact:true})).toHaveCount(0);
  await reloadProductCatalog.click();
  await expect(packingPage.getByRole('button',{name:'確認兌換',exact:true})).toBeEnabled();
  console.log('PASS: product catalog retry preserves the estimate and refreshes checkout eligibility');


  async function submitPackingOrder() {
    await packingPage.getByLabel('Packing fixture A數量',{exact:true}).fill('2');
    await packingPage.getByLabel('Packing fixture B數量',{exact:true}).fill('1');
    await packingPage.getByLabel('收件人',{exact:true}).fill('測試收件人');
    await packingPage.getByLabel('電話',{exact:true}).fill('0912345678');
    await packingPage.getByLabel('地址',{exact:true}).fill('台北市測試路 1 號');
    await packingPage.getByRole('button',{name:'確認兌換',exact:true}).click();
    const confirmation=packingPage.getByRole('status').filter({hasText:'兌換已送出。訂單編號'});
    await expect(confirmation).toBeVisible();
    const id=(await confirmation.textContent())?.match(/[a-f0-9-]{36}$/)?.[0];
    if(!id)throw new Error('Missing grouped order ID after checkout');
    return id;
  }

  let originalCheckout;
  const productCheckoutEndpoint='**/rest/v1/rpc/member_checkout_enterprise_products_v2';
  await packingPage.route(productCheckoutEndpoint,async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBeTruthy();
    originalCheckout=route.request().postDataJSON();
    await route.abort();
  },{times:1});
  await packingPage.getByLabel('Packing fixture A數量',{exact:true}).fill('2');
  await packingPage.getByLabel('Packing fixture B數量',{exact:true}).fill('1');
  await packingPage.getByLabel('收件人',{exact:true}).fill('測試收件人');
  await packingPage.getByLabel('電話',{exact:true}).fill('0912345678');
  await packingPage.getByLabel('地址',{exact:true}).fill('台北市測試路 1 號');
  await packingPage.getByRole('button',{name:'確認兌換',exact:true}).click();
  const checkoutRetry=packingPage.getByRole('button',{name:'重試原兌換',exact:true});
  await expect(checkoutRetry).toBeEnabled();
  await expect(packingPage.getByLabel('Packing fixture A數量',{exact:true})).toBeDisabled();
  await expect(packingPage.getByLabel('Packing fixture B數量',{exact:true})).toBeDisabled();
  await expect(packingPage.getByLabel('地址',{exact:true})).toBeDisabled();
  await expect(packingPage.getByRole('list',{name:'本次兌換商品摘要',exact:true}).getByRole('listitem')).toHaveText([
    'Packing fixture A · 2 件 · 60 點',
    'Packing fixture B · 1 件 · 30 點',
  ]);
  const retriedCheckout=packingPage.waitForRequest(productCheckoutEndpoint);
  await checkoutRetry.click();
  expect((await retriedCheckout).postDataJSON()).toEqual(originalCheckout);
  const receipt=packingPage.getByRole('status').filter({hasText:'兌換已送出。訂單編號'});
  await expect(receipt).toBeVisible();
  const packingDispatch=(await receipt.textContent())?.match(/[a-f0-9-]{36}$/)?.[0];
  expect(packingDispatch).toBeTruthy();
  expect(sql(`select count(*) from private.enterprise_product_orders_v2 where user_id='${packingMember.id}';`)).toBe('1');
  console.log('PASS: retrying a committed checkout after a lost response preserves its one order');
  await packingPage.getByRole('button',{name:'查看這筆商品兌換',exact:true}).click();
  const placedOrder=packingPage.getByRole('listitem').filter({hasText:packingDispatch});
  await expect(placedOrder.getByRole('heading')).toBeFocused();
  await expect(placedOrder).toContainText('待出貨');
  await expect(placedOrder.getByRole('list',{name:'商品兌換明細',exact:true}).getByRole('listitem')).toHaveText([
    'Packing fixture A · 原兌換 2 件 · 扣除 60 共享點',
    'Packing fixture B · 原兌換 1 件 · 扣除 30 共享點',
  ]);
  console.log('PASS: mobile checkout focuses the submitted order and opens its itemized receipt');
  await packingPage.reload();
  const packingCancel=await submitPackingOrder();
  const packingBalance=()=>JSON.parse(sql(`select private.member_points_wallet('${packingMember.id}')`)).balance;
  expect(packingBalance()).toBe(120);
  await historyAdminPage.goto('http://127.0.0.1:3301/admin/rewards');
  const packingQueue=historyAdminPage.getByRole('region',{name:'企業商品兌換',exact:true});
  const dispatchCard=packingQueue.locator('article').filter({hasText:packingDispatch});
  const cancelCardForPacking=packingQueue.locator('article').filter({hasText:packingCancel});
  await packingQueue.getByRole('button',{name:/查看待出貨，/}).click();
  await expect(packingQueue.getByRole('combobox',{name:'處理狀態',exact:true})).toHaveValue('pending_dispatch');
  await expect(packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true})).toBeEnabled();
  await expect(dispatchCard).toBeVisible();
  await expect(cancelCardForPacking).toBeVisible();
  await packingQueue.getByRole('combobox',{name:'處理狀態',exact:true}).selectOption('all');
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();
  await expect(packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true})).toBeEnabled();
  await dispatchCard.getByRole('button',{name:'查看配送資料',exact:true}).click();
  await expect(dispatchCard.getByRole('heading',{name:'揀貨明細'})).toBeVisible();
  for(const [index,item] of packingItems.entries()) {
    const line=dispatchCard.getByRole('listitem').filter({hasText:item.batch});
    await expect(line).toContainText(item.title+' · '+(index===0?2:1)+' 件');
    await expect(line).toContainText('2099-12-31');
  }
  await expect(dispatchCard).toContainText('台北市測試路 1 號');
  expect(await packingQueue.evaluate(section=>section.scrollWidth<=section.clientWidth+1)).toBe(true);
  await dispatchCard.getByLabel('物流單號',{exact:true}).fill('00012345');
  await dispatchCard.getByRole('button',{name:'登錄出貨',exact:true}).click();
  await expect(dispatchCard).toContainText('物流單號 00012345');
  await dispatchCard.getByText('物流單號更正紀錄',{exact:true}).click();
  await dispatchCard.getByLabel('更正後物流單號',{exact:true}).fill('00012346');
  await dispatchCard.getByLabel('更正原因',{exact:true}).fill('核對託運單');
  await dispatchCard.getByRole('button',{name:'確認更正物流單號',exact:true}).click();
  await expect(dispatchCard).toContainText('物流單號 00012346');
  await dispatchCard.getByText('物流單號更正紀錄',{exact:true}).click();
  await expect(dispatchCard).toContainText('00012345 → 00012346 · 核對託運單');
  const trackingExport=historyAdminPage.waitForEvent('download');
  await dispatchCard.getByRole('button',{name:'下載物流單號更正 CSV',exact:true}).click();
  const trackingFile=await trackingExport;
  expect(trackingFile.suggestedFilename()).toBe(`product-tracking-corrections-${packingDispatch}.csv`);
  const trackingChunks=[];
  for await(const chunk of await trackingFile.createReadStream()) trackingChunks.push(chunk);
  const trackingRows=parseCSVMatrix(Buffer.concat(trackingChunks).toString('utf8').replace(/^\uFEFF/,''));
  expect(trackingRows).toHaveLength(2);
  expect(trackingRows[1][0]).toBe(packingDispatch);
  expect(trackingRows[1][1]).toMatch(/^[0-9a-f-]{36}$/i);
  expect(trackingRows[1].slice(2,5)).toEqual(['00012345','00012346','核對託運單']);
  expect(trackingRows[1][5]).toBeTruthy();
  const correctionSearch=dispatchCard.getByRole('searchbox',{name:'搜尋更正前後的完整物流單號',exact:true});
  const filteredTrackingButton=dispatchCard.getByRole('button',{name:'下載篩選後物流單號更正 CSV',exact:true});
  const correctionList=dispatchCard.getByRole('list',{name:'物流單號更正紀錄列表',exact:true});
  await correctionSearch.fill('12345');
  await expect(filteredTrackingButton).toBeDisabled();
  await correctionSearch.fill('00012345');
  await expect(correctionList.getByRole('listitem')).toHaveCount(1);
  await correctionSearch.fill('00012346');
  await expect(correctionList.getByRole('listitem')).toHaveCount(1);
  const correctedAt=await correctionList.locator('time').getAttribute('datetime');
  const correctedDay=new Intl.DateTimeFormat('sv-SE',{
    timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',
  }).format(new Date(correctedAt));
  const correctionFrom=dispatchCard.getByLabel('更正起日（台北時間）',{exact:true});
  const correctionThrough=dispatchCard.getByLabel('更正迄日（台北時間）',{exact:true});
  await correctionFrom.fill(correctedDay);
  await correctionThrough.fill('2000-01-01');
  await expect(filteredTrackingButton).toBeDisabled();
  await correctionThrough.fill(correctedDay);
  await expect(filteredTrackingButton).toBeEnabled();
  const operationSearch=dispatchCard.getByRole('searchbox',{name:'完整更正操作編號',exact:true});
  const correctionOperationId=trackingRows[1][1];
  await operationSearch.fill(correctionOperationId.slice(0,-1));
  await expect(filteredTrackingButton).toBeDisabled();
  await operationSearch.fill(correctionOperationId.toUpperCase());
  await expect(correctionList.locator('code')).toHaveText(correctionOperationId);
  const filteredTrackingDownload=historyAdminPage.waitForEvent('download');
  await filteredTrackingButton.click();
  const filteredTrackingFile=await filteredTrackingDownload;
  expect(filteredTrackingFile.suggestedFilename()).toMatch(/-filtered\.csv$/);
  const filteredTrackingChunks=[];
  for await(const chunk of await filteredTrackingFile.createReadStream()) filteredTrackingChunks.push(chunk);
  expect(parseCSVMatrix(Buffer.concat(filteredTrackingChunks).toString('utf8').replace(/^\uFEFF/,''))).toEqual(trackingRows);
  await dispatchCard.getByRole('button',{name:'重設更正紀錄篩選',exact:true}).click();
  await expect(correctionSearch).toHaveValue('');
  await expect(operationSearch).toHaveValue('');
  await expect(correctionFrom).toHaveValue('');
  await expect(correctionThrough).toHaveValue('');


  await expect(dispatchCard.getByRole('heading',{name:'揀貨明細'})).toHaveCount(0);
  await expect(dispatchCard.getByRole('button',{name:'取消兌換',exact:true})).toHaveCount(0);

  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await cancelCardForPacking.getByRole('button',{name:'取消兌換',exact:true}).click();
  await expect(cancelCardForPacking).toContainText('已取消');
  await expect(cancelCardForPacking.getByRole('button',{name:'查看配送資料',exact:true})).toHaveCount(0);
  expect(packingBalance()).toBe(210);
  expect(sql(`select available_quantity from public.enterprise_reward_stock_v2
    where receipt_id in ('${packingItems[0].receipt}','${packingItems[1].receipt}') order by available_quantity`)).toBe('2\n3');

  const oldTrackingLookup=packingQueue.getByRole('textbox',{name:'合併兌換編號或物流單號',exact:true});
  await oldTrackingLookup.fill('00012345');
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();
  await expect(packingQueue.locator('article')).toHaveCount(1);
  await expect(dispatchCard).toContainText('物流單號 00012346');
  await expect(correctionSearch).toHaveValue('00012345');
  await expect(correctionList.getByRole('listitem')).toHaveText(/00012345 → 00012346 · 核對託運單/);
  await oldTrackingLookup.fill('00012346');
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();
  await expect(packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true})).toBeEnabled();
  await expect(correctionSearch).not.toBeVisible();
  await oldTrackingLookup.fill('');
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();

  await packingPage.getByRole('button',{name:'查詢兌換紀錄',exact:true}).click();
  const packingHistory=packingPage.locator('section').filter({has:packingPage.getByRole('heading',{name:'我的商品兌換',exact:true})});
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingDispatch})).toContainText('物流單號 00012346');
  await packingPage.bringToFront();
  await packingPage.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:'http://127.0.0.1:3301'});
  const dispatchedOrder=packingHistory.getByRole('listitem').filter({hasText:packingDispatch});
  await dispatchedOrder.getByRole('button',{name:'複製物流單號',exact:true}).click();
  await expect(dispatchedOrder.getByRole('status')).toHaveText('已複製物流單號。');
  expect(await packingPage.evaluate(()=>navigator.clipboard.readText())).toBe('00012346');
  await dispatchedOrder.getByRole('button',{name:'複製訂單編號',exact:true}).click();
  await expect(dispatchedOrder.getByRole('status')).toHaveText('已複製訂單編號。');
  expect(await packingPage.evaluate(()=>navigator.clipboard.readText())).toBe(packingDispatch);
  console.log('PASS: mobile member copies order and tracking references including leading zeros');

  await expect(packingHistory.getByRole('listitem').filter({hasText:packingCancel})).toContainText('已取消');
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingCancel})).toContainText('已退回 90 共享點');
  await expect(packingHistory.getByText('台北市測試路 1 號',{exact:true})).toHaveCount(0);
  const orderLookup=packingHistory.getByLabel('商品兌換訂單編號',{exact:true});
  const searchOrders=packingHistory.getByRole('button',{name:'查詢兌換紀錄',exact:true});
  await orderLookup.fill('invalid');
  await searchOrders.click();
  await expect(packingHistory.getByRole('status')).toHaveText('請輸入完整的商品兌換訂單編號。');
  await orderLookup.fill(packingCancel);
  await searchOrders.click();
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingCancel})).toContainText('已退回 90 共享點');
  const exactOrderEndpoint='**/rest/v1/rpc/member_enterprise_product_order_history_v3';
  await packingPage.route(exactOrderEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic order history error'}}),{times:1});
  await searchOrders.click();
  await expect(packingHistory.getByText('無法讀取兌換紀錄，請稍後再試。',{exact:true})).toBeVisible();
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingCancel})).toContainText('已退回 90 共享點');
  await searchOrders.click();
  await expect(packingHistory.getByText('無法讀取兌換紀錄，請稍後再試。',{exact:true})).toHaveCount(0);
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingCancel})).toContainText('已退回 90 共享點');

  await expect(packingHistory.getByText(`訂單編號 ${packingDispatch}`,{exact:true})).toHaveCount(0);
  await orderLookup.fill(randomUUID());
  await searchOrders.click();
  await expect(packingHistory.getByRole('status')).toHaveText('查無這筆商品兌換紀錄。');
  await packingHistory.getByRole('button',{name:'查看近期兌換',exact:true}).click();
  await expect(orderLookup).toHaveValue('');
  await expect(packingHistory.getByText(`訂單編號 ${packingDispatch}`,{exact:true})).toBeVisible();
  expect(sql(`set role authenticated;
    select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select count(*) from public.member_enterprise_product_order_history_v3('${packingCancel}');`).split('\n').at(-1)).toBe('0');
  expect(sql(`select has_function_privilege('anon','public.member_enterprise_product_order_history_v3(uuid)','execute');`)).toBe('f');
  console.log('PASS: mobile exact product order lookup preserves refunds and rejects unrelated orders');
  expect(sql(`begin;
    do $fixture$
    declare
      v_reward uuid;
      v_order uuid;
      v_reservation uuid;
    begin
      select r.reward_id into strict v_reward from private.enterprise_product_order_lines_v2 l
      join public.enterprise_stock_reservations_v2 r on r.id=l.reservation_id
      where l.order_id='${packingCancel}' limit 1;
      for i in 1..50 loop
        insert into private.enterprise_product_orders_v2(user_id,request_id,items,created_at)
        values('${packingMember.id}',gen_random_uuid(),'[]',now()+interval '1 day') returning id into v_order;
        insert into private.enterprise_product_delivery_v2(order_id,recipient,phone,address,fee_ntd)
        values(v_order,'Synthetic recipient','0912345678','Synthetic address',0);
        insert into public.enterprise_stock_reservations_v2(user_id,request_id,reward_id,quantity)
        values('${packingMember.id}',gen_random_uuid(),v_reward,1) returning id into v_reservation;
        insert into private.enterprise_product_points_v2(reservation_id,points,points_expires_at)
        values(v_reservation,30,now()+interval '1 year');
        insert into private.enterprise_product_order_lines_v2(order_id,reservation_id) values(v_order,v_reservation);
      end loop;
    end;
    $fixture$;
    set local role authenticated;
    select set_config('request.jwt.claims','{"sub":"${packingMember.id}","role":"authenticated"}',true);
    select count(*) from public.member_enterprise_product_order_history_v2() where order_id='${packingCancel}';
    select count(*) from public.member_enterprise_product_order_history_v3('${packingCancel}');
    with first_page as (
      select * from public.member_enterprise_product_order_history_page_v2(null,null)
    ), boundary as (
      select created_at,order_id from first_page order by created_at desc,order_id offset 49 limit 1
    )
    select count(*) from boundary b cross join lateral
      public.member_enterprise_product_order_history_page_v2(b.created_at,b.order_id) p
    where p.order_id in ('${packingCancel}','${packingDispatch}');
    rollback;`).split('\n').slice(-4,-1)).toEqual(['0','1','2']);
  console.log('PASS: exact product order lookup finds orders beyond the 50 most recent records');
  const orderHistoryPageEndpoint='**/rest/v1/rpc/member_enterprise_product_order_history_page_v2';
  let firstPageOrders;
  let secondPageOrder;
  await packingPage.route(orderHistoryPageEndpoint,async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBeTruthy();
    const orders=await response.json();
    const sample=orders.find(order=>order.order_id===packingCancel);
    expect(sample).toBeTruthy();
    secondPageOrder=orders.find(order=>order.order_id===packingDispatch);
    expect(secondPageOrder).toBeTruthy();
    firstPageOrders=Array.from({length:51},(_,index)=>({
      ...sample,order_id:randomUUID(),title:`Synthetic page-one order ${index+1}`,
    }));
    await route.fulfill({response,json:firstPageOrders});
  },{times:1});
  await searchOrders.click();
  const pagination=packingHistory.getByRole('navigation',{name:'商品兌換紀錄分頁',exact:true});
  const nextOrderPage=pagination.getByRole('button',{name:'下一頁',exact:true});
  const previousOrderPage=pagination.getByRole('button',{name:'上一頁',exact:true});
  const firstPageTail=packingHistory.getByRole('heading',{name:'Synthetic page-one order 50',exact:true});
  await expect(firstPageTail).toBeVisible();
  await expect(packingHistory.getByRole('heading',{name:'Synthetic page-one order 51',exact:true})).toHaveCount(0);
  const attemptedCursors=[];
  await packingPage.route(orderHistoryPageEndpoint,route=>{
    attemptedCursors.push(route.request().postDataJSON());
    return route.fulfill({status:503,json:{message:'Synthetic next-page read failure'}});
  },{times:1});
  await nextOrderPage.click();
  await expect(packingHistory.getByText('無法讀取兌換紀錄，請稍後再試。',{exact:true})).toBeVisible();
  await expect(pagination).toContainText('第 1 頁');
  await expect(firstPageTail).toBeVisible();
  await packingPage.route(orderHistoryPageEndpoint,route=>{
    attemptedCursors.push(route.request().postDataJSON());
    return route.fulfill({json:[secondPageOrder]});
  },{times:1});
  await nextOrderPage.click();
  await expect(pagination).toContainText('第 2 頁');
  await expect(packingHistory.getByText(`訂單編號 ${packingDispatch}`,{exact:true})).toBeVisible();
  const expectedCursor={p_before:firstPageOrders[49].created_at,p_after_id:firstPageOrders[49].order_id};
  expect(attemptedCursors).toEqual([expectedCursor,expectedCursor]);
  await expect(nextOrderPage).toBeDisabled();
  await packingPage.route(orderHistoryPageEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic previous-page read failure'}}),{times:1});
  await previousOrderPage.click();
  await expect(packingHistory.getByText('無法讀取兌換紀錄，請稍後再試。',{exact:true})).toBeVisible();
  await expect(pagination).toContainText('第 2 頁');
  await expect(packingHistory.getByText(`訂單編號 ${packingDispatch}`,{exact:true})).toBeVisible();
  await previousOrderPage.click();
  await expect(pagination).toHaveCount(0);
  await expect(packingHistory.getByText(`訂單編號 ${packingCancel}`,{exact:true})).toBeVisible();
  console.log('PASS: mobile product order pagination retains the loaded page on failure and retries the same cursor');


  const cancelledOrder=packingHistory.getByRole('listitem').filter({hasText:packingCancel});
  await cancelledOrder.getByText('商品與退件明細',{exact:true}).click();
  const cancelledLines=cancelledOrder.getByRole('list',{name:'商品兌換明細',exact:true});
  await expect(cancelledLines.getByRole('listitem')).toHaveText([
    'Packing fixture A · 原兌換 2 件 · 扣除 60 共享點',
    'Packing fixture B · 原兌換 1 件 · 扣除 30 共享點',
  ]);
  const lineItemsEndpoint='**/rest/v1/rpc/member_product_order_items_v2';
  const refreshLineItems=cancelledOrder.getByRole('button',{name:'重新讀取商品明細',exact:true});
  await packingPage.route(lineItemsEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic line item read failure'}}),{times:1});
  await refreshLineItems.click();
  await expect(cancelledOrder.getByText('目前無法更新商品明細，請再試一次。',{exact:true})).toBeVisible();
  await expect(cancelledLines.getByRole('listitem')).toHaveCount(2);
  await packingPage.route(lineItemsEndpoint,
    route=>route.fulfill({status:401,json:{message:'Synthetic expired session'}}),{times:1});
  await refreshLineItems.click();
  await expect(cancelledOrder.getByText('目前無法更新商品明細，請再試一次。',{exact:true})).toBeVisible();
  await expect(cancelledLines).toHaveCount(0);
  await refreshLineItems.click();
  await expect(cancelledLines.getByRole('listitem')).toHaveCount(2);

  expect(sql(`set role authenticated;
    select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select count(*) from public.member_product_order_items_v2('${packingCancel}');`).split('\n').at(-1)).toBe('0');
  expect(sql(`select has_function_privilege('anon','public.member_product_order_items_v2(uuid)','execute');`)).toBe('f');
  const deliveryPanel=dispatchCard.getByRole('region',{name:'配送異常處理',exact:true});
  await deliveryPanel.getByLabel('處理紀錄',{exact:true}).fill('運送退回中');
  await deliveryPanel.getByRole('button',{name:'儲存配送紀錄',exact:true}).click();
  await expect(dispatchCard).toContainText('配送異常');
  await deliveryPanel.getByLabel('配送處理',{exact:true}).selectOption('return_received');
  await deliveryPanel.getByLabel('處理紀錄',{exact:true}).fill('整箱已收回');
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await deliveryPanel.getByRole('button',{name:'儲存配送紀錄',exact:true}).click();
  await expect(dispatchCard).toContainText('已收回退件，待驗收');
  await deliveryPanel.getByLabel('退件驗收結果',{exact:true}).selectOption('return_inspected');
  await expect(deliveryPanel.getByText('PACK-A · 2 件 · 2099-12-31',{exact:true})).toBeVisible();
  await deliveryPanel.getByRole('checkbox',{name:'Packing fixture B',exact:true}).check();
  await deliveryPanel.getByLabel('處理紀錄',{exact:true}).fill('A 留待處置，B 合格');
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await deliveryPanel.getByRole('button',{name:'完成退件驗收',exact:true}).click();
  await expect(dispatchCard).toContainText('退件結案，已按驗收結果回補');
  await expect(deliveryPanel).toContainText('Packing fixture A · 留待處置');
  await expect(deliveryPanel).toContainText('Packing fixture B · 已回補');
  expect(packingBalance()).toBe(300);
  expect(sql(`select available_quantity from public.enterprise_reward_stock_v2
    where receipt_id in ('${packingItems[0].receipt}','${packingItems[1].receipt}') order by available_quantity`)).toBe('2\n4');
  await packingPage.getByRole('button',{name:'查詢兌換紀錄',exact:true}).click();
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingDispatch})).toContainText('退件已結案，共享點已按原效期退回');
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingDispatch})).toContainText('已退回 90 共享點');
  await expect(packingHistory.getByText('A 留待處置，B 合格',{exact:true})).toHaveCount(0);

  await packingPage.reload();
  const packingPartial=await submitPackingOrder();
  const installmentReconciliation=()=>JSON.parse(sql(`
    select json_agg(json_build_array(r.batch, r.quantity, -spend.points, r.returned, r.restocked,
      refunds.entries, refunds.points, refunds.original_expiry, stock.available_quantity) order by r.batch)
    from private.enterprise_product_return_quantities_v2 r
    join public.enterprise_reward_stock_v2 stock on stock.receipt_id=r.batch_id
    join public.point_transactions spend on spend.source_id=r.reservation_id
      and spend.source_type='enterprise_product_spend_v2' and spend.tx_type='spend'
      and spend.user_id='${packingMember.id}'
    cross join lateral (
      select count(t.source_id) as entries, coalesce(sum(t.points),0) as points,
        coalesce(bool_and(t.expires_at is not distinct from spend.expires_at),true) as original_expiry
      from private.enterprise_product_return_items_v2 item
      join public.point_transactions t on t.source_id=item.id
        and t.source_type='enterprise_product_installment_refund_v2' and t.tx_type='adjust'
        and t.user_id=spend.user_id
      where (item.reservation_id,item.batch_source,item.batch_id)=(r.reservation_id,r.batch_source,r.batch_id)
    ) refunds
    where r.order_id='${packingPartial}'
  `));
  const stockBeforeReturn=installmentReconciliation();
  expect(stockBeforeReturn).toEqual([
    ['PACK-A',2,60,0,0,0,0,true,0],
    ['PACK-B',1,30,0,0,0,0,true,3],
  ]);
  expect(packingBalance()).toBe(210);
  await historyAdminPage.reload();
  const partialCard=packingQueue.locator('article').filter({hasText:packingPartial});
  await partialCard.getByLabel('物流單號',{exact:true}).fill('PARTIAL-001');
  await partialCard.getByRole('button',{name:'登錄出貨',exact:true}).click();
  const partialPanel=partialCard.getByRole('region',{name:'配送異常處理',exact:true});
  await partialPanel.getByLabel('配送處理',{exact:true}).selectOption('delivered');
  await partialPanel.getByLabel('處理紀錄',{exact:true}).fill('核對物流簽收');
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await partialPanel.getByRole('button',{name:'儲存配送紀錄',exact:true}).click();
  await expect(partialCard).toContainText('已確認送達');
  await packingPage.getByRole('button',{name:'查詢兌換紀錄',exact:true}).click();
  await expect(packingHistory.getByRole('listitem').filter({hasText:packingPartial})).toContainText('已確認送達');
  await expect(packingHistory.getByText('核對物流簽收',{exact:true})).toHaveCount(0);
  const issueOrder=packingHistory.getByRole('listitem').filter({hasText:packingPartial});
  await issueOrder.getByText('回報配送問題',{exact:true}).click();
  await issueOrder.getByLabel('配送問題說明',{exact:true}).fill('部分商品需要退回');
  const historyEndpoint='**/rest/v1/rpc/member_enterprise_product_order_history_page_v2';
  const refreshHistory=packingHistory.getByRole('button',{name:'重新讀取目前訂單紀錄',exact:true});
  const issueNote=issueOrder.getByLabel('配送問題說明',{exact:true});
  const submitIssue=issueOrder.getByRole('button',{name:'送出配送回報',exact:true});
  await packingPage.route(historyEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic history unavailable'}}),{times:1});
  await refreshHistory.click();
  await expect(packingHistory.getByText('無法讀取兌換紀錄，請稍後再試。',{exact:true})).toBeVisible();
  await expect(submitIssue).toBeDisabled();
  await expect(issueNote).toHaveValue('部分商品需要退回');
  await refreshHistory.click();
  await expect(submitIssue).toBeEnabled();
  await expect(issueNote).toHaveValue('部分商品需要退回');
  const issueEndpoint='**/rest/v1/rpc/member_report_product_delivery_issue_v2';
  let savedReport;
  await packingPage.route(issueEndpoint,async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBeTruthy();
    savedReport=route.request().postDataJSON();
    await route.abort();
  },{times:1});
  await issueOrder.getByRole('button',{name:'送出配送回報',exact:true}).click();
  await expect(issueOrder.getByRole('status')).toContainText('可重送相同內容');
  await expect(issueOrder.getByLabel('配送問題說明',{exact:true})).toHaveValue('部分商品需要退回');
  await packingPage.route(historyEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic readback unavailable'}}),{times:1});
  const reportRetry=packingPage.waitForRequest(issueEndpoint);
  await issueOrder.getByRole('button',{name:'送出配送回報',exact:true}).click();
  expect((await reportRetry).postDataJSON()).toEqual(savedReport);
  await expect(issueOrder.getByRole('status')).toHaveText('已送出配送問題回報。');
  await expect(packingHistory.getByText('無法讀取兌換紀錄，請稍後再試。',{exact:true})).toBeVisible();
  expect(sql(`select count(*) from private.enterprise_product_delivery_events_v2
    where order_id='${packingPartial}' and operation_id='${savedReport.p_operation}';`)).toBe('1');
  await packingPage.getByRole('button',{name:'查詢兌換紀錄',exact:true}).click();
  console.log('PASS: member delivery report retries one operation and confirms success after failed readback');
  await expect(issueOrder).toContainText('配送異常，協會處理中');
  await packingPage.route(historyEndpoint,
    route=>route.fulfill({status:401,json:{message:'Synthetic expired session'}}),{times:1});
  await refreshHistory.click();
  await expect(packingHistory.getByText('請登入查詢兌換紀錄。',{exact:true})).toBeVisible();
  await expect(issueOrder).toHaveCount(0);
  await packingHistory.getByRole('button',{name:'查詢兌換紀錄',exact:true}).click();
  await expect(issueOrder).toContainText('配送異常，協會處理中');

  await historyAdminPage.reload();
  await expect(partialPanel).toContainText('部分商品需要退回');
  await packingQueue.getByRole('combobox',{name:'處理狀態',exact:true}).selectOption('unacknowledged');
  await packingQueue.getByRole('textbox',{name:'合併兌換編號或物流單號',exact:true}).fill('PARTIAL-001');
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();
  await expect(packingQueue.locator('article')).toHaveCount(1);
  await partialPanel.getByRole('button',{name:'確認受理配送異常',exact:true}).click();
  await expect(partialCard).toHaveCount(0);
  await packingQueue.getByRole('combobox',{name:'處理狀態',exact:true}).selectOption('exceptions');
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();
  await expect(partialPanel).toContainText('協會已受理');
  await packingQueue.getByRole('combobox',{name:'處理狀態',exact:true}).selectOption('all');
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();
  await expect(packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true})).toBeEnabled();
  const installment = partialPanel.getByRole('form', {name:'分次退件驗收',exact:true});
  const batchA = installment.getByRole('group', {name:'Packing fixture A · PACK-A',exact:true});
  const batchB = installment.getByRole('group', {name:'Packing fixture B · PACK-B',exact:true});
  await batchA.getByLabel('本次收回件數',{exact:true}).fill('1');
  await batchA.getByLabel('其中合格回補件數',{exact:true}).fill('1');
  await installment.getByLabel('本次驗收紀錄',{exact:true}).fill('A 第一件已收回並通過驗收');
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  const returnEndpoint = '**/rest/v1/rpc/admin_record_product_return_installment_v2';
  await historyAdminPage.route(returnEndpoint,async route => {
    const responses = await Promise.all([route.fetch(),route.fetch()]);
    await route.fulfill({response:responses[0]});
    expect(responses.map(response => response.ok())).toEqual([true,true]);
  },{times:1});
  await installment.getByRole('button',{name:'登錄本次退件',exact:true}).click();
  await expect(partialCard).toContainText('分次退件處理中');
  await expect(batchA).toContainText('已退回 1 件 · 剩餘可退 1 件 · 已回補 1 件');
  expect(packingBalance()).toBe(240);
  expect(installmentReconciliation()).toEqual([
    ['PACK-A',2,60,1,1,1,30,true,1],
    ['PACK-B',1,30,0,0,0,0,true,3],
  ]);
  expect(sql(`select available_quantity from public.enterprise_reward_stock_v2
    where receipt_id in ('${packingItems[0].receipt}','${packingItems[1].receipt}') order by available_quantity`)).toBe('1\n3');

  await packingPage.getByRole('button',{name:'查詢兌換紀錄',exact:true}).click();
  const partialHistory=packingHistory.getByRole('listitem').filter({hasText:packingPartial});
  await expect(partialHistory).toContainText('分次退件處理中');
  await expect(partialHistory).toContainText('已退回 30 共享點');
  const refundedItems=partialHistory.getByRole('list',{name:'退點商品明細',exact:true});
  await expect(refundedItems.getByRole('listitem')).toHaveCount(1);
  await expect(refundedItems).toHaveText('Packing fixture A · 1 件 · 退回 30 共享點');
  await partialHistory.getByText('商品與退件明細',{exact:true}).click();
  const partialLines=partialHistory.getByRole('list',{name:'商品兌換明細',exact:true});
  await expect(partialLines.getByRole('listitem')).toHaveText([
    'Packing fixture A · 原兌換 2 件 · 扣除 60 共享點 · 已退回 1 件 · 剩餘可退 1 件',
    'Packing fixture B · 原兌換 1 件 · 扣除 30 共享點 · 已退回 0 件 · 剩餘可退 1 件',
  ]);
  await partialHistory.getByText('配送與退件紀錄',{exact:true}).click();
  const timeline=partialHistory.getByRole('list',{name:'配送與退件時間軸',exact:true});
  await expect(timeline).toContainText('協會已驗收本次退件');
  console.log('PASS: mobile member can reconcile cross-enterprise order lines, original points and partial returns; an unrelated account cannot read them');

  await batchA.getByLabel('本次收回件數',{exact:true}).fill('1');
  await batchB.getByLabel('本次收回件數',{exact:true}).fill('1');
  await batchB.getByLabel('其中合格回補件數',{exact:true}).fill('1');
  await installment.getByLabel('本次驗收紀錄',{exact:true}).fill('A 第二件留待處置，B 合格');
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await installment.getByRole('button',{name:'登錄本次退件',exact:true}).click();
  await expect(partialCard).toContainText('退件全部結案');
  await expect(batchA).toContainText('已退回 2 件 · 剩餘可退 0 件 · 已回補 1 件');
  await expect(batchB).toContainText('已退回 1 件 · 剩餘可退 0 件 · 已回補 1 件');
  expect(packingBalance()).toBe(300);
  expect(installmentReconciliation()).toEqual([
    ['PACK-A',2,60,2,1,2,60,true,1],
    ['PACK-B',1,30,1,1,1,30,true,4],
  ]);
  console.log('PASS: cross-enterprise checkout, dispatch and two return installments reconcile stock, original point expiration and duplicate submission');
  expect(sql(`select available_quantity from public.enterprise_reward_stock_v2
    where receipt_id in ('${packingItems[0].receipt}','${packingItems[1].receipt}') order by available_quantity`)).toBe('1\n4');

  await packingPage.getByRole('button',{name:'查詢兌換紀錄',exact:true}).click();
  await intakePanel.getByRole('button',{name:'讀取商品承諾及批次',exact:true}).click();
  await planSelect.selectOption(packingItems[0].plan);
  const auditReceiptRow=intakePanel.getByRole('listitem').filter({hasText:packingItems[0].receipt});
  await auditReceiptRow.getByText('查看批次庫存異動',{exact:true}).click();
  await auditReceiptRow.getByRole('button',{name:'讀取庫存異動',exact:true}).click();
  await expect(auditReceiptRow.getByText('原入庫 4 件 · 目前未分配 1 件',{exact:true})).toBeVisible();
  const adminStockRows=auditReceiptRow.getByRole('list',{name:'批次庫存異動',exact:true}).getByRole('listitem');
  await expect(adminStockRows.filter({hasText:packingPartial})).toContainText('原分配 2 件 · 取消釋回 0 件 · 退回 2 件 · 合格回補 1 件');
  await expect(adminStockRows.filter({hasText:packingCancel})).toContainText('取消釋回 2 件');
  const batchStockDownload=historyAdminPage.waitForEvent('download');
  await auditReceiptRow.getByRole('button',{name:'下載庫存異動 CSV',exact:true}).click();
  const batchStockFile=await batchStockDownload;
  expect(batchStockFile.suggestedFilename()).toBe(`product-stock-audit-${packingItems[0].receipt}.csv`);
  const batchStockChunks=[];
  for await(const chunk of await batchStockFile.createReadStream()) batchStockChunks.push(chunk);
  const batchStockRows=parseCSVMatrix(Buffer.concat(batchStockChunks).toString('utf8').replace(/^\uFEFF/,''));
  expect(batchStockRows.find(row=>row[2]===packingPartial).slice(4)).toEqual(['2','0','2','1']);
  const movementFilter=auditReceiptRow.getByRole('combobox',{name:'異動類型',exact:true});
  const orderMovementSearch=auditReceiptRow.getByRole('searchbox',{name:'篩選異動的完整訂單編號',exact:true});
  await movementFilter.selectOption('returned-without-restock');
  const nonRestockedOrders=batchStockRows.slice(1)
    .filter(row=>Number(row[6])>Number(row[7]))
    .map(row=>row[2] || row[1]);
  expect(nonRestockedOrders).toContain(packingPartial);
  expect(nonRestockedOrders).not.toContain(packingCancel);
  await expect(adminStockRows.locator('code')).toHaveText(nonRestockedOrders);
  await orderMovementSearch.fill(packingCancel.toUpperCase());
  await expect(auditReceiptRow.getByText('沒有符合篩選的異動。',{exact:true})).toBeVisible();
  const filteredStockButton=auditReceiptRow.getByRole('button',{name:'下載篩選後庫存異動 CSV',exact:true});
  await expect(filteredStockButton).toBeDisabled();
  await expect(auditReceiptRow.getByText(/^篩選小計/)).toHaveCount(0);
  await movementFilter.selectOption('released');
  await expect(adminStockRows).toHaveCount(1);
  await expect(adminStockRows.first()).toContainText(packingCancel);
  const allocationDate=await adminStockRows.first().locator('time').getAttribute('datetime');
  const allocationDay=new Intl.DateTimeFormat('sv-SE',{
    timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',
  }).format(new Date(allocationDate));
  const fromDate=auditReceiptRow.getByLabel('分配起日（台北時間）',{exact:true});
  const throughDate=auditReceiptRow.getByLabel('分配迄日（台北時間）',{exact:true});
  await fromDate.fill(allocationDay);
  await throughDate.fill('2000-01-01');
  await expect(auditReceiptRow.getByText('分配迄日須等於或晚於起日。',{exact:true})).toBeVisible();
  await expect(filteredStockButton).toBeDisabled();
  await throughDate.fill(allocationDay);
  await expect(adminStockRows).toHaveCount(1);
  const filteredStockDownload=historyAdminPage.waitForEvent('download');
  await filteredStockButton.click();
  const filteredStockFile=await filteredStockDownload;
  expect(filteredStockFile.suggestedFilename()).toMatch(/-filtered\.csv$/);
  const filteredStockChunks=[];
  for await(const chunk of await filteredStockFile.createReadStream()) filteredStockChunks.push(chunk);
  const filteredStockRows=parseCSVMatrix(Buffer.concat(filteredStockChunks).toString('utf8').replace(/^\uFEFF/,''));
  expect(filteredStockRows.slice(1).map(row=>[row[2],row[5]])).toEqual([[packingCancel,'2']]);
  await expect(auditReceiptRow.getByText(/^篩選小計/)).toHaveText(
    '篩選小計 · 原分配 2 件 · 取消釋回 2 件 · 退回 0 件 · 合格回補 0 件 · 退回未回補 0 件'
  );
  await expect(auditReceiptRow.getByRole('region',{name:'批次庫存對帳',exact:true})).toContainText('依異動紀錄推算未分配 1 件');
  await auditReceiptRow.getByRole('button',{name:'重設異動篩選',exact:true}).click();
  await expect(fromDate).toHaveValue('');
  await expect(throughDate).toHaveValue('');
  await expect(auditReceiptRow.getByText(/^篩選小計/)).toHaveCount(0);
  await expect(adminStockRows.filter({hasText:packingPartial})).toBeVisible();
  await expect(adminStockRows.filter({hasText:packingCancel})).toBeVisible();
  console.log('PASS: batch movement filters export matching rows and preserve full reconciliation');
  const stockReconciliation=auditReceiptRow.getByRole('region',{name:'批次庫存對帳',exact:true});
  await expect(stockReconciliation.getByText('依異動紀錄推算未分配 1 件',{exact:true})).toBeVisible();
  await expect(stockReconciliation.getByRole('status')).toHaveText('推算與目前未分配件數一致。');
  await historyAdminPage.route('**/rest/v1/rpc/admin_product_batch_stock_audit_v2',async route=>{
    const response=await route.fetch();
    const data=await response.json();
    await route.fulfill({response,json:{...data,available:2}});
  },{times:1});
  await auditReceiptRow.getByRole('button',{name:'讀取庫存異動',exact:true}).click();
  await expect(stockReconciliation.getByRole('status')).toHaveText('目前未分配比推算多 1 件，請核對異動紀錄。');
  const stockReconciliationDownload=historyAdminPage.waitForEvent('download');
  await stockReconciliation.getByRole('button',{name:'下載批次對帳 CSV',exact:true}).click();
  const stockReconciliationFile=await stockReconciliationDownload;
  const stockReconciliationChunks=[];
  for await(const chunk of await stockReconciliationFile.createReadStream()) stockReconciliationChunks.push(chunk);
  const stockReconciliationRows=parseCSVMatrix(Buffer.concat(stockReconciliationChunks).toString('utf8').replace(/^\uFEFF/,''));
  expect(stockReconciliationRows[1].slice(-4)).toEqual(['1','2','目前較多','1']);
  console.log('PASS: admin batch reconciliation compares recorded stock with movements and exports differences');

  expect(sql(`set role authenticated;
    select set_config('request.jwt.claims','{"sub":"${packingMember.id}","role":"authenticated"}',false);
    do $$ begin
      begin
        perform public.admin_product_order_source_batches_v3('${packingPartial}');
        raise exception 'Expected source batch admin_required';
      exception when raise_exception then
        if sqlerrm <> 'admin_required' then raise; end if;
      end;
      perform public.admin_product_batch_stock_audit_v2('${packingItems[0].receipt}');
      raise exception 'Expected admin_required';
    exception when raise_exception then
      if sqlerrm <> 'admin_required' then raise; end if;
    end $$;
    select 'denied';`).split('\n').at(-1)).toBe('denied');
  console.log('PASS: admin batch stock audit reconciles cancelled allocations and partial restocking with CSV');
  await adminStockRows.filter({hasText:packingPartial}).getByRole('button',{name:'查閱兌換訂單',exact:true}).click();
  await expect(packingQueue.getByRole('heading',{name:'企業商品兌換',exact:true})).toBeFocused();
  await expect(packingQueue.getByRole('textbox',{name:'合併兌換編號或物流單號',exact:true})).toHaveValue(packingPartial);
  await expect(packingQueue.getByRole('combobox',{name:'處理狀態',exact:true})).toHaveValue('all');
  await expect(packingQueue.locator('article')).toHaveCount(1);
  await expect(packingQueue.locator('article')).toContainText('退件全部結案');
  await expect(stockReconciliation.getByRole('status')).toContainText('多 1 件');
  await adminStockRows.filter({hasText:packingCancel}).getByRole('button',{name:'查閱兌換訂單',exact:true}).click();
  await expect(packingQueue.locator('article')).toHaveCount(1);
  await expect(packingQueue.locator('article')).toContainText('已取消');
  console.log('PASS: admin batch movements open their completed return or cancelled order without clearing the audit');
  const sourceOrder=packingQueue.locator('article');
  await sourceOrder.getByText('查看訂單來源批次',{exact:true}).click();
  await sourceOrder.getByRole('button',{name:'讀取訂單來源批次',exact:true}).click();
  const sourceBatches=sourceOrder.getByRole('list',{name:'訂單來源批次',exact:true});
  await expect(sourceBatches.getByRole('listitem')).toHaveCount(2);
  await expect(sourceOrder.getByText('原分配共 3 件 · 退回共 0 件 · 合格回補共 0 件 · 取消釋回共 3 件',{exact:true})).toBeVisible();
  await expect(sourceOrder.getByText('未退回或釋回共 0 件 · 退回未回補共 0 件',{exact:true})).toBeVisible();
  const cancelledSourceExport=historyAdminPage.waitForEvent('download');
  await sourceOrder.getByRole('button',{name:'下載訂單來源批次 CSV',exact:true}).click();
  const cancelledSourceFile=await cancelledSourceExport;
  const cancelledSourceChunks=[];
  for await(const chunk of await cancelledSourceFile.createReadStream()) cancelledSourceChunks.push(chunk);
  const cancelledSourceRows=parseCSVMatrix(Buffer.concat(cancelledSourceChunks).toString('utf8').replace(/^\uFEFF/,''));
  expect(cancelledSourceRows.slice(1).map(row=>[row[3],...row.slice(-6)])).toEqual([
    [packingItems[0].receipt,'2','0','0','2','0','0'],
    [packingItems[1].receipt,'1','0','0','1','0','0'],
  ]);
  console.log('PASS: cancelled order sources show actual released units separately from post-delivery restocking');

  await sourceBatches.getByRole('listitem').filter({hasText:packingItems[1].batch})
    .getByRole('button',{name:'查閱來源驗收批次',exact:true}).click();
  await expect(intakePanel.getByRole('heading',{name:'企業商品實體驗收入庫',exact:true})).toBeFocused();
  await expect(intakePanel.getByRole('searchbox',{name:'驗收批次編號',exact:true})).toHaveValue(packingItems[1].receipt);
  await expect(intakePanel.getByRole('listitem').filter({hasText:packingItems[1].receipt})).toBeVisible();
  const tracedReceipt=intakePanel.locator('li').filter({has:historyAdminPage.getByText(packingItems[1].receipt,{exact:true})});
  await expect(tracedReceipt.getByRole('searchbox',{name:'篩選異動的完整訂單編號',exact:true})).toHaveValue(packingCancel);
  const tracedMovements=tracedReceipt.getByRole('list',{name:'批次庫存異動',exact:true});
  await expect(tracedMovements.getByRole('listitem')).toHaveCount(1);
  await expect(tracedMovements.getByRole('listitem').first()).toContainText('取消釋回 1 件');
  await tracedReceipt.getByRole('button',{name:'重設異動篩選',exact:true}).click();
  await expect(tracedMovements).toContainText(packingPartial);
  await sourceBatches.getByRole('listitem').filter({hasText:packingItems[1].batch})
    .getByRole('button',{name:'查閱來源驗收批次',exact:true}).click();
  await expect(tracedReceipt.getByRole('searchbox',{name:'篩選異動的完整訂單編號',exact:true})).toHaveValue(packingCancel);
  await expect(tracedMovements.getByRole('listitem')).toHaveCount(1);
  await expect(sourceBatches.getByRole('listitem')).toHaveCount(2);
  console.log('PASS: admin can trace a cancelled order back to the exact enterprise receipt and keep the order open');
  const sourceOrderLookup=packingQueue.getByRole('textbox',{name:'合併兌換編號或物流單號',exact:true});
  await sourceOrderLookup.fill(packingPartial);
  await packingQueue.getByRole('button',{name:'查詢商品兌換',exact:true}).click();
  const returnedSourceOrder=packingQueue.locator('article').filter({hasText:packingPartial});
  const adminTimeline=returnedSourceOrder.getByRole('list',{name:'管理端配送與退件紀錄',exact:true});
  await expect(adminTimeline.getByRole('listitem').first()).toContainText('退件全部結案');
  const deliveryDownload=historyAdminPage.waitForEvent('download');
  await returnedSourceOrder.getByRole('button',{name:'下載配送與退件紀錄 CSV',exact:true}).click();
  const deliveryFile=await deliveryDownload;
  expect(deliveryFile.suggestedFilename()).toBe(`product-delivery-history-${packingPartial}.csv`);
  const deliveryChunks=[];
  for await(const chunk of await deliveryFile.createReadStream()) deliveryChunks.push(chunk);
  const deliveryRows=parseCSVMatrix(Buffer.concat(deliveryChunks).toString('utf8').replace(/^\uFEFF/,'')).slice(1);
  expect(deliveryRows).toHaveLength(await adminTimeline.getByRole('listitem').count());
  expect(deliveryRows.every(row=>row[0]===packingPartial && row[1] && row[3])).toBe(true);
  expect(deliveryRows[0][2]).toBe('退件全部結案');
  expect(deliveryRows.find(row=>row[2]==='登錄配送異常')?.[4]).toBeTruthy();
  const eventFilter=returnedSourceOrder.getByRole('combobox',{name:'配送與退件紀錄狀態',exact:true});
  await eventFilter.selectOption('delivery_exception');
  const exceptionRows=deliveryRows.filter(row=>row[2]==='登錄配送異常');
  await expect(adminTimeline.getByRole('listitem')).toHaveCount(exceptionRows.length);
  const filteredDeliveryDownload=historyAdminPage.waitForEvent('download');
  await returnedSourceOrder.getByRole('button',{name:'下載篩選後配送與退件紀錄 CSV',exact:true}).click();
  const filteredDeliveryFile=await filteredDeliveryDownload;
  expect(filteredDeliveryFile.suggestedFilename()).toBe(`product-delivery-history-${packingPartial}-delivery_exception.csv`);
  const filteredDeliveryChunks=[];
  for await(const chunk of await filteredDeliveryFile.createReadStream()) filteredDeliveryChunks.push(chunk);
  const filteredDeliveryRows=parseCSVMatrix(Buffer.concat(filteredDeliveryChunks).toString('utf8').replace(/^\uFEFF/,'')).slice(1);
  expect(filteredDeliveryRows).toEqual(exceptionRows);
  const eventTimestamp=await adminTimeline.locator('time').first().getAttribute('datetime');
  const eventDay=new Intl.DateTimeFormat('sv-SE',{
    timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',
  }).format(new Date(eventTimestamp));
  const eventFrom=returnedSourceOrder.getByLabel('紀錄起日（台北時間）',{exact:true});
  const eventThrough=returnedSourceOrder.getByLabel('紀錄迄日（台北時間）',{exact:true});
  await eventFrom.fill(eventDay);
  await eventThrough.fill('2000-01-01');
  await expect(returnedSourceOrder.getByText('紀錄迄日須等於或晚於起日。',{exact:true})).toBeVisible();
  const filteredDeliveryButton=returnedSourceOrder.getByRole('button',{name:'下載篩選後配送與退件紀錄 CSV',exact:true});
  await expect(filteredDeliveryButton).toBeDisabled();
  await eventThrough.fill(eventDay);
  await expect(filteredDeliveryButton).toBeEnabled();
  await expect(adminTimeline.getByRole('listitem').first()).toContainText('登錄配送異常');
  const eventIdFilter=returnedSourceOrder.getByRole('searchbox',{name:'完整配送事件編號',exact:true});
  const [exceptionEvent]=exceptionRows;
  await eventIdFilter.fill(exceptionEvent[1].length > 1 ? exceptionEvent[1].slice(0,-1) : '0'+exceptionEvent[1]);
  await expect(adminTimeline.getByRole('listitem')).toHaveCount(0);
  await expect(filteredDeliveryButton).toBeDisabled();
  await eventIdFilter.fill(` ${exceptionEvent[1].toUpperCase()} `);
  await expect(adminTimeline.getByRole('listitem')).toHaveCount(1);
  await expect(adminTimeline.locator('code')).toHaveText(exceptionEvent[1]);
  const exactDeliveryDownload=historyAdminPage.waitForEvent('download');
  await filteredDeliveryButton.click();
  const exactDeliveryFile=await exactDeliveryDownload;
  const exactDeliveryChunks=[];
  for await(const chunk of await exactDeliveryFile.createReadStream()) exactDeliveryChunks.push(chunk);
  expect(parseCSVMatrix(Buffer.concat(exactDeliveryChunks).toString('utf8').replace(/^\uFEFF/,'')).slice(1)).toEqual([exceptionEvent]);

  await returnedSourceOrder.getByRole('button',{name:'重設配送紀錄篩選',exact:true}).click();
  await expect(eventFilter).toHaveValue('');
  await expect(eventIdFilter).toHaveValue('');
  const acknowledgementFilter=returnedSourceOrder.getByRole('combobox',{name:'配送異常受理狀態',exact:true});
  await acknowledgementFilter.selectOption('pending');
  await expect(adminTimeline.getByRole('listitem')).toHaveCount(exceptionRows.filter(row=>!row[4]).length);
  await acknowledgementFilter.selectOption('acknowledged');
  const acknowledgedRows=exceptionRows.filter(row=>row[4]);
  expect(acknowledgedRows.length).toBeGreaterThan(0);
  await expect(adminTimeline.locator('code')).toHaveText(acknowledgedRows.map(row=>row[1]));
  const acknowledgedDownload=historyAdminPage.waitForEvent('download');
  await filteredDeliveryButton.click();
  const acknowledgedFile=await acknowledgedDownload;
  expect(acknowledgedFile.suggestedFilename()).toBe(`product-delivery-history-${packingPartial}-acknowledged.csv`);
  const acknowledgedChunks=[];
  for await(const chunk of await acknowledgedFile.createReadStream()) acknowledgedChunks.push(chunk);
  expect(parseCSVMatrix(Buffer.concat(acknowledgedChunks).toString('utf8').replace(/^\uFEFF/,'')).slice(1)).toEqual(acknowledgedRows);
  await returnedSourceOrder.getByRole('button',{name:'重設配送紀錄篩選',exact:true}).click();
  await expect(acknowledgementFilter).toHaveValue('');
  await expect(eventFrom).toHaveValue('');
  await expect(eventThrough).toHaveValue('');
  await expect(adminTimeline.getByRole('listitem')).toHaveCount(deliveryRows.length);

  await returnedSourceOrder.getByText('查看訂單來源批次',{exact:true}).click();
  await returnedSourceOrder.getByRole('button',{name:'讀取訂單來源批次',exact:true}).click();
  await expect(returnedSourceOrder.getByText('原分配共 3 件 · 退回共 3 件 · 合格回補共 2 件 · 取消釋回共 0 件',{exact:true})).toBeVisible();
  await expect(returnedSourceOrder.getByText('未退回或釋回共 0 件 · 退回未回補共 1 件',{exact:true})).toBeVisible();
  const sourceExportEvent=historyAdminPage.waitForEvent('download');
  await returnedSourceOrder.getByRole('button',{name:'下載訂單來源批次 CSV',exact:true}).click();
  const sourceExportFile=await sourceExportEvent;
  expect(sourceExportFile.suggestedFilename()).toBe(`product-order-source-batches-${packingPartial}.csv`);
  const sourceExportChunks=[];
  for await(const chunk of await sourceExportFile.createReadStream()) sourceExportChunks.push(chunk);
  const sourceExportRows=parseCSVMatrix(Buffer.concat(sourceExportChunks).toString('utf8').replace(/^\uFEFF/,''));
  expect(sourceExportRows[0]).toEqual(['訂單編號','分配編號','來源類型','來源批次編號','商品名稱','批次標記','批次效期','原分配件數','退回件數','合格回補件數','取消釋回件數','未退回或釋回件數','退回未回補件數']);
  expect(sourceExportRows.slice(1).map(row=>[row[0],row[2],row[3],...row.slice(-6)])).toEqual([
    [packingPartial,'企業共享品',packingItems[0].receipt,'2','2','1','0','0','1'],
    [packingPartial,'企業共享品',packingItems[1].receipt,'1','1','1','0','0','0'],
  ]);
  console.log('PASS: order source batch breakdown reconciles allocations and returns without restock');




  await expect(partialHistory).toContainText('退件已結案，共享點已按原效期退回');
  await expect(partialHistory).toContainText('已退回 90 共享點');
  await expect(partialLines.getByRole('listitem')).toHaveText([
    'Packing fixture A · 原兌換 2 件 · 扣除 60 共享點 · 已退回 2 件 · 剩餘可退 0 件',
    'Packing fixture B · 原兌換 1 件 · 扣除 30 共享點 · 已退回 1 件 · 剩餘可退 0 件',
  ]);

  await expect(refundedItems).toContainText('Packing fixture A · 2 件 · 退回 60 共享點');
  await expect(refundedItems).toContainText('Packing fixture B · 1 件 · 退回 30 共享點');

  await expect(timeline.getByRole('listitem')).toHaveCount(6);
  await expect(timeline.getByRole('listitem').first()).toContainText('退件已結案');
  await expect(timeline).toContainText('協會已驗收本次退件');
  await expect(timeline).toContainText('已收到你的配送問題回報');
  await expect(timeline).toContainText('協會已受理配送異常');
  await expect(timeline).toContainText('已確認送達');
  await expect(timeline).toContainText('已出貨');
  await expect(timeline).not.toContainText('核對物流簽收');
  const timelineEndpoint='**/rest/v1/rpc/member_product_delivery_timeline_v2';
  const refreshTimeline=partialHistory.getByRole('button',{name:'重新讀取配送紀錄',exact:true});
  await packingPage.route(timelineEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic timeline unavailable'}}),{times:1});
  await refreshTimeline.click();
  await expect(partialHistory.getByText('目前無法更新配送紀錄，請再試一次。',{exact:true})).toBeVisible();
  await expect(timeline.getByRole('listitem')).toHaveCount(6);
  const timelineRetry=packingPage.waitForResponse(timelineEndpoint);
  await refreshTimeline.click();
  expect((await timelineRetry).ok()).toBeTruthy();
  await expect(partialHistory.getByText('目前無法更新配送紀錄，請再試一次。',{exact:true})).toHaveCount(0);
  await expect(timeline.getByRole('listitem')).toHaveCount(6);
  await packingPage.route(timelineEndpoint,
    route=>route.fulfill({status:403,json:{message:'Synthetic timeline access denial'}}),{times:1});
  await refreshTimeline.click();
  await expect(partialHistory.getByText('目前無法更新配送紀錄，請再試一次。',{exact:true})).toBeVisible();
  await expect(timeline).toHaveCount(0);
  await refreshTimeline.click();
  await expect(timeline.getByRole('listitem')).toHaveCount(6);
  console.log('PASS: product lines and delivery timeline retain data on transient failures, clear on access denial, and recover on retry');


  // A separate staff account uses the real service receipt and member voucher pages.
  const receiptStaff=await user('service-receipt-staff');
  const serviceEnterprise=packingItems[0].enterprise;
  const servicePlan=randomUUID(),serviceReceipt=randomUUID(),serviceReward=randomUUID(),serviceVoucher=randomUUID();
  sql(`update public.enterprises set status='approved' where id='${serviceEnterprise}';
    insert into public.enterprise_users(enterprise_id,user_id,role) values('${serviceEnterprise}','${receiptStaff.id}','editor');
    insert into private.enterprise_service_redemption_preview_v2(enterprise_id) values('${serviceEnterprise}');
    insert into private.enterprise_service_member_preview_v2(user_id) values('${packingMember.id}');
    insert into public.enterprise_share_plans(id,enterprise_id,period_year,resource_type,title,approved_points,committed_quantity,status,valid_from,valid_until)
      values('${servicePlan}','${serviceEnterprise}',${packingYear},'service','Browser service receipt fixture',50,1,'accepted',
       (now() at time zone 'Asia/Taipei')::date-1,(now() at time zone 'Asia/Taipei')::date+2);
    insert into public.enterprise_share_receipts(id,plan_id,quantity,kind,verified_at,verified_by)
      values('${serviceReceipt}','${servicePlan}',1,'confirmed_service_capacity',now(),'${historyAdmin.id}');
    insert into public.reward_catalog(id,enterprise_id,category,title,point_cost,fulfillment_type)
      values('${serviceReward}','${serviceEnterprise}','daily','Browser service receipt fixture',50,'service');
    select public.enterprise_confirmed_service_intake_v2('${serviceReceipt}','${serviceReward}',
      '${serviceVoucher}','${historyAdmin.id}','appointment','Synthetic appointment rules','One test appointment');
    select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select public.admin_set_service_redemption_staff_v2('${serviceEnterprise}','${receiptStaff.id}',true);
    select private.issue_enterprise_service_voucher_v2('${packingMember.id}','${randomUUID()}','${serviceReward}',50);`);

  await packingPage.goto('http://127.0.0.1:3301/shared-services');
  const voucherCard=packingPage.getByRole('listitem').filter({has:packingPage.getByRole('heading',{name:'Browser service receipt fixture',level:3,exact:true})});
  await expect(voucherCard.locator('code')).toBeVisible({timeout:30000});
  const serial=(await voucherCard.locator('code').innerText()).trim();
  expect(serial).toMatch(/^[a-f0-9-]{36}$/);
  await packingPage.bringToFront();
  await packingPage.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:'http://127.0.0.1:3301'});
  const copyVoucher=()=>voucherCard.getByRole('button',{name:'複製券號',exact:true});
  await copyVoucher().click();
  await expect(voucherCard.getByRole('status')).toHaveText('已複製券號。');
  expect(await packingPage.evaluate(()=>navigator.clipboard.readText())).toBe(serial);
  const refreshVouchers=packingPage.getByRole('button',{name:'重新查詢',exact:true});
  await packingPage.route('**/rest/v1/rpc/member_enterprise_service_voucher_details_v4',
    route=>route.fulfill({status:503,json:{message:'Synthetic voucher lookup error'}}),{times:1});
  await refreshVouchers.click();
  await expect(packingPage.getByText('暫時無法更新服務券，請重新查詢。',{exact:true})).toBeVisible();
  await expect(voucherCard).toBeVisible();
  await expect(voucherCard.locator('code')).toHaveCount(0);
  await expect(copyVoucher()).toHaveCount(0);
  await refreshVouchers.click();
  await expect(voucherCard.locator('code')).toHaveText(serial);
  await expect(copyVoucher()).toBeEnabled();


  const receiptPage=await browser.newPage({viewport:{width:390,height:844}});
  diagnosticPages.push(receiptPage);
  await login(receiptPage,receiptStaff,'/1percent-partner/offers');
  const fixedSlotPanel=receiptPage.getByRole('region',{name:'固定場次驗收',exact:true});
  await fixedSlotPanel.getByRole('button',{name:'查詢可管理服務',exact:true}).click();
  const slotTime=sql(`select to_char((now()+interval '1 day') at time zone 'Asia/Taipei','YYYY-MM-DD"T"HH24:MI')`);
  await fixedSlotPanel.getByLabel('開始時間（台灣時間）',{exact:true}).fill(slotTime);
  await fixedSlotPanel.getByLabel('名額',{exact:true}).fill('1');
  await fixedSlotPanel.getByRole('button',{name:'新增場次',exact:true}).click();
  await expect(fixedSlotPanel.getByRole('status')).toHaveText('已新增場次。');
  const fixedSlotRow=fixedSlotPanel.getByRole('listitem').filter({hasText:'Browser service receipt fixture'});
  await fixedSlotRow.getByLabel('調整名額',{exact:true}).fill('3');
  await fixedSlotRow.getByRole('button',{name:'更新場次名額',exact:true}).click();
  await expect(fixedSlotRow).toContainText('已預約 0 / 3 名');
  const fixedMemberBookingPanel=packingPage.getByRole('region',{name:'服務預約',exact:true});
  const bookingCard=fixedMemberBookingPanel.locator('article').filter({has:packingPage.getByRole('heading',{name:'Browser service receipt fixture',level:3,exact:true})});
  await bookingCard.getByRole('button',{name:'查詢固定場次',exact:true}).click();
  await expect(bookingCard.getByText(/剩餘 3 名/)).toBeVisible();
  await packingPage.route('**/rest/v1/rpc/member_service_slots_v2',
    route=>route.fulfill({status:503,json:{message:'Synthetic slot lookup unavailable'}}),{times:1});
  await bookingCard.getByRole('button',{name:'查詢固定場次',exact:true}).click();
  await expect(bookingCard.getByText('無法讀取固定場次，請重新查詢。',{exact:true})).toBeVisible();
  await expect(bookingCard.getByRole('button',{name:'選擇場次',exact:true})).toHaveCount(0);
  await bookingCard.getByRole('button',{name:'查詢固定場次',exact:true}).click();
  await expect(bookingCard.getByText(/剩餘 3 名/)).toBeVisible();
  await packingPage.route('**/rest/v1/rpc/member_book_service_slot_v2',
    route=>route.fulfill({status:400,json:{code:'P0001',message:'service_slot_full'}}),{times:1});
  await packingPage.route('**/rest/v1/rpc/member_service_slots_v2',
    route=>route.fulfill({status:503,json:{message:'Synthetic slot readback unavailable'}}),{times:1});
  packingPage.once('dialog',dialog=>dialog.accept());
  await bookingCard.getByRole('button',{name:'選擇場次',exact:true}).click();
  await expect(bookingCard.getByText('此場次已額滿。',{exact:true})).toBeVisible();
  await expect(bookingCard.getByText('無法讀取固定場次，請重新查詢。',{exact:true})).toBeVisible();
  await expect(bookingCard.getByRole('button',{name:'重試原場次',exact:true})).toHaveCount(0);
  await bookingCard.getByRole('button',{name:'查詢固定場次',exact:true}).click();
  await expect(bookingCard.getByText(/剩餘 3 名/)).toBeVisible();
  const pointsBeforeSlot=packingBalance();
  const fixedBookingEndpoint='**/rest/v1/rpc/member_book_service_slot_v2';
  let firstSlotRequest;
  await packingPage.route(fixedBookingEndpoint,async route=>{
    firstSlotRequest=route.request().postDataJSON();
    const response=await route.fetch();
    expect(response.ok()).toBeTruthy();
    await route.abort();
  },{times:1});
  packingPage.once('dialog',dialog=>dialog.accept());
  await bookingCard.getByRole('button',{name:'選擇場次',exact:true}).click();
  await expect(bookingCard.getByText('預約狀態未確認，請重試原場次。',{exact:true})).toBeVisible();
  await expect(bookingCard.getByRole('button',{name:'選擇場次',exact:true})).toBeDisabled();
  const slotRetry=packingPage.waitForRequest(fixedBookingEndpoint);
  await bookingCard.getByRole('button',{name:'重試原場次',exact:true}).click();
  expect((await slotRetry).postDataJSON()).toEqual(firstSlotRequest);
  await expect(bookingCard.getByRole('button',{name:'撤回預約',exact:true})).toBeVisible();
  await fixedSlotPanel.getByRole('button',{name:'查詢可管理服務',exact:true}).click();
  await expect(fixedSlotRow).toContainText('已預約 1 / 3 名');
  packingPage.once('dialog',dialog=>dialog.accept());
  await bookingCard.getByRole('button',{name:'撤回預約',exact:true}).click();
  await expect(bookingCard.getByRole('button',{name:'查詢固定場次',exact:true})).toBeVisible();
  await bookingCard.getByText('先前提出的時段',{exact:true}).click();
  await expect(bookingCard.getByRole('listitem')).toContainText('已撤回');
  await bookingCard.getByRole('button',{name:'查詢固定場次',exact:true}).click();
  await expect(bookingCard.getByText(/剩餘 3 名/)).toBeVisible();
  await fixedSlotPanel.getByRole('button',{name:'查詢可管理服務',exact:true}).click();
  await expect(fixedSlotRow).toContainText('已預約 0 / 3 名');
  await expect(voucherCard.locator('code')).toHaveText(serial);
  expect(packingBalance()).toBe(pointsBeforeSlot);
  const receiptPanel=receiptPage.getByRole('region',{name:'服務券核銷驗收',exact:true});
  const receiptInput=receiptPanel.getByLabel('券號',{exact:true});
  const redeemButton=receiptPanel.getByRole('button',{name:'確認核銷',exact:true});
  await receiptInput.fill(randomUUID());
  await redeemButton.click();
  await expect(receiptPanel.getByRole('status')).toContainText('無法確認核銷');
  await expect(receiptPanel.locator('time')).toHaveCount(0);

  await receiptInput.fill(serial);
  await redeemButton.click();
  await expect(receiptPanel.getByRole('status')).toHaveText('核銷已確認。');
  const redeemedTime=receiptPanel.locator('time');
  await expect(redeemedTime).toBeVisible();
  const firstTime=await redeemedTime.getAttribute('datetime');
  const firstReceipt=await receiptPanel.locator('dl').innerText();
  expect(firstTime).toBeTruthy();
  expect(firstReceipt).not.toContain(serial);
  expect(await receiptPanel.evaluate(section=>section.scrollWidth<=section.clientWidth+1)).toBe(true);
  await expect(receiptInput).toHaveValue('');
  await receiptInput.fill(serial);
  await redeemButton.click();
  await expect(redeemedTime).toHaveAttribute('datetime',firstTime);
  await expect.poll(()=>receiptPanel.locator('dl').innerText()).toBe(firstReceipt);
  expect(sql(`select count(*) from public.audit_logs l join public.enterprise_service_assignments_v2 a
    on l.subject_id=a.id::text where a.voucher_id='${serviceVoucher}' and l.action='enterprise_service_redeemed_v2'`)).toBe('1');

  await packingPage.getByRole('button',{name:'重新查詢',exact:true}).click();
  await expect(voucherCard).toContainText('已核銷');
  await expect(voucherCard.locator('code')).toHaveCount(0);
  await expect(copyVoucher()).toHaveCount(0);
  const balanceBeforeDeliveryReview=packingBalance();
  await expect(voucherCard).toContainText('待會員確認履約');
  await voucherCard.getByRole('button',{name:'確認已收到服務',exact:true}).click();
  await expect(voucherCard).toContainText('會員已確認履約');
  await voucherCard.getByRole('button',{name:'回報履約爭議',exact:true}).click();
  await voucherCard.getByLabel('爭議說明',{exact:true}).fill('Synthetic incomplete service');
  const disputeSubmit=voucherCard.getByRole('button',{name:'送出履約爭議',exact:true});
  const voucherDetailsEndpoint='**/rest/v1/rpc/member_enterprise_service_voucher_details_v4';
  await packingPage.route(voucherDetailsEndpoint,
    route=>route.fulfill({status:403,json:{message:'Synthetic access expired'}}),{times:1});
  await refreshVouchers.click();
  await expect(packingPage.getByText('請登入查詢服務券，或稍後重試。',{exact:true})).toBeVisible();
  await expect(voucherCard).toHaveCount(0);
  await expect(packingPage.getByRole('heading',{name:'服務預約',exact:true})).toHaveCount(0);
  await refreshVouchers.click();
  await expect(voucherCard).toContainText('會員已確認履約');
  await voucherCard.getByRole('button',{name:'回報履約爭議',exact:true}).click();
  await expect(voucherCard.getByLabel('爭議說明',{exact:true})).toHaveValue('');
  await voucherCard.getByLabel('爭議說明',{exact:true}).fill('Synthetic incomplete service');
  const failVoucherRead=()=>packingPage.route(voucherDetailsEndpoint,
    route=>route.fulfill({status:503,json:{message:'Synthetic voucher lookup unavailable'}}),{times:1});
  await failVoucherRead();
  await refreshVouchers.click();
  await expect(packingPage.getByText('暫時無法更新服務券，請重新查詢。',{exact:true})).toBeVisible();
  await expect(disputeSubmit).toBeDisabled();
  await expect(voucherCard.getByLabel('爭議說明',{exact:true})).toHaveValue('Synthetic incomplete service');
  await refreshVouchers.click();
  await expect(disputeSubmit).toBeEnabled();
  await packingPage.route('**/rest/v1/rpc/member_record_service_delivery_v2',
    route=>route.fulfill({status:401,json:{message:'Synthetic write access expired'}}),{times:1});
  await disputeSubmit.click();
  await expect(packingPage.getByText('請登入查詢服務券，或稍後重試。',{exact:true})).toBeVisible();
  await expect(voucherCard).toHaveCount(0);
  await refreshVouchers.click();
  await voucherCard.getByRole('button',{name:'回報履約爭議',exact:true}).click();
  await expect(voucherCard.getByLabel('爭議說明',{exact:true})).toHaveValue('');
  await voucherCard.getByLabel('爭議說明',{exact:true}).fill('Synthetic incomplete service');
  await failVoucherRead();
  await disputeSubmit.click();
  await expect(voucherCard.getByText('已送出履約回報，請重新查詢服務券以確認最新狀態。',{exact:true})).toBeVisible();
  await expect(packingPage.getByText('暫時無法更新服務券，請重新查詢。',{exact:true})).toBeVisible();
  await expect(voucherCard.getByRole('button',{name:'回報履約爭議',exact:true})).toBeDisabled();
  await refreshVouchers.click();
  await expect(voucherCard).toContainText('爭議處理中');
  await receiptPage.close();
  console.log('PASS: mobile service redemption rejects invalid serial, displays stable receipt, logs once and hides redeemed member code');
  const voidPlan=randomUUID(),voidReceipt=randomUUID(),voidReward=randomUUID(),voidVoucher=randomUUID();
  const voidTitle='Browser service cancellation fixture';
  const balanceBeforeVoid=packingBalance();
  const voidIssuance=sql(`insert into public.enterprise_share_plans(id,enterprise_id,period_year,resource_type,title,approved_points,committed_quantity,status,valid_from,valid_until)
    values('${voidPlan}','${serviceEnterprise}',${packingYear},'service','${voidTitle}',50,1,'accepted',
      (now() at time zone 'Asia/Taipei')::date-1,(now() at time zone 'Asia/Taipei')::date+2);
    insert into public.enterprise_share_receipts(id,plan_id,quantity,kind,verified_at,verified_by)
      values('${voidReceipt}','${voidPlan}',1,'confirmed_service_capacity',now(),'${historyAdmin.id}');
    insert into public.reward_catalog(id,enterprise_id,category,title,point_cost,fulfillment_type)
      values('${voidReward}','${serviceEnterprise}','daily','${voidTitle}',50,'service');
    select public.enterprise_confirmed_service_intake_v2('${voidReceipt}','${voidReward}',
      '${voidVoucher}','${historyAdmin.id}','appointment','Synthetic appointment rules','One test appointment');
    select private.issue_enterprise_service_voucher_v2('${packingMember.id}','${randomUUID()}','${voidReward}',50);`).split('\n').at(-1);
  expect(voidIssuance).toMatch(/^[a-f0-9-]{36}$/);
  expect(packingBalance()).toBe(balanceBeforeVoid-50);
  await packingPage.getByRole('button',{name:'重新查詢',exact:true}).click();
  const voidMemberCard=packingPage.getByRole('listitem').filter({has:packingPage.getByRole('heading',{name:voidTitle,level:3,exact:true})});
  await expect(voidMemberCard.locator('code')).toBeVisible();

  const bookingPanel=packingPage.getByRole('region',{name:'服務預約',exact:true});
  const voidBooking=bookingPanel.getByRole('article').filter({has:packingPage.getByRole('heading',{name:voidTitle,exact:true})});
  const tomorrow=sql(`select to_char((now() at time zone 'Asia/Taipei')::date+1,'YYYY-MM-DD')`);
  const desiredTime=voidBooking.getByLabel('希望時段（台灣時間）');
  await expect(desiredTime, 'The isolated member and enterprise must both be enabled for booking').toBeVisible();
  for (const hour of ['10','11']) {
    await desiredTime.fill(`${tomorrow}T${hour}:00`);
    await voidBooking.getByRole('button',{name:'提出預約',exact:true}).click();
    await expect(voidBooking).toContainText('待企業回覆');
    if (hour === '11') {
      await packingPage.route('**/rest/v1/rpc/member_service_booking_schedule_v2',
        route=>route.fulfill({status:503,json:{message:'Synthetic booking readback unavailable'}}),{times:1});
    }
    packingPage.once('dialog',dialog=>dialog.accept());
    await voidBooking.getByRole('button',{name:'撤回預約',exact:true}).click();
    const withdrawalNotice=bookingPanel.getByText('已撤回預約，可以提出新時段。',{exact:true});
    await expect(withdrawalNotice).toBeVisible();
    if (hour === '11') {
      const lookupError=bookingPanel.getByText('無法讀取預約紀錄，請重新查詢。',{exact:true});
      await expect(lookupError).toBeVisible();
      await bookingPanel.getByRole('button',{name:'重新查詢預約',exact:true}).click();
      await expect(lookupError).toHaveCount(0);
      await expect(withdrawalNotice).toBeVisible();
    }
  }
  await voidBooking.getByText('先前提出的時段',{exact:true}).click();
  await expect(voidBooking.getByRole('listitem')).toHaveCount(1);
  await expect(voidBooking.getByRole('listitem')).toContainText('已撤回');
  expect(packingBalance()).toBe(balanceBeforeVoid-50);
  await expect(voidMemberCard.locator('code')).toBeVisible();
  console.log('PASS: mobile service booking withdrawal and a new request preserve voucher and points');

  await historyAdminPage.goto('http://127.0.0.1:3301/admin/rewards');
  const capacityVerification=historyAdminPage.getByRole('region',{name:'服務批次驗收',exact:true});
  await capacityVerification.getByRole('button',{name:'讀取可驗收的服務承諾',exact:true}).click();
  await capacityVerification.getByLabel('服務承諾',{exact:true}).selectOption(servicePlan);
  await capacityVerification.getByLabel('驗收種類',{exact:true}).selectOption('preissued');
  const providerCode='Synthetic-'+randomUUID();
  await capacityVerification.getByLabel('業者憑證',{exact:true}).fill(providerCode);
  await capacityVerification.getByLabel('憑證到期日',{exact:true}).fill('2099-12-31');
  await capacityVerification.getByLabel('確認依據',{exact:true}).fill('Synthetic provider confirmation');
  await capacityVerification.getByRole('button',{name:'登錄驗收',exact:true}).click();
  await expect(capacityVerification.getByRole('status')).toHaveText('已驗收並登錄 1 張預供電子憑證。');
  await expect(capacityVerification.getByLabel('業者憑證',{exact:true})).toHaveValue('');
  expect(sql(`select count(*) from private.enterprise_preissued_service_credentials_v2 c
    join public.enterprise_share_receipts r on r.id=c.receipt_id
    where r.plan_id='${servicePlan}' and r.kind='preissued_voucher' and c.provider_code='${providerCode}'
      and not exists(select 1 from public.enterprise_service_vouchers v where v.receipt_id=r.id);`)).toBe('1');
  await expect(packingPage.getByText(providerCode,{exact:true})).toHaveCount(0);
  console.log('PASS: mobile administrator verifies an operator credential privately without creating an issuable voucher');
  const issuancePanel=historyAdminPage.getByRole('region',{name:'服務券發券紀錄',exact:true});
  await issuancePanel.getByRole('button',{name:'查詢發券紀錄',exact:true}).click();
  const voidAdminCard=issuancePanel.locator('article').filter({hasText:voidIssuance});
  const redeemedAdminCard=issuancePanel.locator('article').filter({has:historyAdminPage.getByRole('heading',{name:'Browser service receipt fixture',exact:true})});
  await expect(redeemedAdminCard).toContainText('已核銷');
  await expect(redeemedAdminCard.getByRole('button',{name:'取消服務券',exact:true})).toHaveCount(0);
  await expect(redeemedAdminCard).toContainText('Synthetic incomplete service');
  await redeemedAdminCard.getByLabel('處理結果（會員可見）',{exact:true}).fill('Synthetic replacement arranged');
  await redeemedAdminCard.getByRole('button',{name:'記錄處理結果',exact:true}).click();
  await expect(redeemedAdminCard).toContainText('爭議已處理');
  await packingPage.getByRole('button',{name:'重新查詢',exact:true}).click();
  await expect(voucherCard).toContainText('Synthetic replacement arranged');
  expect(packingBalance()).toBe(balanceBeforeDeliveryReview-50);
  console.log('PASS: mobile service delivery confirmation, dispute and member-visible resolution without ledger adjustment');
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await voidAdminCard.getByRole('button',{name:'取消服務券',exact:true}).click();
  await expect(voidAdminCard).toContainText('已取消');
  await expect(voidAdminCard.locator('dl')).toContainText('50 點');
  await expect(voidAdminCard.locator('dl')).toContainText('共享點原效期');
  await expect(voidAdminCard.locator('dl')).toContainText('作廢時間');
  expect(await issuancePanel.evaluate(section=>section.scrollWidth<=section.clientWidth+1)).toBe(true);
  expect(packingBalance()).toBe(balanceBeforeVoid);
  expect(sql(`select count(*) from public.point_transactions t join private.enterprise_service_issuances_v2 i
    on i.id=t.source_id where i.id='${voidIssuance}' and t.source_type='enterprise_service_refund_v2'
    and t.points=50 and t.expires_at=i.points_expires_at`)).toBe('1');

  await packingPage.getByRole('button',{name:'重新查詢',exact:true}).click();
  await expect(voidMemberCard).toContainText('已取消');
  await expect(voidMemberCard.locator('code')).toHaveCount(0);
  await expect(voidMemberCard.getByRole('button',{name:'複製券號',exact:true})).toHaveCount(0);
  await historyAdminPage.reload();
  await issuancePanel.getByRole('button',{name:'查詢發券紀錄',exact:true}).click();
  await expect(voidAdminCard.locator('dl')).toContainText('50 點');
  await expect(voidAdminCard.locator('dl')).toContainText('共享點原效期');
  await expect(voidAdminCard.locator('dl')).toContainText('作廢時間');
  expect(packingBalance()).toBe(balanceBeforeVoid);
  console.log('PASS: mobile admin voucher cancellation restores original-expiry points and updates the member voucher');
  const preissuedReceipt=sql(`select c.receipt_id from private.enterprise_preissued_service_credentials_v2 c
    where c.provider_code='${providerCode}';`);
  const preissuedIntake=historyAdminPage.getByRole('region',{name:'已驗收服務名額與憑證入庫',exact:true});
  await preissuedIntake.getByRole('button',{name:'讀取已驗收名額',exact:true}).click();
  await preissuedIntake.getByLabel('驗收批次',{exact:true}).selectOption(preissuedReceipt);
  await preissuedIntake.getByLabel('預約條件',{exact:true}).fill('Provide the provider credential when booking.');
  await preissuedIntake.getByLabel('包含內容',{exact:true}).fill('One synthetic preissued appointment.');
  await preissuedIntake.getByRole('button',{name:'入庫 1 筆',exact:true}).click();
  await expect(preissuedIntake.getByRole('status')).toContainText('已入庫');
  const balanceBeforePreissued=packingBalance();
  const issuanceCountBeforePreissued=sql(`select count(*) from private.enterprise_service_issuances_v2
    where user_id='${packingMember.id}'`);
  sql(`delete from private.enterprise_service_member_preview_v2 where user_id='${packingMember.id}'`);
  await packingPage.reload();
  const preissuedOffer=packingPage.getByRole('listitem').filter({
    has:packingPage.getByRole('heading',{name:'Browser service receipt fixture',exact:true,level:2}),
  });
  await expect(preissuedOffer).toContainText('One synthetic preissued appointment.');
  await expect(preissuedOffer).toContainText('兌換尚未開放');
  await expect(preissuedOffer.getByRole('button',{name:'兌換服務券',exact:true})).toHaveCount(0);
  expect(packingBalance()).toBe(balanceBeforePreissued);
  expect(sql(`select count(*) from private.enterprise_service_issuances_v2
    where user_id='${packingMember.id}'`)).toBe(issuanceCountBeforePreissued);
  sql(`insert into private.enterprise_service_member_preview_v2(user_id) values('${packingMember.id}')`);
  await packingPage.getByRole('button',{name:'重新讀取服務目錄',exact:true}).click();
  const serviceCheckout=preissuedOffer.getByRole('button',{name:'兌換服務券',exact:true});
  await expect(serviceCheckout).toBeEnabled();
  await packingPage.route('**/rest/v1/rpc/member_enterprise_service_offers_v2',
    route=>route.fulfill({status:503,json:{message:'Synthetic service catalog failure'}}),{times:1});
  await packingPage.getByRole('button',{name:'重新讀取服務目錄',exact:true}).click();
  await expect(packingPage.getByText('暫時無法讀取服務目錄。',{exact:true})).toBeVisible();
  await expect(preissuedOffer).toContainText('One synthetic preissued appointment.');
  await expect(serviceCheckout).toBeDisabled();
  await packingPage.getByRole('button',{name:'重新讀取服務目錄',exact:true}).click();
  await expect(serviceCheckout).toBeEnabled();
  console.log('PASS: service catalog remains readable with checkout closed and refresh respects updated preview eligibility');
  packingPage.once('dialog',dialog=>dialog.accept());
  await preissuedOffer.getByRole('button',{name:'兌換服務券',exact:true}).click();
  const preissuedMemberCard=packingPage.getByRole('listitem').filter({hasText:'One synthetic preissued appointment.'})
    .filter({has:packingPage.getByRole('heading',{name:'Browser service receipt fixture',exact:true,level:3})});
  await expect(preissuedMemberCard.getByText(providerCode,{exact:true})).toHaveCount(0);
  await expect(preissuedMemberCard).toBeVisible();
  packingPage.once('dialog',dialog=>dialog.accept());
  await preissuedMemberCard.getByRole('button',{name:'顯示業者憑證',exact:true}).click();
  await expect(preissuedMemberCard.getByText(providerCode,{exact:true})).toBeVisible();
  await preissuedMemberCard.getByRole('button',{name:'隱藏業者憑證',exact:true}).click();
  await expect(preissuedMemberCard.getByText(providerCode,{exact:true})).toHaveCount(0);
  expect(packingBalance()).toBe(balanceBeforePreissued-50);
  const preissuedIssuance=sql(`select a.issuance_id from public.enterprise_service_assignments_v2 a
    join public.enterprise_service_vouchers v on v.id=a.voucher_id where v.receipt_id='${preissuedReceipt}';`);
  await issuancePanel.getByRole('button',{name:'查詢發券紀錄',exact:true}).click();
  const preissuedAdminCard=issuancePanel.locator('article').filter({hasText:preissuedIssuance});
  await expect(preissuedAdminCard.getByRole('button',{name:'取消服務券',exact:true})).toHaveCount(0);
  await expect(preissuedAdminCard.getByRole('button',{name:'登錄業者查核並退點',exact:true})).toBeVisible();
  expect(packingBalance()).toBe(balanceBeforePreissued-50);
  await expect(issuancePanel.getByText(providerCode,{exact:true})).toHaveCount(0);
  await preissuedAdminCard.getByLabel('業者查核依據',{exact:true}).fill('Synthetic provider confirmed void: test-001');
  await preissuedAdminCard.getByRole('checkbox',{name:'已向業者確認憑證未使用且已作廢',exact:true}).check();
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await preissuedAdminCard.getByRole('button',{name:'登錄業者查核並退點',exact:true}).click();
  await expect(preissuedAdminCard).toContainText('已取消');
  await expect(preissuedAdminCard).toContainText('Synthetic provider confirmed void: test-001');
  expect(packingBalance()).toBe(balanceBeforePreissued);
  expect(sql(`select count(*) from public.point_transactions t join private.enterprise_service_issuances_v2 i on i.id=t.source_id
    where i.id='${preissuedIssuance}' and t.source_type='enterprise_service_refund_v2'
      and t.points=50 and t.expires_at=i.points_expires_at;`)).toBe('1');
  await packingPage.getByRole('button',{name:'重新查詢',exact:true}).click();
  await expect(preissuedMemberCard).toContainText('已取消');
  await expect(preissuedMemberCard.getByRole('button',{name:'顯示業者憑證',exact:true})).toHaveCount(0);
  console.log('PASS: mobile preissued service, owner disclosure and provider-verified refund to original expiry');
  await packingPage.close();
  console.log('PASS: mobile shared product checkout, packing, dispatch, cancellation, refund, stock restoration and member history');

  // Verify the formal settlement read-only flow via the real browser and local API.
  const settlementCampaign=randomUUID(),settlementOrder=randomUUID();
  const settlementTitle=`Browser settlement ${settlementCampaign}`;
  sql(`insert into public.group_buy_proposals_v2(
    id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,
    scheduled_week,weekly_slot,status,proposer_category,required_reward_item_quantity,fee_base_snapshot,fee_per_order_snapshot
  ) values ('${settlementCampaign}','${historyMember.id}','${settlementTitle}',100,80,50,'Fixture delivery','Fixture return',
    '2099-03-02',1,'closed','individual_member',2,1000,0);
  insert into public.group_buy_v2_orders(
    id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,status,
    paid_at,verified_by,payment_reference,shipped_at,delivered_at
  ) values ('${settlementOrder}','${settlementCampaign}','${historyMember.id}','${randomUUID()}',20,80,120,
    now()+interval '1 hour','delivered',now()-interval '4 days','${historyAdmin.id}',
    'fixture-bank-${settlementOrder}',now()-interval '3 days',now()-interval '1 day');`);
  await historyAdminPage.goto('http://127.0.0.1:3301/admin/group-buy/review-v2');
  const paymentOrders = [randomUUID(),randomUUID(),randomUUID()];
  sql(paymentOrders.map((order,index)=>`insert into public.group_buy_v2_orders(
      id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,is_preview
    ) values ('${order}','${settlementCampaign}','${historyMember.id}','${randomUUID()}',1,80,20,
      now()+interval '${index===1?-1:1} hour',${index===2});
    insert into public.group_buy_v2_payment_reports(order_id,request_id,reported_amount,transferred_at,account_suffix)
    values ('${order}','${randomUUID()}',100,now()-interval '5 minutes','${['00123','00456','00789'][index]}');`).join('\n'));
  await historyAdminPage.getByRole('link',{name:/正式匯款回報/}).click();
  const loadFormalPayments=historyAdminPage.getByRole('button',{name:'查詢匯款回報',exact:true});
  await expect(loadFormalPayments).toBeEnabled();
  await loadFormalPayments.click();
  await expect(historyAdminPage.getByRole('status')).toContainText('請確認團購核帳權限');
  sql(`insert into public.group_buy_v2_staff_permissions(user_id,permission) values ('${historyAdmin.id}','verify_payment');`);
  await loadFormalPayments.click();
  const pendingPayment=historyAdminPage.locator('article').filter({hasText:paymentOrders[0]});
  const exceptionPayment=historyAdminPage.locator('article').filter({hasText:paymentOrders[1]});
  await expect(pendingPayment).toContainText('00123');
  await expect(exceptionPayment).toContainText('待例外查核');
  await expect(historyAdminPage.getByText(paymentOrders[2],{exact:true})).toHaveCount(0);
  await historyAdminPage.getByLabel('待處理類型',{exact:true}).selectOption('exception');
  await loadFormalPayments.click();
  await expect(exceptionPayment).toContainText('00456');
  await expect(pendingPayment).toHaveCount(0);
  expect(sql(`select count(*) from public.group_buy_v2_orders
    where id in ('${paymentOrders.join("','")}') and status='reserved' and paid_at is null;`)).toBe('3');
  await expect(exceptionPayment.getByRole('button',{name:'退回回報',exact:true})).toHaveCount(0);
  sql(`insert into private.group_buy_formal_payment_preview_reports_v2(report_id)
    select id from public.group_buy_v2_payment_reports where order_id in ('${paymentOrders[0]}','${paymentOrders[1]}');`);
  await loadFormalPayments.click();
  await expect(exceptionPayment.getByRole('button',{name:'核對銀行入帳',exact:true})).toHaveCount(0);
  await exceptionPayment.getByRole('button',{name:'退回回報',exact:true}).click();
  await exceptionPayment.getByLabel('退回原因',{exact:true}).fill('Synthetic report supplied wrong transfer details');
  await exceptionPayment.getByRole('button',{name:'確認退回回報',exact:true}).click();
  await expect(historyAdminPage.getByRole('status')).toHaveText('已退回匯款回報，未更改訂單付款狀態。');
  await expect(exceptionPayment).toHaveCount(0);
  await historyAdminPage.getByLabel('待處理類型',{exact:true}).selectOption('pending');
  await loadFormalPayments.click();
  await pendingPayment.getByRole('button',{name:'核對銀行入帳',exact:true}).click();
  await pendingPayment.getByLabel('銀行實收金額',{exact:true}).fill('80');
  await pendingPayment.getByLabel('銀行交易識別碼',{exact:true}).fill(`synthetic-bank-${paymentOrders[0]}`);
  await pendingPayment.getByRole('checkbox',{name:'已比對銀行實際入帳',exact:true}).check();
  await pendingPayment.getByRole('button',{name:'確認已付款',exact:true}).click();
  await expect(historyAdminPage.getByRole('status')).toContainText('金額須一致');
  await pendingPayment.getByLabel('銀行實收金額',{exact:true}).fill('100');
  await pendingPayment.getByRole('button',{name:'確認已付款',exact:true}).click();
  await expect(historyAdminPage.getByRole('status')).toHaveText('已核對銀行入帳，訂單已記錄為已付款。');
  await expect(pendingPayment).toHaveCount(0);
  expect(sql(`select count(*) from public.group_buy_v2_orders where id='${paymentOrders[0]}' and status='paid'
    and payment_reference='synthetic-bank-${paymentOrders[0]}' and verified_by='${historyAdmin.id}';`)).toBe('1');
  expect(sql(`select count(*) from public.group_buy_v2_orders where id='${paymentOrders[1]}' and status='reserved' and paid_at is null;`)).toBe('1');
  console.log('PASS: mobile explicit bank reconciliation gate, amount validation and exception rejection');
  sql(`delete from private.group_buy_formal_payment_preview_reports_v2 where report_id in
      (select id from public.group_buy_v2_payment_reports where order_id in ('${paymentOrders.join("','")}'));
    delete from private.group_buy_payment_report_decisions_v2 where report_id in
      (select id from public.group_buy_v2_payment_reports where order_id in ('${paymentOrders.join("','")}'));
    delete from public.group_buy_v2_order_events where order_id in ('${paymentOrders.join("','")}');
    delete from public.group_buy_v2_payment_reports where order_id in ('${paymentOrders.join("','")}');
    delete from public.group_buy_v2_orders where id in ('${paymentOrders.join("','")}');
    delete from public.group_buy_v2_staff_permissions where user_id='${historyAdmin.id}' and permission='verify_payment';`);
  await historyAdminPage.getByRole('link',{name:'返回新制團購後台',exact:true}).click();
  const refundDispute=randomUUID();
  sql(`insert into public.group_buy_v2_disputes(id,order_id,opened_by,request_id,reason)
       values('${refundDispute}','${settlementOrder}','${historyMember.id}','${randomUUID()}','Synthetic dispute');`);
  await historyAdminPage.getByRole('link',{name:/團購退款審查/}).click();
  const refundReviewPanel=historyAdminPage.getByRole('region',{name:'待審退款',exact:true});
  const loadRefunds=refundReviewPanel.getByRole('button',{name:'查詢待審退款',exact:true});
  await loadRefunds.click();
  await expect(refundReviewPanel.getByRole('status')).toContainText('退款審查權限');
  sql(`insert into public.group_buy_v2_staff_permissions(user_id,permission) values('${historyAdmin.id}','review_refund');`);
  const refundRequestPanel=historyAdminPage.getByRole('region',{name:'建立待審退款',exact:true});
  const loadRequests=refundRequestPanel.getByRole('button',{name:'查詢可申請退款的爭議',exact:true});
  await loadRequests.click();
  await expect(refundRequestPanel).toContainText('目前沒有可申請退款的爭議');
  sql(`insert into private.group_buy_formal_refund_request_preview_v2 values('${refundDispute}');`);
  await loadRequests.click();
  const refundCandidate=refundRequestPanel.locator('article').filter({hasText:'Synthetic dispute'});
  await refundCandidate.getByRole('button',{name:'填寫退款申請',exact:true}).click();
  await refundCandidate.getByLabel('申請商品退款',{exact:true}).fill('60');
  await refundCandidate.getByLabel('申請運費退款',{exact:true}).fill('10');
  await refundCandidate.getByLabel('申請退款原因',{exact:true}).fill('Synthetic partial refund');
  await refundCandidate.getByRole('button',{name:'送出退款申請',exact:true}).click();
  await expect(refundRequestPanel.getByRole('status')).toHaveText('已建立待審退款。');
  const groupRefund=sql(`select id from public.group_buy_v2_refunds where dispute_id='${refundDispute}'
    and status='pending' and product_amount=60 and shipping_amount=10;`);
  expect(groupRefund).toMatch(/^[a-f0-9-]{36}$/);
  const disputeResolution=historyAdminPage.getByRole('region',{name:'團購爭議結案驗收',exact:true});
  const loadDisputes=disputeResolution.getByRole('button',{name:'查詢待結案爭議',exact:true});
  await loadDisputes.click();
  await expect(disputeResolution.getByRole('status')).toContainText('爭議處理權限');
  sql(`insert into public.group_buy_v2_staff_permissions(user_id,permission) values('${historyAdmin.id}','resolve_dispute');`);
  await loadDisputes.click();
  await expect(disputeResolution).toContainText('此頁沒有待結案的驗收爭議。');
  sql(`insert into private.group_buy_formal_dispute_resolution_preview_v2 values('${refundDispute}');`);
  await loadDisputes.click();
  const resolutionCard=disputeResolution.locator('article').filter({hasText:'Synthetic dispute'});
  await expect(resolutionCard).toContainText('有待審退款，須先完成退款審查。');
  await expect(resolutionCard.getByRole('button')).toHaveCount(0);
  await loadRefunds.click();
  const refundCard=historyAdminPage.locator('article').filter({hasText:'Synthetic partial refund'});
  await refundCard.getByRole('button',{name:'登錄銀行退款',exact:true}).click();
  await refundCard.getByLabel('銀行退款金額',{exact:true}).fill('60');
  await refundCard.getByLabel('銀行退款交易識別碼',{exact:true}).fill(`synthetic-refund-${groupRefund}`);
  await refundCard.getByLabel('查核說明',{exact:true}).fill('Synthetic statement verified');
  await refundCard.getByRole('checkbox',{name:'已查核銀行退款成功',exact:true}).check();
  await refundCard.getByRole('button',{name:'確認登錄退款',exact:true}).click();
  await expect(refundReviewPanel.getByRole('status')).toContainText('商品與運費退款的合計');
  await refundCard.getByLabel('銀行退款金額',{exact:true}).fill('70');
  await refundCard.getByRole('button',{name:'確認登錄退款',exact:true}).click();
  await expect(refundReviewPanel.getByRole('status')).toHaveText('已記錄銀行退款。');
  expect(sql(`select count(*) from public.group_buy_v2_refunds where id='${groupRefund}' and status='paid'
    and reviewed_by='${historyAdmin.id}' and refund_bank_reference='synthetic-refund-${groupRefund}';`)).toBe('1');
  await loadRefunds.click();
  await expect(refundCard).toHaveCount(0);
  await loadDisputes.click();
  await resolutionCard.getByLabel('爭議結案說明',{exact:true}).fill('Synthetic dispute resolved after refund');
  await resolutionCard.getByRole('button',{name:'登錄爭議結案驗收',exact:true}).click();
  await expect(disputeResolution.getByRole('status')).toHaveText('已登錄爭議結案驗收。');
  await expect(resolutionCard).toHaveCount(0);
  await loadDisputes.click();
  await expect(disputeResolution).toContainText('此頁沒有待結案的驗收爭議。');
  expect(sql(`select count(*) from public.group_buy_v2_disputes where id='${refundDispute}'
    and status='resolved' and resolved_by='${historyAdmin.id}' and resolution='Synthetic dispute resolved after refund';`)).toBe('1');
  console.log('PASS: mobile gated dispute resolution requires completed refund review');
  await historyAdminPage.reload();
  const disputeHistory=historyAdminPage.getByRole('region',{name:'團購爭議結案紀錄',exact:true});
  const disputeCsvButton=disputeHistory.getByRole('button',{name:'下載此頁爭議結案 CSV',exact:true});
  await expect(disputeCsvButton).toHaveCount(0);
  await disputeHistory.getByRole('button',{name:'查詢已結案爭議',exact:true}).click();
  const resolvedDispute=disputeHistory.locator('article').filter({hasText:'Synthetic dispute resolved after refund'});
  await expect(resolvedDispute).toContainText(settlementOrder);
  await expect(resolvedDispute.getByText('Synthetic dispute',{exact:true})).toBeVisible();
  await expect(resolvedDispute.locator('time')).toHaveAttribute('datetime',/\d{4}-\d{2}-\d{2}T/);
  await expect(resolvedDispute.getByRole('button')).toHaveCount(0);
  console.log('PASS: mobile dispute resolution history preserves the original complaint and outcome after reload');
  const disputeFrom=disputeHistory.getByLabel('結案起日（台北時間）',{exact:true});
  const disputeThrough=disputeHistory.getByLabel('結案迄日（台北時間）',{exact:true});
  const resolutionDate=sql(`select (resolved_at at time zone 'Asia/Taipei')::date from public.group_buy_v2_disputes where id='${refundDispute}';`);
  const searchByDate=disputeHistory.getByRole('button',{name:'查詢已結案爭議',exact:true});
  await disputeFrom.fill('2099-01-01');
  await searchByDate.click();
  await expect(disputeHistory).toContainText('此頁沒有已結案的驗收爭議。');
  await expect(disputeCsvButton).toHaveCount(0);
  await disputeThrough.fill(resolutionDate);
  await searchByDate.click();
  await expect(disputeHistory.getByRole('status')).toHaveText('請確認結案起日早於或等於迄日。');
  await disputeFrom.fill(resolutionDate);
  await searchByDate.click();
  await expect(resolvedDispute).toBeVisible();
  console.log('PASS: dispute resolution filters by Taipei dates, rejects reversed bounds, and exports matching rows');
  const disputeCsvDownload=historyAdminPage.waitForEvent('download');
  await disputeCsvButton.click();
  const disputeCsvFile=await disputeCsvDownload;
  expect(disputeCsvFile.suggestedFilename()).toBe('group-buy-dispute-resolution-history-page-1.csv');
  const disputeCsvStream=await disputeCsvFile.createReadStream();
  if(!disputeCsvStream)throw new Error('Dispute resolution CSV download missing');
  const disputeCsvChunks=[];
  for await(const chunk of disputeCsvStream)disputeCsvChunks.push(chunk);
  const disputeCsv=Buffer.concat(disputeCsvChunks).toString('utf8');
  expect(disputeCsv[0]).toBe('\uFEFF');
  const disputeCsvRows=parseCSVMatrix(disputeCsv.slice(1));
  expect(disputeCsvRows[0]).toEqual(['檔次名稱','爭議編號','訂單編號','原申訴','結案說明','結案時間（ISO 8601）']);
  expect(disputeCsvRows).toContainEqual([settlementTitle,refundDispute,settlementOrder,'Synthetic dispute',
    'Synthetic dispute resolved after refund',expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)]);
  console.log('PASS: mobile dispute resolution CSV preserves complaint and final resolution');
  const disputeLookup=disputeHistory.getByLabel('爭議編號或訂單編號',{exact:true});
  const searchDisputes=disputeHistory.getByRole('button',{name:'查詢已結案爭議',exact:true});
  await disputeLookup.fill('00000000-0000-0000-0000-000000000000');
  await searchDisputes.click();
  await expect(disputeHistory).toContainText('此頁沒有已結案的驗收爭議。');
  await expect(disputeCsvButton).toHaveCount(0);
  await disputeLookup.fill(settlementOrder);
  await searchDisputes.click();
  await expect(resolvedDispute).toContainText(refundDispute);
  await disputeLookup.fill(refundDispute.slice(0,8));
  await searchDisputes.click();
  await expect(disputeHistory.getByRole('status')).toHaveText('請輸入完整的爭議編號或訂單編號。');
  await expect(disputeCsvButton).toHaveCount(0);
  console.log('PASS: mobile dispute resolution history finds an exact order and rejects partial identifiers');
  const reviewedRefunds=historyAdminPage.getByRole('region',{name:'團購已審退款紀錄',exact:true});
  await reviewedRefunds.getByRole('button',{name:'查詢已審退款',exact:true}).click();
  const reviewedRefund=reviewedRefunds.locator('article').filter({hasText:groupRefund});
  await expect(reviewedRefund).toContainText('已登錄退款');
  await expect(reviewedRefund).toContainText('Synthetic statement verified');
  await expect(reviewedRefund).toContainText(`synthetic-refund-${groupRefund}`);
  await expect(reviewedRefund.locator('dt').filter({hasText:'申請商品退款'}).locator('xpath=following-sibling::dd[1]')).toContainText('60');
  await expect(reviewedRefund.locator('dt').filter({hasText:'申請運費退款'}).locator('xpath=following-sibling::dd[1]')).toContainText('10');
  console.log('PASS: mobile refund review history preserves itemized amounts and evidence after reload');
  const refundHistoryStatus=reviewedRefunds.getByLabel('退款結果',{exact:true});
  const refundHistoryLookup=reviewedRefunds.getByLabel('退款編號或訂單編號',{exact:true});
  const searchRefundHistory=reviewedRefunds.getByRole('button',{name:'查詢已審退款',exact:true});
  await refundHistoryStatus.selectOption('rejected');
  await searchRefundHistory.click();
  await expect(reviewedRefunds).toContainText('此頁沒有已審退款驗收紀錄。');
  await refundHistoryStatus.selectOption('paid');
  await refundHistoryLookup.fill(settlementOrder);
  await searchRefundHistory.click();
  await expect(reviewedRefund).toBeVisible();
  const refundFrom=reviewedRefunds.getByLabel('審查起日（台北時間）',{exact:true});
  const refundThrough=reviewedRefunds.getByLabel('審查迄日（台北時間）',{exact:true});
  const reviewDate=sql(`select (reviewed_at at time zone 'Asia/Taipei')::date from public.group_buy_v2_refunds where id='${groupRefund}';`);
  await refundFrom.fill('2099-01-01');
  await searchRefundHistory.click();
  await expect(reviewedRefunds).toContainText('此頁沒有已審退款驗收紀錄。');
  await refundThrough.fill(reviewDate);
  await searchRefundHistory.click();
  await expect(reviewedRefunds.getByRole('status')).toHaveText('請確認審查起日早於或等於迄日。');
  await refundFrom.fill(reviewDate);
  await searchRefundHistory.click();
  await expect(reviewedRefund).toBeVisible();
  console.log('PASS: reviewed refund date range includes the whole Taipei day and rejects reversed bounds');
  const refundCsvButton=reviewedRefunds.getByRole('button',{name:'下載此頁已審退款 CSV',exact:true});
  async function downloadReviewedRefundRows() {
    const refundCsvDownload=historyAdminPage.waitForEvent('download');
    await refundCsvButton.click();
    const refundCsvFile=await refundCsvDownload;
    expect(refundCsvFile.suggestedFilename()).toBe('group-buy-refund-preview-history-page-1.csv');
    const refundCsvStream=await refundCsvFile.createReadStream();
    if(!refundCsvStream)throw new Error('Reviewed refund CSV download missing');
    const refundCsvChunks=[];
    for await(const chunk of refundCsvStream)refundCsvChunks.push(chunk);
    const refundCsv=Buffer.concat(refundCsvChunks).toString('utf8');
    expect(refundCsv[0]).toBe('\uFEFF');
    return parseCSVMatrix(refundCsv.slice(1));
  }
  const refundCsvRows=await downloadReviewedRefundRows();
  expect(refundCsvRows).toHaveLength(2);
  expect(refundCsvRows[0].slice(-3)).toEqual(['已登錄退款金額','已登錄商品退款','已登錄運費退款']);
  await expect(reviewedRefunds.getByText(/^當頁已登錄退款合計：/)).toContainText('70');
  await expect(reviewedRefund.locator('dt').filter({hasText:'已登錄退款金額'}).locator('xpath=following-sibling::dd[1]')).toContainText('70');
  expect(refundCsvRows[1]).toEqual([settlementTitle,groupRefund,settlementOrder,'已登錄退款','TWD','60','10',
    expect.stringMatching(/^\d{4}-/),'Synthetic partial refund','Synthetic statement verified',`synthetic-refund-${groupRefund}`,'70','60','10']);
  console.log('PASS: mobile reviewed refund CSV preserves filtered outcome and itemized amounts');
  await refundHistoryLookup.fill(groupRefund.slice(0,8));
  await searchRefundHistory.click();
  await expect(reviewedRefunds.getByRole('status')).toHaveText('請輸入完整的退款編號或訂單編號。');
  await expect(refundCsvButton).toHaveCount(0);
  console.log('PASS: mobile reviewed refund history filters by result and exact order ID');
  const invalidRefundLookup=`${settlementOrder}0`;
  await refundHistoryLookup.fill(invalidRefundLookup);
  await expect(refundHistoryLookup).toHaveValue(invalidRefundLookup);
  await searchRefundHistory.click();
  await expect(reviewedRefunds.getByRole('status')).toHaveText('請輸入完整的退款編號或訂單編號。');
  await expect(refundCsvButton).toHaveCount(0);
  console.log('PASS: mobile refund lookup rejects overlong IDs without truncating them');
  await refundHistoryLookup.fill(settlementOrder);
  await searchRefundHistory.click();
  await reviewedRefund.getByRole('link',{name:'查閱此訂單的爭議結案',exact:true}).click();
  await expect(disputeLookup).toHaveValue(settlementOrder);
  await expect(resolvedDispute).toContainText(refundDispute);
  await expect(disputeCsvButton).toBeVisible();
  console.log('PASS: mobile reviewed refund links to resolved disputes for the same order');
  await expect(disputeHistory.getByText(`查詢編號：${settlementOrder}`,{exact:true})).toBeVisible();
  await disputeHistory.getByRole('button',{name:'清除爭議篩選',exact:true}).click();
  await expect(disputeLookup).toHaveValue('');
  expect(new URL(historyAdminPage.url()).searchParams.has('disputeOrder')).toBe(false);
  await expect(disputeHistory.getByText('查詢結果：全部結案紀錄',{exact:true})).toBeVisible();
  console.log('PASS: mobile dispute history shows and resets the linked order filter');
  await resolvedDispute.getByRole('link',{name:'查閱此訂單的已審退款',exact:true}).click();
  await expect(refundHistoryLookup).toHaveValue(settlementOrder);
  await expect(refundHistoryStatus).toHaveValue('all');
  await expect(reviewedRefund).toContainText('Synthetic statement verified');
  await expect(refundCsvButton).toBeVisible();
  console.log('PASS: mobile resolved dispute links to reviewed refunds for the same order');
  const rejectedRefund=randomUUID();
  sql(`insert into public.group_buy_v2_refunds
      (id,order_id,request_id,product_amount,shipping_amount,reason,requested_by,status,dispute_id,reviewed_by,reviewed_at,review_note)
    select '${rejectedRefund}',order_id,'${randomUUID()}',12.34,5.67,'Synthetic rejected request',requested_by,
      'rejected',dispute_id,reviewed_by,now(),'Synthetic rejection verified'
    from public.group_buy_v2_refunds where id='${groupRefund}';
    insert into private.group_buy_formal_refund_preview_v2 (refund_id) values ('${rejectedRefund}');`);
  await searchRefundHistory.click();
  await expect(reviewedRefunds.locator('article').filter({hasText:rejectedRefund})).toContainText('已拒絕退款');
  await expect(reviewedRefunds.locator('dt').filter({hasText:'當頁已登錄商品退款'}).locator('xpath=following-sibling::dd[1]'))
    .toHaveText(/^(?:NT)?\$\s*60(?:\.00)?$/);
  await expect(reviewedRefunds.locator('dt').filter({hasText:'當頁已登錄運費退款'}).locator('xpath=following-sibling::dd[1]'))
    .toHaveText(/^(?:NT)?\$\s*10(?:\.00)?$/);
  console.log('PASS: mobile refund totals separate product and shipping and exclude rejected requests');
  const mixedRefundCsvRows=await downloadReviewedRefundRows();
  const rejectedCsvRow=mixedRefundCsvRows.find(row=>row[1]===rejectedRefund);
  expect(rejectedCsvRow).toEqual([settlementTitle,rejectedRefund,settlementOrder,'已拒絕退款','TWD','12.34','5.67',
    expect.stringMatching(/^\d{4}-/),'Synthetic rejected request','Synthetic rejection verified','','0','0','0']);
  expect(mixedRefundCsvRows.find(row=>row[1]===groupRefund)?.slice(-3)).toEqual(['70','60','10']);
  console.log('PASS: mobile refund CSV separates recorded product and shipping from rejected amounts');
  await refundHistoryStatus.selectOption('rejected');
  await searchRefundHistory.click();
  await expect(reviewedRefunds.getByText(/^查詢結果：已拒絕退款/)).toContainText(settlementOrder);
  await expect(reviewedRefund).toHaveCount(0);
  await reviewedRefunds.getByRole('button',{name:'清除退款篩選',exact:true}).click();
  await expect(refundHistoryLookup).toHaveValue('');
  expect(new URL(historyAdminPage.url()).searchParams.has('refundOrder')).toBe(false);
  await expect(refundHistoryStatus).toHaveValue('all');
  await expect(reviewedRefunds.getByText('查詢結果：全部審查結果',{exact:true})).toBeVisible();
  await expect(reviewedRefund).toBeVisible();
  console.log('PASS: mobile reviewed refund search displays applied filters and clears both together');
  sql(`delete from private.group_buy_formal_dispute_resolution_preview_v2 where dispute_id='${refundDispute}';
    delete from private.group_buy_formal_refund_request_preview_v2 where dispute_id='${refundDispute}';
    delete from private.group_buy_formal_refund_preview_v2 where refund_id in ('${groupRefund}','${rejectedRefund}');
    delete from public.group_buy_v2_refunds where id in ('${groupRefund}','${rejectedRefund}');
    delete from public.group_buy_v2_disputes where id='${refundDispute}';
    delete from public.group_buy_v2_staff_permissions where user_id='${historyAdmin.id}' and permission in ('review_refund','resolve_dispute');`);
  await historyAdminPage.getByRole('link',{name:'返回新制團購後台',exact:true}).click();
  console.log('PASS: mobile gated group-buy refund request and product plus shipping refund reconciliation');
  await historyAdminPage.getByRole('link',{name:/正式團購結算查核/}).click();
  const loadSettlementCampaigns=historyAdminPage.getByRole('button',{name:'查詢檔次',exact:true});
  const settlementCampaignButton=historyAdminPage.getByRole('button',{name:settlementTitle,exact:true});
  const settlementDetails=historyAdminPage.getByRole('region',{name:'結算明細',exact:true});
  await expect(loadSettlementCampaigns).toBeEnabled({timeout:15000});
  const deniedCampaignsResponse=historyAdminPage.waitForResponse(response=>
    response.url().includes('/rest/v1/rpc/admin_group_buy_formal_settlement_campaigns_v2'));
  await loadSettlementCampaigns.click();
  expect((await deniedCampaignsResponse).ok()).toBe(false);
  await expect(historyAdminPage.getByText('無法讀取檔次，請確認管理員帳號具有團購結算權限後重試。',{exact:true})).toBeVisible();
  await expect(settlementCampaignButton).toHaveCount(0);

  sql(`insert into public.group_buy_v2_staff_permissions(user_id,permission) values ('${historyAdmin.id}','approve_settlement');`);
  await loadSettlementCampaigns.click();
  await settlementCampaignButton.click();
  await expect(settlementDetails.getByRole('status')).toHaveText('有訂單待處理');
  await expect(settlementDetails.getByText('未產生',{exact:true})).toBeVisible();
  await expect(settlementDetails.getByRole('listitem')).toContainText('尚未完成交付或爭議期查證');
  await expect(settlementDetails.getByRole('listitem')).toContainText(settlementOrder);

  const clearanceForm=settlementDetails.getByRole('form',{name:'交付與爭議期查證驗收',exact:true});
  await expect(clearanceForm).toHaveCount(0);
  sql(`insert into private.group_buy_delivery_clearance_preview_orders_v2 values('${settlementOrder}');`);
  await settlementCampaignButton.click();
  await clearanceForm.getByLabel('交付與爭議期查證依據',{exact:true}).fill('Fixture evidence and applicable window confirmed');
  await clearanceForm.getByRole('checkbox',{name:'已查證交付且適用的爭議期已屆滿',exact:true}).check();
  const clearanceEndpoint='**/rest/v1/rpc/admin_record_group_buy_delivery_clearance_preview_v2';
  await historyAdminPage.route(clearanceEndpoint,async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  },{times:1});
  const firstClearance=historyAdminPage.waitForRequest(clearanceEndpoint);
  await clearanceForm.getByRole('button',{name:'登錄交付查證驗收',exact:true}).click();
  const clearancePayload=(await firstClearance).postDataJSON();
  await expect(clearanceForm.getByRole('status')).toHaveText('結果未確認，可重試原交付查證。');
  const repeatedClearance=historyAdminPage.waitForRequest(clearanceEndpoint);
  await clearanceForm.getByRole('button',{name:'重試原交付查證',exact:true}).click();
  expect((await repeatedClearance).postDataJSON()).toEqual(clearancePayload);
  await expect(historyAdminPage.getByText('已登錄交付與爭議期查證驗收。',{exact:true})).toBeVisible();
  expect(sql(`select count(*) from private.group_buy_v2_delivery_clearances
    where order_id='${settlementOrder}' and confirmed_by='${historyAdmin.id}';`)).toBe('1');
  console.log('PASS: mobile gated delivery clearance survives an unconfirmed response and removes the settlement hold');
  await settlementCampaignButton.click();
  const clearanceHistory=settlementDetails.getByRole('region',{name:'交付查證紀錄',exact:true});
  await clearanceHistory.getByRole('button',{name:'查詢交付查證紀錄',exact:true}).click();
  const clearanceRecord=clearanceHistory.getByRole('listitem');
  await expect(clearanceRecord).toHaveCount(1);
  await expect(clearanceRecord).toContainText(settlementOrder);
  await expect(clearanceRecord).toContainText('Fixture evidence and applicable window confirmed');
  await expect(clearanceRecord.locator('time')).toHaveCount(2);
  await expect(clearanceRecord).not.toContainText('fixture-bank-');
  console.log('PASS: mobile delivery clearance history preserves evidence after campaign reload');
  await expect(settlementDetails.getByRole('status')).toHaveText('已完成試算');
  await expect.poll(()=>settlementDetails.getByText('商品淨額試算',{exact:true}).evaluate(label=>label.nextElementSibling?.textContent)).toMatch(/600/);
  await expect.poll(()=>settlementDetails.getByText('運費餘額',{exact:true}).evaluate(label=>label.nextElementSibling?.textContent)).toMatch(/120/);
  await expect(settlementDetails.getByText(/fixture-bank-/)).toHaveCount(0);
  if(await historyAdminPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Settlement review overflows mobile');
  if(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${settlementCampaign}';`)!=='0')
    throw new Error('Browser clearance preview unexpectedly created a settlement');

  await expect(settlementDetails.getByText('目前沒有運費核對紀錄。',{exact:true})).toBeVisible();
  const shippingBreakdown=settlementDetails.getByRole('region',{name:'逐筆運費明細',exact:true});
  await shippingBreakdown.getByRole('button',{name:'查詢逐筆運費',exact:true}).click();
  const shippingOrder=shippingBreakdown.getByRole('listitem');
  await expect(shippingOrder).toHaveCount(1);
  await expect(shippingOrder).toContainText(settlementOrder);
  await expect(shippingOrder).toContainText(/實收.*120.*已核實退款.*0.*餘額.*120/);
  await expect(shippingBreakdown.getByText(/fixture-bank-/)).toHaveCount(0);
  await expect(settlementDetails.getByText('結算草稿準備度：待登錄運費核對',{exact:true})).toBeVisible();
  const shippingForm=settlementDetails.getByRole('form',{name:'登錄運費核對',exact:true});
  await shippingForm.getByLabel('核實運費實收',{exact:true}).fill('119');
  await shippingForm.getByLabel('核實運費退款',{exact:true}).fill('0');
  await shippingForm.getByLabel('運費核對依據',{exact:true}).fill('Private shipping evidence fixture');
  await shippingForm.getByRole('button',{name:'確認運費核對',exact:true}).click();
  await expect(shippingForm.getByRole('status')).toHaveText('輸入金額與核實帳本不符，請核對後再送出。');
  await shippingForm.getByLabel('核實運費實收',{exact:true}).fill('120');
  await shippingForm.getByRole('button',{name:'確認運費核對',exact:true}).click();
  await expect(settlementDetails.getByText('結算草稿準備度：商品與運費查核條件已符合',{exact:true})).toBeVisible();
  await expect(settlementDetails.getByText('與目前查核金額相符',{exact:true})).toBeVisible();
  await expect.poll(()=>settlementDetails.getByText('核對當時的運費實收',{exact:true}).evaluate(label=>label.nextElementSibling?.textContent)).toMatch(/120/);
  await expect(settlementDetails.getByText('Private shipping evidence fixture',{exact:true})).toHaveCount(0);
  expect(sql(`select count(*) from private.group_buy_v2_shipping_reconciliations where proposal_id='${settlementCampaign}'`)).toBe('1');

  const snapshotPanel=settlementDetails.getByRole('region',{name:'最近一次結算快照',exact:true});
  await expect(snapshotPanel.getByText('目前沒有結算快照。',{exact:true})).toBeVisible();
  const saveSnapshot=snapshotPanel.getByRole('button',{name:'保存結算快照',exact:true});
  sql(`select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select private.group_buy_record_shipping_reconciliation_v2('${settlementCampaign}','${randomUUID()}',120,0,'=Shipping reviewed in another session');`);
  await saveSnapshot.click();
  await expect(historyAdminPage.getByText('查核內容已變更。請確認更新後的內容，再保存快照。',{exact:true})).toBeVisible();
  expect(sql(`select count(*) from private.group_buy_v2_formal_settlement_snapshots where proposal_id='${settlementCampaign}'`)).toBe('0');
  const captureEndpoint='**/rest/v1/rpc/admin_capture_group_buy_settlement_snapshot_v2';
  // Simulate a committed save whose response never reaches the browser.
  await historyAdminPage.route(captureEndpoint,async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  },{times:1});
  const initialCapture=historyAdminPage.waitForRequest(captureEndpoint);
  await saveSnapshot.click();
  const captureRequest=(await initialCapture).postDataJSON();
  await expect(historyAdminPage.getByText('保存結果未確認，可重試原快照請求。',{exact:true})).toBeVisible();
  expect(sql(`select count(*) from private.group_buy_v2_formal_settlement_snapshots where proposal_id='${settlementCampaign}'`)).toBe('1');
  const repeatedCapture=historyAdminPage.waitForRequest(captureEndpoint);
  await snapshotPanel.getByRole('button',{name:'重試保存結算快照',exact:true}).click();
  expect((await repeatedCapture).postDataJSON()).toEqual(captureRequest);
  await expect(historyAdminPage.getByText('結算快照已保存。',{exact:true})).toBeVisible();
  const snapshotId=sql(`select id from private.group_buy_v2_formal_settlement_snapshots where proposal_id='${settlementCampaign}'`);
  expect(snapshotId).toMatch(/^[a-f0-9-]{36}$/);
  await expect(saveSnapshot).toHaveCount(0);
  await expect(snapshotPanel.getByText('與目前查核相符',{exact:true})).toBeVisible();
  await expect(snapshotPanel.getByText(snapshotId,{exact:true})).toBeVisible();
  await expect.poll(()=>snapshotPanel.getByText('快照商品淨額',{exact:true}).evaluate(label=>label.nextElementSibling?.textContent)).toMatch(/600/);
  await expect.poll(()=>snapshotPanel.getByText('快照運費餘額',{exact:true}).evaluate(label=>label.nextElementSibling?.textContent)).toMatch(/120/);

  sql(`select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select private.group_buy_record_shipping_reconciliation_v2('${settlementCampaign}','${randomUUID()}',120,0,'Independent second shipping check');`);
  await settlementCampaignButton.click();
  await expect(snapshotPanel.getByText('與目前查核不同，須重新確認',{exact:true})).toBeVisible();
  await expect(snapshotPanel.getByText(snapshotId,{exact:true})).toBeVisible();
  await expect.poll(()=>snapshotPanel.getByText('快照商品淨額',{exact:true}).evaluate(label=>label.nextElementSibling?.textContent)).toMatch(/600/);
  expect(sql(`select count(*) from private.group_buy_v2_formal_settlement_snapshots where proposal_id='${settlementCampaign}'`)).toBe('1');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${settlementCampaign}'`)).toBe('0');
  console.log('PASS: mobile formal settlement snapshot preserves product and shipping totals and flags a newer reconciliation');
  const shippingHistory=settlementDetails.getByRole('region',{name:'運費核對歷史',exact:true});
  await shippingHistory.getByRole('button',{name:'查詢運費核對歷史',exact:true}).click();
  const receipts=shippingHistory.getByRole('listitem');
  await expect(receipts).toHaveCount(3);
  await expect(receipts.nth(0)).toContainText('Independent second shipping check');
  await expect(receipts.nth(2)).toContainText('Private shipping evidence fixture');
  await expect(receipts.nth(2)).toContainText(/運費實收.*120.*已核實退款.*0/);
  await expect(receipts.nth(2).locator('time')).toHaveAttribute('datetime',/\d{4}-\d{2}-\d{2}T/);
  console.log('PASS: mobile shipping reconciliation history shows original evidence and totals');

  await saveSnapshot.click();
  await expect(historyAdminPage.getByText('結算快照已保存。',{exact:true})).toBeVisible();
  const secondSnapshot=sql(`select id from private.group_buy_v2_formal_settlement_snapshots
    where proposal_id='${settlementCampaign}' and id<>'${snapshotId}'`);
  expect(secondSnapshot).toMatch(/^[a-f0-9-]{36}$/);
  await expect(snapshotPanel.getByText('與目前查核相符',{exact:true})).toBeVisible();
  await expect(snapshotPanel.getByText(secondSnapshot,{exact:true})).toBeVisible();
  const historyToggle=snapshotPanel.getByText('先前結算快照（最近 10 筆）',{exact:true});
  await expect(snapshotPanel.getByText(snapshotId,{exact:true})).toBeHidden();
  await historyToggle.click();
  const priorSnapshot=snapshotPanel.getByRole('listitem').filter({hasText:snapshotId});
  await expect(priorSnapshot).toContainText(/商品淨額.*600.*運費餘額.*120/);
  await priorSnapshot.getByRole('button',{name:'查看快照金額明細',exact:true}).click();
  const priorBreakdown=priorSnapshot.locator('dl[aria-label="快照金額明細"]');
  await expect(priorBreakdown).toContainText(/運費實收.*120/);
  await expect(priorBreakdown).toContainText(/基本費.*1,?000/);
  await expect(priorBreakdown).toContainText('Shipping reviewed in another session');
  await expect(priorBreakdown).not.toContainText('Independent second shipping check');
  await expect(priorBreakdown.locator('time')).toHaveAttribute('datetime',/\d{4}-\d{2}-\d{2}T/);
  console.log('PASS: mobile historical snapshot shows its original shipping reconciliation evidence');
  const snapshotDownloadPromise=historyAdminPage.waitForEvent('download');
  await priorSnapshot.getByRole('button',{name:'下載快照金額明細 CSV',exact:true}).click();
  const snapshotDownload=await snapshotDownloadPromise;
  expect(snapshotDownload.suggestedFilename()).toBe(`group-buy-settlement-snapshot-${snapshotId}.csv`);
  const snapshotStream=await snapshotDownload.createReadStream();
  if(!snapshotStream)throw new Error('Settlement snapshot CSV download missing');
  const snapshotChunks=[];
  for await(const chunk of snapshotStream)snapshotChunks.push(chunk);
  const snapshotCSV=Buffer.concat(snapshotChunks).toString('utf8');
  expect(snapshotCSV[0]).toBe('\uFEFF');
  const snapshotRows=new Map(parseCSVMatrix(snapshotCSV.slice(1)));
  expect(snapshotRows.get('快照編號')).toBe(snapshotId);
  expect(snapshotRows.get('商品淨額')).toBe('600');
  expect(snapshotRows.get('運費餘額')).toBe('120');
  expect(snapshotRows.get('原運費核對依據')).toBe("'=Shipping reviewed in another session");
  expect(snapshotCSV).not.toContain('Independent second shipping check');
  console.log('PASS: mobile snapshot CSV exports original amounts and escapes formula-like evidence');
  expect(await snapshotPanel.evaluate(section=>section.scrollWidth<=section.clientWidth+1)).toBe(true);
  expect(sql(`select count(*) from private.group_buy_v2_formal_settlement_snapshots where proposal_id='${settlementCampaign}'`)).toBe('2');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${settlementCampaign}'`)).toBe('0');
  console.log('PASS: mobile settlement snapshot history shows original amounts after a newer snapshot without creating a settlement');


  await expect(snapshotPanel.getByRole('button',{name:'記錄結算核准驗收',exact:true})).toHaveCount(0);
  const deductionPanel=settlementDetails.getByRole('region',{name:'其他約定代扣款試算',exact:true});
  await expect(deductionPanel).toHaveCount(0);
  sql(`insert into private.group_buy_settlement_approval_preview_campaigns_v2 values('${settlementCampaign}');`);
  await settlementCampaignButton.click();
  const deductionAmount=deductionPanel.getByLabel('測試代扣金額',{exact:true});
  const calculateDeduction=deductionPanel.getByRole('button',{name:'試算代扣後商品淨額',exact:true});
  await deductionAmount.fill('60.50');
  await calculateDeduction.click();
  await expect(deductionPanel.getByRole('status')).toHaveText('已完成代扣款試算。');
  await expect(deductionPanel).toContainText('539.5');
  await expect(deductionPanel).toContainText('120');
  await deductionAmount.fill('601');
  await calculateDeduction.click();
  await expect(deductionPanel.getByRole('status')).toHaveText('試算商品淨額為負，須暫停並人工核對。');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${settlementCampaign}';`)).toBe('0');
  console.log('PASS: mobile agreed deductions estimate excludes shipping and flags a negative balance without creating a settlement');
  await deductionPanel.getByLabel('事先約定的查核依據',{exact:true}).fill('Synthetic prior agreement on the test deduction');
  await deductionPanel.getByRole('button',{name:'保存代扣款查核依據',exact:true}).click();
  await expect(deductionPanel.getByRole('status')).toHaveText('已登錄代扣款查核依據。');
  await settlementCampaignButton.click();
  const deductionReceipt=deductionPanel.locator('dl[aria-label="最近代扣款查核紀錄"]');
  await expect(deductionReceipt).toContainText('Synthetic prior agreement on the test deduction');
  await expect(deductionReceipt).toContainText('601');
  expect(sql(`select count(*) from private.group_buy_agreed_deduction_evidence_previews_v2
    where proposal_id='${settlementCampaign}' and product_net=600 and deduction=601 and shipping_balance=120;`)).toBe('1');
  console.log('PASS: mobile deduction evidence reloads the original amounts and agreement');
  await deductionAmount.fill('60.50');
  await calculateDeduction.click();
  await deductionPanel.getByLabel('事先約定的查核依據',{exact:true}).fill('=Synthetic second agreement for test deduction');
  await deductionPanel.getByRole('button',{name:'保存代扣款查核依據',exact:true}).click();
  await expect(deductionPanel.getByRole('status')).toHaveText('已登錄代扣款查核依據。');
  await settlementCampaignButton.click();
  const deductionHistory=deductionPanel.getByRole('region',{name:'歷次代扣款查核紀錄',exact:true});
  await deductionHistory.getByRole('button',{name:'查詢歷次代扣款查核',exact:true}).click();
  const deductionEntries=deductionHistory.getByRole('listitem');
  await expect(deductionEntries).toHaveCount(2);
  await expect(deductionEntries.nth(0)).toContainText('Synthetic second agreement for test deduction');
  await expect(deductionEntries.nth(0)).toContainText('539.5');
  await expect(deductionEntries.nth(1)).toContainText('Synthetic prior agreement on the test deduction');
  await expect(deductionEntries.nth(1)).toContainText('601');
  console.log('PASS: mobile deduction evidence history preserves separate agreements and amounts');
  await deductionEntries.nth(0).getByRole('button',{name:'連結目前快照以驗收',exact:true}).click();
  await expect(deductionPanel.getByRole('status')).toHaveText('已保存代扣款與快照的驗收關聯。');
  await settlementCampaignButton.click();
  await deductionHistory.getByRole('button',{name:'查詢歷次代扣款查核',exact:true}).click();
  await expect(deductionEntries.nth(0)).toContainText('已連結目前顯示的結算快照');
  await expect(deductionEntries.nth(1).getByRole('button')).toHaveCount(0);
  expect(sql(`select count(*) from private.group_buy_deduction_snapshot_links_v2 where snapshot_id='${secondSnapshot}';`)).toBe('1');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${settlementCampaign}';`)).toBe('0');
  console.log('PASS: mobile deduction evidence linked to the current snapshot survives reload');
  await snapshotPanel.getByRole('button',{name:'查看快照金額明細',exact:true}).click();
  const linkedDeduction=snapshotPanel.locator('dl[aria-label="快照代扣款驗收明細"]');
  await expect(linkedDeduction).toContainText('=Synthetic second agreement for test deduction');
  await expect(linkedDeduction).toContainText('539.5');
  const linkedDownloadPromise=historyAdminPage.waitForEvent('download');
  await snapshotPanel.getByRole('button',{name:'下載快照金額明細 CSV',exact:true}).click();
  const linkedStream=await (await linkedDownloadPromise).createReadStream();
  if(!linkedStream)throw new Error('Linked snapshot CSV download missing');
  const linkedChunks=[];
  for await(const chunk of linkedStream)linkedChunks.push(chunk);
  const linkedRows=new Map(parseCSVMatrix(Buffer.concat(linkedChunks).toString('utf8').slice(1)));
  expect(linkedRows.get('商品淨額')).toBe('600');
  expect(linkedRows.get('驗收代扣後商品淨額')).toBe('539.5');
  expect(linkedRows.get('驗收代扣款依據')).toBe("'=Synthetic second agreement for test deduction");
  console.log('PASS: mobile snapshot readback and CSV distinguish linked deduction evidence from original amounts');
  const approvalPanel=snapshotPanel.getByRole('region',{name:'結算核准驗收',exact:true});
  await approvalPanel.getByLabel('核准驗收說明',{exact:true}).fill('Synthetic snapshot reviewed');
  await approvalPanel.getByRole('button',{name:'記錄結算核准驗收',exact:true}).click();
  await expect(approvalPanel.getByRole('status')).toHaveText('已記錄結算核准驗收。');
  await settlementCampaignButton.click();
  await expect(approvalPanel).toContainText('Synthetic snapshot reviewed');
  expect(sql(`select count(*) from private.group_buy_settlement_approval_previews_v2 where snapshot_id='${secondSnapshot}';`)).toBe('1');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${settlementCampaign}';`)).toBe('0');
  await expect(approvalPanel.getByRole('button',{name:'記錄撥款驗收',exact:true})).toHaveCount(0);
  sql(`insert into public.group_buy_v2_staff_permissions(user_id,permission) values('${historyAdmin.id}','confirm_payout');`);
  await settlementCampaignButton.click();
  const payoutReceiptButton=approvalPanel.getByRole('button',{name:'下載撥款驗收紀錄 CSV',exact:true});
  await expect(payoutReceiptButton).toHaveCount(0);
  await approvalPanel.getByLabel('測試商品撥款金額',{exact:true}).fill('600');
  await approvalPanel.getByLabel('測試交易識別碼',{exact:true}).fill('TEST-mobile-payout');
  await approvalPanel.getByRole('button',{name:'記錄撥款驗收',exact:true}).click();
  await expect(approvalPanel.getByRole('status')).toHaveText('測試撥款金額須等於核准的商品淨額。');
  await expect(approvalPanel).toContainText('代扣後測試商品撥款金額 NT$ 539.5');
  await approvalPanel.getByLabel('測試商品撥款金額',{exact:true}).fill('539.50');
  await approvalPanel.getByRole('button',{name:'記錄撥款驗收',exact:true}).click();
  await expect(approvalPanel.getByRole('status')).toHaveText('已記錄撥款驗收。');
  await settlementCampaignButton.click();
  await expect(approvalPanel).toContainText('TEST-mobile-payout');
  async function downloadPayoutReceipt(expectedSnapshot) {
    const downloadPromise=historyAdminPage.waitForEvent('download');
    await payoutReceiptButton.click();
    const download=await downloadPromise;
    expect(download.suggestedFilename()).toBe(`group-buy-payout-preview-${expectedSnapshot}.csv`);
    const stream=await download.createReadStream();
    if(!stream)throw new Error('Payout receipt CSV download missing');
    const chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    const csv=Buffer.concat(chunks).toString('utf8');
    expect(csv[0]).toBe('\uFEFF');
    const entries=new Map(parseCSVMatrix(csv.slice(1)));
    expect(entries.get('快照編號')).toBe(expectedSnapshot);
    expect(entries.get('驗收時間（ISO 8601）')).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    return entries;
  }
  const positivePayoutReceipt=await downloadPayoutReceipt(secondSnapshot);
  expect(positivePayoutReceipt.get('檔次編號')).toBe(settlementCampaign);
  expect(positivePayoutReceipt.get('驗收方式')).toBe('測試撥款');
  expect(positivePayoutReceipt.get('測試商品撥款金額')).toBe('539.5');
  expect(positivePayoutReceipt.get('測試交易識別碼')).toBe('TEST-mobile-payout');
  expect(sql(`select count(*) from private.group_buy_payout_confirmation_previews_v2
    where proposal_id='${settlementCampaign}' and snapshot_id='${secondSnapshot}' and amount=539.50;`)).toBe('1');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${settlementCampaign}';`)).toBe('0');
  const zeroCampaign=randomUUID(), zeroOrder=randomUUID(), zeroTitle='Synthetic zero merchandise payout';
  sql(`insert into public.group_buy_proposals_v2(
      id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,
      scheduled_week,weekly_slot,status,proposer_category,required_reward_item_quantity,fee_base_snapshot,fee_per_order_snapshot
    ) values ('${zeroCampaign}','${historyMember.id}','${zeroTitle}',100,50,50,'Fixture delivery','Fixture return',
      '2099-03-02',2,'closed','individual_member',2,1000,0);
    insert into public.group_buy_v2_orders(
      id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,status,
      paid_at,verified_by,payment_reference,shipped_at,delivered_at
    ) values ('${zeroOrder}','${zeroCampaign}','${historyMember.id}','${randomUUID()}',20,50,120,
      now()+interval '1 hour','delivered',now()-interval '4 days','${historyAdmin.id}',
      'fixture-bank-${zeroOrder}',now()-interval '3 days',now()-interval '1 day');
    insert into private.group_buy_settlement_approval_preview_campaigns_v2 values('${zeroCampaign}');
    select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select private.group_buy_record_delivery_clearance_v2('${zeroOrder}','${randomUUID()}','Synthetic clearance');
    select private.group_buy_record_shipping_reconciliation_v2('${zeroCampaign}','${randomUUID()}',120,0,'Synthetic shipping');
    select public.admin_approve_group_buy_settlement_preview_v2('${zeroCampaign}',
      private.group_buy_capture_formal_settlement_snapshot_v2('${zeroCampaign}','${randomUUID()}'),'Synthetic zero approval');`);
  const zeroSnapshot=sql(`select id from private.group_buy_v2_formal_settlement_snapshots where proposal_id='${zeroCampaign}';`);
  await loadSettlementCampaigns.click();
  const zeroCampaignButton=historyAdminPage.getByRole('button',{name:zeroTitle,exact:true});
  await zeroCampaignButton.click();
  await expect(approvalPanel.getByLabel('測試交易識別碼',{exact:true})).toHaveCount(0);
  await approvalPanel.getByRole('button',{name:'記錄商品零額結案驗收',exact:true}).click();
  await expect(approvalPanel.getByRole('status')).toHaveText('已記錄商品零額結案驗收。');
  await zeroCampaignButton.click();
  await expect(approvalPanel).toContainText('商品零額，無銀行交易');
  const zeroPayoutReceipt=await downloadPayoutReceipt(zeroSnapshot);
  expect(zeroPayoutReceipt.get('檔次編號')).toBe(zeroCampaign);
  expect(zeroPayoutReceipt.get('驗收方式')).toBe('商品零額，無銀行交易');
  expect(zeroPayoutReceipt.get('測試商品撥款金額')).toBe('0');
  expect(zeroPayoutReceipt.get('測試交易識別碼')).toBe('');
  console.log('PASS: mobile payout receipt CSV preserves confirmed positive and zero amounts');
  const payoutRegister=historyAdminPage.getByRole('region',{name:'團購撥款驗收清單',exact:true});
  await payoutRegister.getByRole('button',{name:'查詢已確認撥款驗收',exact:true}).click();
  const registeredPayouts=payoutRegister.getByRole('listitem');
  await expect(registeredPayouts).toHaveCount(2);
  const registerTotals=payoutRegister.locator('dl[aria-label="符合條件的撥款驗收合計"] dd');
  await expect(registerTotals.nth(0)).toHaveText('2');
  await expect(registerTotals.nth(1)).toHaveText('1');
  await expect(registerTotals.nth(2)).toHaveText('1');
  await expect(registerTotals.nth(3)).toContainText('539.5');
  await expect(registeredPayouts.nth(0)).toContainText(zeroSnapshot);
  await expect(registeredPayouts.nth(0)).toContainText('商品零額，無銀行交易');
  await expect(registeredPayouts.nth(1)).toContainText(secondSnapshot);
  await expect(registeredPayouts.nth(1)).toContainText('TEST-mobile-payout');
  await expect(registeredPayouts.nth(1)).toContainText('539.5');
  console.log('PASS: mobile payout register lists confirmed receipts across campaigns');
  const laterPayoutSnapshot=sql(`select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select private.group_buy_record_shipping_reconciliation_v2('${settlementCampaign}','${randomUUID()}',120,0,'Shipping verified after payout preview');
    select private.group_buy_capture_formal_settlement_snapshot_v2('${settlementCampaign}','${randomUUID()}');`).split('\n').at(-1);
  expect(laterPayoutSnapshot).toMatch(/^[a-f0-9-]{36}$/);
  expect(laterPayoutSnapshot).not.toBe(secondSnapshot);
  await payoutRegister.getByRole('button',{name:'查詢已確認撥款驗收',exact:true}).click();
  const paidRegisterRow=registeredPayouts.nth(1);
  await paidRegisterRow.getByText('查看已驗收快照',{exact:true}).click();
  await paidRegisterRow.getByRole('button',{name:'查看快照金額明細',exact:true}).click();
  await expect(paidRegisterRow).toContainText(secondSnapshot);
  await expect(paidRegisterRow).toContainText('Independent second shipping check');
  await expect(paidRegisterRow).not.toContainText('Shipping verified after payout preview');
  await expect(paidRegisterRow.locator('dl[aria-label="快照代扣款驗收明細"]')).toContainText('539.5');
  console.log('PASS: mobile payout register opens the confirmed snapshot after a newer snapshot is captured');
  const registerKind=payoutRegister.getByLabel('驗收類型',{exact:true});
  const registerLookup=payoutRegister.getByLabel('快照編號或測試交易識別碼',{exact:true});
  const searchRegister=payoutRegister.getByRole('button',{name:'查詢已確認撥款驗收',exact:true});
  await registerKind.selectOption('zero');
  await searchRegister.click();
  await expect(registeredPayouts).toHaveCount(1);
  await expect(registeredPayouts.first()).toContainText(zeroSnapshot);
  const registerDownload=payoutRegister.getByRole('button',{name:'下載此頁撥款驗收清單 CSV',exact:true});
  async function readRegisterDownload() {
    const downloadPromise=historyAdminPage.waitForEvent('download');
    await registerDownload.click();
    const download=await downloadPromise;
    expect(download.suggestedFilename()).toBe('group-buy-payout-preview-register-page-1.csv');
    const stream=await download.createReadStream();
    if(!stream)throw new Error('Payout register CSV download missing');
    const chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    const csv=Buffer.concat(chunks).toString('utf8');
    expect(csv[0]).toBe('\uFEFF');
    return parseCSVMatrix(csv.slice(1));
  }
  const zeroRegisterCsv=await readRegisterDownload();
  expect(zeroRegisterCsv).toHaveLength(2);
  expect(zeroRegisterCsv[1]).toEqual([zeroTitle,zeroCampaign,zeroSnapshot,expect.stringMatching(/^\d{4}-/),
    '商品零額，無銀行交易','TWD','0','']);
  await registerKind.selectOption('positive');
  await registerLookup.fill('TEST-mobile-payout');
  await searchRegister.click();
  await expect(registeredPayouts.first()).toContainText(secondSnapshot);
  const positiveRegisterCsv=await readRegisterDownload();
  expect(positiveRegisterCsv).toHaveLength(2);
  expect(positiveRegisterCsv[1]).toEqual([settlementTitle,settlementCampaign,secondSnapshot,expect.stringMatching(/^\d{4}-/),
    '測試撥款','TWD','539.5','TEST-mobile-payout']);
  await registerLookup.fill('TEST-mobile');
  await searchRegister.click();
  await expect(registeredPayouts).toHaveCount(0);
  await expect(registerDownload).toHaveCount(0);
  console.log('PASS: mobile payout register CSV exports only the filtered page and preserves zero amounts');
  const confirmedLocalDate=sql(`select to_char(confirmed_at at time zone 'Asia/Taipei','YYYY-MM-DD')
    from private.group_buy_payout_confirmation_previews_v2 where snapshot_id='${secondSnapshot}';`);
  const registerFrom=payoutRegister.getByLabel('確認起日（台灣時間）',{exact:true});
  const registerThrough=payoutRegister.getByLabel('確認迄日（台灣時間）',{exact:true});
  await registerLookup.fill('TEST-mobile-payout');
  await registerFrom.fill(confirmedLocalDate);
  await registerThrough.fill(confirmedLocalDate);
  await searchRegister.click();
  await expect(registeredPayouts.first()).toContainText(secondSnapshot);
  expect(await readRegisterDownload()).toEqual(positiveRegisterCsv);
  await registerThrough.fill('2000-01-01');
  await searchRegister.click();
  await expect(payoutRegister.getByRole('status')).toHaveText('開始日期不得晚於結束日期。');
  await expect(registerDownload).toHaveCount(0);
  console.log('PASS: mobile payout register filters Taiwan confirmation dates and exports matching receipts');
  await registerThrough.fill(confirmedLocalDate);
  await searchRegister.click();
  await expect(registerTotals.nth(0)).toHaveText('1');
  await expect(registerTotals.nth(1)).toHaveText('1');
  await expect(registerTotals.nth(2)).toHaveText('0');
  await expect(registerTotals.nth(3)).toContainText('539.5');
  console.log('PASS: mobile payout register totals follow the applied date and reference filters');
  const fullRegisterDownload=payoutRegister.getByRole('button',{name:'下載全部符合條件的撥款驗收 CSV',exact:true});
  await registerLookup.fill('TEST-unsubmitted');
  const fullDownloadPromise=historyAdminPage.waitForEvent('download');
  await fullRegisterDownload.click();
  const fullDownload=await fullDownloadPromise;
  expect(fullDownload.suggestedFilename()).toBe('group-buy-payout-preview-register-filtered.csv');
  const fullStream=await fullDownload.createReadStream();
  if(!fullStream)throw new Error('Full payout register CSV download missing');
  const fullChunks=[];
  for await(const chunk of fullStream)fullChunks.push(chunk);
  expect(parseCSVMatrix(Buffer.concat(fullChunks).toString('utf8').slice(1))).toEqual(positiveRegisterCsv);
  console.log('PASS: mobile full payout register CSV uses the submitted filters instead of draft changes');
  console.log('PASS: mobile payout register filters zero receipts and finds exact test references');
  expect(sql(`select count(*) from private.group_buy_payout_confirmation_previews_v2
    where proposal_id='${zeroCampaign}' and snapshot_id='${zeroSnapshot}' and amount=0 and reference is null;`)).toBe('1');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${zeroCampaign}';`)).toBe('0');
  console.log('PASS: mobile zero merchandise payout closure without bank reference');
  const negativeCampaign=randomUUID(), negativeOrder=randomUUID(), negativeTitle='Synthetic negative merchandise balance';
  sql(`insert into public.group_buy_proposals_v2(
      id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,
      scheduled_week,weekly_slot,status,proposer_category,required_reward_item_quantity,fee_base_snapshot,fee_per_order_snapshot
    ) values ('${negativeCampaign}','${historyMember.id}','${negativeTitle}',100,50,50,'Fixture delivery','Fixture return',
      '2099-03-09',2,'closed','individual_member',2,1000,0);
    insert into public.group_buy_v2_orders(
      id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,status,
      paid_at,verified_by,payment_reference,shipped_at,delivered_at
    ) values ('${negativeOrder}','${negativeCampaign}','${historyMember.id}','${randomUUID()}',10,50,120,
      now()+interval '1 hour','delivered',now()-interval '4 days','${historyAdmin.id}',
      'fixture-bank-${negativeOrder}',now()-interval '3 days',now()-interval '1 day');
    select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select private.group_buy_record_delivery_clearance_v2('${negativeOrder}','${randomUUID()}','Synthetic clearance');`);
  await loadSettlementCampaigns.click();
  const negativeCampaignButton=historyAdminPage.getByRole('button',{name:negativeTitle,exact:true});
  const negativePanel=historyAdminPage.getByRole('region',{name:'負額人工核對驗收'});
  await negativeCampaignButton.click();
  await expect(settlementDetails).toContainText('商品淨額為負，須人工核對');
  await expect(negativePanel).toHaveCount(0);
  sql(`insert into private.group_buy_settlement_approval_preview_campaigns_v2 values('${negativeCampaign}');`);
  await negativeCampaignButton.click();
  await negativePanel.getByLabel('負額核對說明').fill('Synthetic manual review, retain hold');
  await negativePanel.getByRole('button',{name:'記錄負額人工核對驗收',exact:true}).click();
  await expect(negativePanel).toContainText('Synthetic manual review, retain hold');
  await negativeCampaignButton.click();
  await expect(negativePanel).toContainText('NT$ -500');
  await expect(negativePanel.getByRole('button')).toHaveCount(0);
  await expect(settlementDetails.getByRole('button',{name:'保存結算快照',exact:true})).toHaveCount(0);
  expect(sql(`select count(*) from private.group_buy_negative_balance_reviews_v2
    where proposal_id='${negativeCampaign}' and recorded_by='${historyAdmin.id}';`)).toBe('1');
  expect(sql(`select count(*) from public.group_buy_v2_settlements where proposal_id='${negativeCampaign}';`)).toBe('0');
  expect(sql(`select count(*) from private.group_buy_payout_confirmation_previews_v2 where proposal_id='${negativeCampaign}';`)).toBe('0');
  console.log('PASS: mobile negative merchandise review evidence preserves settlement hold');
  const linkedNegativeCampaign=randomUUID(), linkedNegativeOrder=randomUUID();
  const linkedNegativeTitle='Synthetic deduction-induced negative payout';
  sql(`insert into public.group_buy_proposals_v2(
      id,proposer_user_id,title,retail_price,group_price,quantity_limit,fulfillment_terms,return_terms,
      scheduled_week,weekly_slot,status,proposer_category,required_reward_item_quantity,fee_base_snapshot,fee_per_order_snapshot
    ) select '${linkedNegativeCampaign}',proposer_user_id,'${linkedNegativeTitle}',retail_price,group_price,quantity_limit,
      fulfillment_terms,return_terms,scheduled_week,3,status,proposer_category,required_reward_item_quantity,
      fee_base_snapshot,fee_per_order_snapshot from public.group_buy_proposals_v2 where id='${zeroCampaign}';
    insert into public.group_buy_v2_orders(
      id,proposal_id,buyer_id,request_id,quantity,unit_price,shipping_fee,expires_at,status,
      paid_at,verified_by,payment_reference,shipped_at,delivered_at
    ) select '${linkedNegativeOrder}','${linkedNegativeCampaign}',buyer_id,'${randomUUID()}',21,unit_price,shipping_fee,
      expires_at,status,paid_at,verified_by,'fixture-bank-${linkedNegativeOrder}',shipped_at,delivered_at
      from public.group_buy_v2_orders where id='${zeroOrder}';
    insert into private.group_buy_settlement_approval_preview_campaigns_v2 values('${linkedNegativeCampaign}');
    select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select private.group_buy_record_delivery_clearance_v2('${linkedNegativeOrder}','${randomUUID()}','Synthetic clearance');
    select private.group_buy_record_shipping_reconciliation_v2('${linkedNegativeCampaign}','${randomUUID()}',120,0,'Synthetic shipping');
    select set_config('test.linked_snapshot',private.group_buy_capture_formal_settlement_snapshot_v2(
      '${linkedNegativeCampaign}','${randomUUID()}')::text,false);
    select public.admin_link_group_buy_deduction_snapshot_preview_v2('${linkedNegativeCampaign}',current_setting('test.linked_snapshot')::uuid,
      public.admin_record_group_buy_agreed_deduction_evidence_preview_v2('${linkedNegativeCampaign}','${randomUUID()}',51,50,120,'Synthetic agreement'));
    select public.admin_approve_group_buy_settlement_preview_v2(
      '${linkedNegativeCampaign}',current_setting('test.linked_snapshot')::uuid,'Synthetic approved snapshot with held payout');`);
  await loadSettlementCampaigns.click();
  const linkedNegativeButton=historyAdminPage.getByRole('button',{name:linkedNegativeTitle,exact:true});
  await linkedNegativeButton.click();
  await negativePanel.getByLabel('負額核對說明').fill('Synthetic deduction review, retain hold');
  await negativePanel.getByRole('button',{name:'記錄負額人工核對驗收',exact:true}).click();
  await expect(negativePanel).toContainText('Synthetic deduction review, retain hold');
  await linkedNegativeButton.click();
  await expect(negativePanel).toContainText('NT$ -1');
  await expect(approvalPanel).toContainText('代扣後商品淨額為負，須人工核對。');
  await expect(approvalPanel.getByRole('button',{name:/記錄.*驗收/})).toHaveCount(0);
  expect(sql(`select count(*) from private.group_buy_payout_confirmation_previews_v2 where proposal_id='${linkedNegativeCampaign}';`)).toBe('0');
  console.log('PASS: mobile linked deduction negative balance can be reviewed while payout stays held');
  sql(`select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
    select private.group_buy_record_shipping_reconciliation_v2('${linkedNegativeCampaign}','${randomUUID()}',120,0,'New shipping reconciliation');`);
  await linkedNegativeButton.click();
  await expect(snapshotPanel).toContainText('與目前查核不同，須重新確認');
  await expect(negativePanel).toHaveCount(0);
  const negativeHistory=settlementDetails.getByRole('region',{name:'歷次負額核對紀錄',exact:true});
  await negativeHistory.getByText('歷次負額核對紀錄',{exact:true}).click();
  const historicalReview=negativeHistory.getByRole('listitem');
  await expect(historicalReview).toContainText('Synthetic deduction review, retain hold');
  await expect(historicalReview).toContainText('代扣後商品淨額');
  await expect(historicalReview).toContainText('結算快照編號');
  console.log('PASS: mobile negative balance history preserves deduction review after the snapshot becomes stale');

  sql(`delete from public.group_buy_v2_staff_permissions where user_id='${historyAdmin.id}' and permission='confirm_payout';`);
  console.log('PASS: mobile settlement approval and payout evidence preview excluding shipping and operational settlement');
  sql(`delete from public.group_buy_v2_staff_permissions where user_id='${historyAdmin.id}' and permission='approve_settlement';`);
  await loadSettlementCampaigns.click();
  await expect(historyAdminPage.getByText('無法讀取檔次，請確認管理員帳號具有團購結算權限後重試。',{exact:true})).toBeVisible();
  await expect(settlementDetails).toHaveCount(0);
  console.log('PASS: mobile formal settlement review denies missing roles, shows delivery holds and separate shipping after clearance, and clears the view on access revocation');

  await historyAdminPage.goto('http://127.0.0.1:3301/admin/queue');
  await expect(historyAdminPage.locator('#mail-routing')).toContainText('管理通知尚未設定獨立寄信憑證。');
  await expect(historyAdminPage.getByRole('button',{name:'檢查寄信連線（不寄信）',exact:true})).toBeDisabled();
  await expect(historyAdminPage.locator('.liveAccountLoading')).toHaveCount(0);
  await expect(historyAdminPage.locator('.workflowNotice[role="alert"]')).toHaveCount(0);
  const mailAdminClient=createClient(env.API_URL,publicKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const mailAdminLogin=await mailAdminClient.auth.signInWithPassword({email:historyAdmin.email,password});
  if(mailAdminLogin.error)throw new Error('Disposable mail admin login failed');
  const blockedTest=await historyAdminPage.request.post('http://127.0.0.1:3301/api/admin/mail',{headers:{Origin:'http://127.0.0.1:3301',Authorization:`Bearer ${mailAdminLogin.data.session.access_token}`,'X-RCSCA-Mail-Action':'send_test'}});
  expect(blockedTest.status()).toBe(503);
  expect(await blockedTest.json()).toEqual({state:'not_configured'});
  console.log('PASS: admin SMTP diagnostics fail closed without private credentials; no verification mail sent');
  let testMailRequests=0,releaseTestMail=()=>{};
  const testMailGate=new Promise(resolve=>{releaseTestMail=resolve;});
  await historyAdminPage.route('**/api/admin/mail',async route=>{
    const request=route.request();
    if(request.headers()['x-rcsca-mail-action']==='send_test'){
      testMailRequests++;await testMailGate;
      await route.fulfill({contentType:'application/json',body:'{"state":"test_accepted","delivery_verified":false}'});
    }else await route.fulfill({contentType:'application/json',body:JSON.stringify({state:request.method()==='GET'?'configured':'connection_verified'})});
  });
  await historyAdminPage.reload();
  await expect(historyAdminPage.getByRole('button',{name:'寄送一封測試信',exact:true})).toBeDisabled();
  await historyAdminPage.getByRole('button',{name:'檢查寄信連線（不寄信）',exact:true}).click();
  await historyAdminPage.getByRole('button',{name:'寄送一封測試信',exact:true}).click();
  await expect.poll(()=>testMailRequests).toBe(1);
  await historyAdminPage.getByRole('button',{name:'正在寄送測試信…',exact:true}).dispatchEvent('click');
  expect(testMailRequests).toBe(1);
  releaseTestMail();
  await expect(historyAdminPage.getByRole('button',{name:'測試信已交寄',exact:true})).toBeDisabled();
  await expect(historyAdminPage.locator('#mail-routing')).toContainText('目前尚未確認送達');
  await historyAdminPage.unroute('**/api/admin/mail');
  console.log('PASS: synthetic mail UI requires verification and explicit action, prevents overlapping sends, and distinguishes acceptance from delivery; SMTP sending mocked');
  const outboxHeaders={Origin:'http://127.0.0.1:3301',Authorization:`Bearer ${mailAdminLogin.data.session.access_token}`};
  const deniedEnable=await historyAdminPage.request.post('http://127.0.0.1:3301/api/admin/mail/outbox',{headers:outboxHeaders,data:{action:'set_manual',enabled:true,receipt_confirmed:false}});
  expect(deniedEnable.status()).toBe(409);
  const noCredentialsSend=await historyAdminPage.request.post('http://127.0.0.1:3301/api/admin/mail/outbox',{headers:outboxHeaders,data:{action:'send_next'}});
  expect(noCredentialsSend.status()).toBe(503);
  expect(await noCredentialsSend.json()).toMatchObject({state:'not_configured'});
  let manualEnabled=false,automaticEnabled=false,outboxSends=0,outboxRetries=0,releaseOutboxSend=()=>{};
  const outboxGate=new Promise(resolve=>{releaseOutboxSend=resolve;});
  const outboxItems=[{id:'10c95f11-60c1-4e1a-bfd9-121a80043114',source_kind:'enterprise_applications',state:'pending',attempts:0,failure_code:null,created_at:'2026-10-18T00:00:00Z',retry_after:'2026-01-01T00:00:00Z'},
   {id:'20c95f11-60c1-4e1a-bfd9-121a80043114',source_kind:'membership_applications',state:'unknown',attempts:1,failure_code:'unconfirmed',created_at:'2026-10-18T00:00:00Z',retry_after:'2026-01-01T00:00:00Z'}];
  await historyAdminPage.route('**/api/admin/mail/outbox',async route=>{
    const req=route.request();
    if(req.method()==='GET')return route.fulfill({contentType:'application/json',body:JSON.stringify({manual_enabled:manualEnabled,automatic_enabled:automaticEnabled,automatic_ready:true,scheduler_tick_at:new Date().toISOString(),worker_seen_at:new Date().toISOString(),last_run:null,items:outboxItems,counts:Object.fromEntries(['pending','sending','accepted','failed','unknown'].map(state=>[state,outboxItems.filter(item=>item.state===state).length]))})});
    const body=req.postDataJSON();
    if(body.action==='set_manual')manualEnabled=body.enabled;
    if(body.action==='set_automatic'){if(body.enabled)expect(body.receipt_confirmed).toBe(true);automaticEnabled=body.enabled;}
    if(body.action==='retry'){expect(body.duplicate_checked).toBe(true);outboxRetries++;}
    if(body.action==='send_next'){outboxSends++;await outboxGate;outboxItems[0].state='accepted';}
    await route.fulfill({contentType:'application/json',body:JSON.stringify({state:body.action==='send_next'?'send_accepted':body.action==='retry'?'retry_queued':'updated'})});
  });
  await historyAdminPage.reload();
  const outboxSection=historyAdminPage.locator('#mail-outbox');
  await expect(outboxSection.getByRole('button',{name:'啟用手動交寄',exact:true})).toBeDisabled();
  await expect(outboxSection.getByRole('button',{name:'啟用自動寄送',exact:true})).toBeDisabled();
  await expect(outboxSection.getByRole('button',{name:'交寄下一封通知',exact:true})).toBeDisabled();
  await outboxSection.getByRole('checkbox').check();
  await outboxSection.getByRole('button',{name:'啟用自動寄送',exact:true}).click();
  await expect(outboxSection.getByRole('button',{name:'暫停自動寄送',exact:true})).toBeEnabled();
  expect(outboxSends).toBe(0);
  await outboxSection.getByRole('button',{name:'暫停自動寄送',exact:true}).click();
  await expect(outboxSection.getByRole('button',{name:'啟用自動寄送',exact:true})).toBeEnabled();
  await outboxSection.getByRole('button',{name:'啟用手動交寄',exact:true}).click();
  await expect(outboxSection.getByRole('button',{name:'停用手動交寄',exact:true})).toBeEnabled();
  expect(outboxSends).toBe(0);
  await outboxSection.getByRole('button',{name:'交寄下一封通知',exact:true}).click();
  await expect.poll(()=>outboxSends).toBe(1);
  await outboxSection.getByRole('button',{name:'正在處理通知…',exact:true}).dispatchEvent('click');
  expect(outboxSends).toBe(1);
  releaseOutboxSend();
  await expect(outboxSection.getByRole('status')).toContainText('實際收到仍需到信箱確認');
  historyAdminPage.once('dialog',dialog=>dialog.dismiss());
  await outboxSection.getByRole('button',{name:'核對信箱後排入重試',exact:true}).click();
  expect(outboxRetries).toBe(0);
  historyAdminPage.once('dialog',dialog=>dialog.accept());
  await outboxSection.getByRole('button',{name:'核對信箱後排入重試',exact:true}).click();
  await expect.poll(()=>outboxRetries).toBe(1);
  await expect(outboxSection.getByRole('status')).toContainText('依目前啟用的寄送模式處理');
  expect(outboxSends).toBe(1);
  await expect.poll(()=>historyAdminPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await historyAdminPage.unroute('**/api/admin/mail/outbox');
  console.log('PASS: mobile admin outbox requires receipt confirmation and explicit single send, prevents overlapping actions, confirms uncertain retry and never auto-sends; SMTP sending mocked');
  await historyAdminPage.goto('http://127.0.0.1:3301/admin/members/legacy');
  await expect(historyAdminPage.getByRole('heading',{name:'未註冊會員名冊匯入',exact:true})).toBeVisible();
  await historyAdminPage.getByLabel('選取待認領會員CSV').setInputFiles({name:'legacy.csv',mimeType:'text/csv',buffer:Buffer.from(legacyCSVTemplate()+`${historyName},永久會員,2018-03-01,2026,${historyMember.email},0900000000,,1990-02-28,Synthetic source\r\n`)});
  await historyAdminPage.getByRole('button',{name:'預覽核對',exact:true}).click();
  await expect(historyAdminPage.getByRole('status')).toContainText('可匯入 1／1 筆');
  await historyAdminPage.getByLabel('名冊來源與核對依據').fill('Disposable synthetic roster');
  await historyAdminPage.getByRole('checkbox',{name:/已核對來源/}).check();
  await historyAdminPage.getByRole('button',{name:'確認匯入待認領名冊',exact:true}).click();
  await expect(historyAdminPage.getByRole('status')).toContainText('已保存 1 筆');
  const historyPage=await (await browser.newContext({viewport:{width:390,height:844}})).newPage();diagnosticPages.push(historyPage);
  await login(historyPage,historyMember,'/membership/claim');
  await historyPage.getByLabel('會員姓名＊',{exact:true}).fill(historyName);
  await historyPage.getByRole('button',{name:'以已驗證信箱比對',exact:true}).click();
  await expect(historyPage.getByText('已找到信箱與姓名相符的資料，請確認：',{exact:true})).toBeVisible();
  await expect(historyPage.locator('.privacyCallout')).toContainText('2018-03-01');
  await historyPage.getByRole('checkbox',{name:/我確認為本人/}).check();
  await historyPage.getByRole('button',{name:'送出認領申請',exact:true}).click();
  await expect(historyPage.getByRole('status')).toContainText('認領申請已送出');
  await historyPage.reload();
  await expect(historyPage.getByRole('heading',{name:'認領進度：待協會核對',exact:true})).toBeVisible();
  await expect(historyPage.getByRole('form',{name:'歷年會員認領申請',exact:true})).toHaveCount(0);
  await historyAdminPage.getByRole('button',{name:'重新讀取',exact:true}).click();
  const claimCard=historyAdminPage.locator('article').filter({has:historyAdminPage.getByRole('heading',{name:historyName,exact:true})});
  await claimCard.getByRole('button',{name:'檢視認領',exact:true}).click();
  await historyAdminPage.getByLabel('結果',{exact:true}).selectOption('approve');
  await historyAdminPage.getByLabel('選擇經核對的原始名冊').selectOption({label:`${historyName} · 2018-03-01 · 永久 · 2026年度`});
  await historyAdminPage.getByRole('checkbox',{name:/已獨立核對本人身分/}).check();
  await historyAdminPage.getByLabel('審核依據與回覆＊').fill('Independent synthetic identity and eligibility review');
  await historyAdminPage.getByRole('button',{name:'確認處理認領',exact:true}).click();
  await expect(historyAdminPage.getByRole('status')).toContainText('已連結原始會籍');
  await historyPage.reload();
  await expect(historyPage.getByRole('heading',{name:'認領進度：已核准',exact:true})).toBeVisible();
  await historyPage.getByRole('link',{name:'查看會籍、年資與生日資料 →',exact:true}).click();
  await expect(historyPage.getByText('會員身分：永久會員（有效）',{exact:true})).toBeVisible();
  await expect(historyPage.getByText('原始入會日期：2018-03-01',{exact:true})).toBeVisible();
  await expect(historyPage.getByLabel('生日',{exact:true})).toHaveValue('1990-02-28');
  await historyPage.getByLabel('生日',{exact:true}).fill('1992-02-29');
  await historyPage.getByRole('checkbox',{name:/我願意讓協會使用生日/}).check();
  await historyPage.getByRole('button',{name:'儲存生日資料',exact:true}).click();
  await expect(historyPage.getByRole('region',{name:'會籍與生日資料'}).getByRole('status').filter({hasText:'生日資料已儲存'})).toBeVisible();
  await historyPage.reload();await expect(historyPage.getByLabel('生日',{exact:true})).toHaveValue('1992-02-29');
  const basicProfile=historyPage.getByRole('form',{name:'基本資料',exact:true});
  await basicProfile.getByLabel('顯示名稱',{exact:true}).fill('Synthetic updated display');
  await basicProfile.getByLabel('手機',{exact:true}).fill('0912345678');
  await basicProfile.getByRole('button',{name:'儲存基本資料',exact:true}).click();
  await expect(historyPage.getByRole('region',{name:'基本資料',exact:true}).getByRole('status').filter({hasText:'已儲存。'})).toHaveText('已儲存。');
  expect(sql(`select display_name||'|'||mobile from public.profiles where id='${historyMember.id}'`)).toBe('Synthetic updated display|0912345678');
  await historyPage.reload();await expect(basicProfile.getByLabel('顯示名稱',{exact:true})).toHaveValue('Synthetic updated display');
  await expect(historyPage.getByLabel('生日',{exact:true})).toHaveValue('1992-02-29');
  await historyPage.getByRole('navigation',{name:'個人資料後續操作',exact:true}).getByRole('link',{name:'入會／續會與申請進度 →',exact:true}).click();
  await expect(historyPage).toHaveURL('http://127.0.0.1:3301/membership/apply');
  await expect(historyPage.getByRole('heading',{name:'申請進度',exact:true})).toBeVisible();
  await historyPage.goto('http://127.0.0.1:3301/account/profile');
  await expect(historyPage.getByLabel('生日',{exact:true})).toHaveValue('1992-02-29');
  console.log('PASS: real mobile basic profile save → owner-scoped RPC → database values → reload retains profile and birthday → membership application progress');
  await historyAdminPage.goto('http://127.0.0.1:3301/admin/members/birthdays');
  await historyAdminPage.getByLabel('月份').selectOption('2');
  await expect(historyAdminPage.getByRole('heading',{name:historyName,exact:true})).toBeVisible();
  await expect(historyAdminPage.locator('article').filter({hasText:historyName})).toContainText('2月29日');
  const birthdayDownloads=[];
  historyAdminPage.on('download',download=>birthdayDownloads.push(download));
  const birthdayDownloadPromise=historyAdminPage.waitForEvent('download');
  await historyAdminPage.getByRole('button',{name:'匯出本月生日名單 CSV',exact:true}).click();
  const birthdayDownload=await birthdayDownloadPromise;
  if(birthdayDownload.suggestedFilename()!=='member-birthdays-02.csv')throw new Error('Birthday export month mismatch');
  const birthdayStream=await birthdayDownload.createReadStream();
  if(!birthdayStream)throw new Error('Birthday CSV download missing');
  const birthdayChunks=[];for await(const chunk of birthdayStream)birthdayChunks.push(chunk);
  const birthdayCSV=Buffer.concat(birthdayChunks).toString('utf8');
  const birthdayMatrix=parseCSVMatrix(birthdayCSV.slice(1));
  if(birthdayCSV[0]!=='\uFEFF'||JSON.stringify(birthdayMatrix)!==JSON.stringify([['會員姓名','生日月份','生日日期','會籍類型'],[historyName,'2','29','永久會員']]))throw new Error('Birthday CSV fields/data mismatch');
  if(birthdayCSV.includes('1992')||birthdayCSV.includes(historyMember.email)||birthdayCSV.includes('0900000000'))throw new Error('Birthday CSV leaked private fields');
  await historyPage.getByRole('checkbox',{name:/我願意讓協會使用生日/}).uncheck();
  await historyPage.getByRole('button',{name:'儲存生日資料',exact:true}).click();
  await expect(historyPage.getByRole('region',{name:'會籍與生日資料'}).getByRole('status').filter({hasText:'生日資料已儲存'})).toBeVisible();
  await historyAdminPage.getByRole('button',{name:'匯出本月生日名單 CSV',exact:true}).click();
  await expect(historyAdminPage.getByText('本月已沒有符合條件的會員，未產生匯出檔案。',{exact:true})).toBeVisible();
  if(birthdayDownloads.length!==1)throw new Error('Revoked greeting consent still exported');
  await expect(historyAdminPage.getByRole('button',{name:'匯出本月生日名單 CSV',exact:true})).toBeDisabled();
  await historyPage.goto('http://127.0.0.1:3301/admin/members/birthdays');
  await expect(historyPage.getByRole('alert').filter({hasText:'目前帳號沒有會員管理權限'})).toBeVisible();
  await expect(historyPage.getByRole('button',{name:'匯出本月生日名單 CSV',exact:true})).toBeDisabled();
  for(const p of [historyPage,historyAdminPage]) if(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Member history overflows mobile');
  console.log('PASS: mobile legacy CSV preview/import → verified email prefill → independent review → birthday edit/reload → opted-in month list and private CSV → fresh consent recheck blocks revoked export → ordinary member denied');
  await historyPage.context().close();await historyAdminPage.context().close();

  // Read only the disposable mail sink; no real messages are sent or inspected.
  const mailURL = env.INBUCKET_URL || env.MAILPIT_URL;
  if (!mailURL || !/^http:\/\/(127\.0\.0\.1|localhost):/.test(mailURL)) throw new Error('Disposable mail sink required');
  async function verificationLink(email) {
    let link;
    await expect.poll(async () => {
      for (const legacy of [false,true]) {
        try {
          const mailbox = email.split('@')[0];
          const listPath = legacy ? `/api/v1/mailbox/${mailbox}` : '/api/v1/messages';
          const response = await fetch(new URL(listPath,mailURL));
          if (!response.ok) continue;
          const listing = await response.json();
          const messages = legacy ? listing : listing.messages;
          const message = messages?.find(item => legacy || item.To?.some(to => to.Address === email));
          if (!message) continue;
          const detailPath = legacy ? `/api/v1/mailbox/${mailbox}/${message.id}` : `/api/v1/message/${message.ID}`;
          const detail = await (await fetch(new URL(detailPath,mailURL))).json();
          const html = legacy ? detail.body?.html : detail.HTML;
          const links = [...(html || '').matchAll(/href=["']([^"']+)["']/g)];
          link = links.map(match=>match[1].replaceAll('&amp;','&')).find(value=>value.includes('/auth/v1/verify'));
          if (link && new URL(link).origin === new URL(env.API_URL).origin) return true;
        } catch { /* Mail delivery may still be pending. */ }
      }
      return false;
    },{timeout:30000,message:'Disposable registration verification email received'}).toBe(true);
    return link;
  }
  for (const enterprise of [false,true]) {
    const page = await (await browser.newContext({viewport:{width:390,height:844}})).newPage();
    diagnosticPages.push(page);
    page.on('pageerror',error=>console.error('Disposable registration browser error:',error.message));
    page.on('response',response=>{if(response.url().startsWith(env.API_URL)&&response.status()>=400)console.error('Disposable registration API failure:',response.status(),new URL(response.url()).pathname)});
    const email = `signup-${randomUUID()}@example.test`;
    if (enterprise) {
      await page.goto('http://127.0.0.1:3301/1percent-partner');
      await page.getByRole('link',{name:'企業/團體/店家 共享合作夥伴註冊 →',exact:true}).click();
    } else {
      await page.goto('http://127.0.0.1:3301/login?next=%2Faccount');
      await page.getByRole('link',{name:'個人註冊 →',exact:true}).click();
    }
    await expect(page.getByRole('button',{name:enterprise?'企業/團體/店家 共享合作夥伴註冊':'個人註冊',exact:true})).toHaveAttribute('aria-pressed','true');
    await page.getByLabel('電子郵件',{exact:true}).fill(email);
    await page.getByRole('button',{name:'寄送註冊驗證連結',exact:true}).click();
    await expect(page.getByRole('status')).toContainText('驗證連結已寄出',{timeout:30000});
    if(sql(`select count(*) from auth.users where email='${email}' and email_confirmed_at is not null;`)!=='0') throw new Error('Registration confirmed email before verification');
    await page.goto(await verificationLink(email));
    await expect(page).toHaveURL(`http://127.0.0.1:3301${enterprise?'/1percent-partner/apply':'/account'}`,{timeout:30000});
    const id = sql(`select id from auth.users where email='${email}' and email_confirmed_at is not null;`);
    if (!id || sql(`select count(*) from public.profiles where id='${id}';`)!=='1') throw new Error('Verified registration profile missing');
    if(sql(`select (select count(*) from public.memberships where user_id='${id}' and status='active')+(select count(*) from public.admin_roles where user_id='${id}');`)!=='0') throw new Error('Registration unexpectedly granted membership or admin');
    if (enterprise) {
      const signupCompany=`Signup enterprise ${randomUUID()}`;
      for(const [label,value] of Object.entries({'企業/團體/店家名稱＊':signupCompany,'統一編號＊':'12345678','所在縣市＊':'臺北市','企業/團體/店家地址＊':'Synthetic registration address','網站（選填）':'https://example.test'})) await page.getByLabel(label,{exact:true}).fill(value);
      await page.getByLabel('主要產業大類＊',{exact:true}).selectOption('events');
      await page.getByLabel('主要產業細項＊',{exact:true}).selectOption('events.planning');
      await page.getByLabel('其他專業／服務',{exact:true}).selectOption('design.video');
      await page.getByRole('button',{name:'新增專業',exact:true}).click();
      await page.getByRole('button',{name:'下一步 →',exact:true}).click();
      for(const [label,value] of Object.entries({'窗口姓名＊':'Synthetic signup contact','窗口職稱＊':'專案經理','聯絡 Email＊':email,'公司電話＊':'02-20000000','分機（選填）':'123','手機＊':'0900000000'})) await page.getByLabel(label,{exact:true}).fill(value);
      await page.getByRole('button',{name:'下一步 →',exact:true}).click();
      await page.getByLabel('提供類型＊',{exact:true}).selectOption('both');
      await page.getByLabel('1% 產品／服務內容＊',{exact:true}).fill('Synthetic product and event service; once per month; Taipei; discuss scheduling.');
      await page.getByLabel('每期提供數量',{exact:true}).fill('12');
      await page.getByLabel('預計提供月份／季度',{exact:true}).fill('每年 6 月');
      await page.getByLabel('同步提案服務名稱（選填）',{exact:true}).fill('Synthetic registration service');
      await page.getByLabel('本次提案年度',{exact:true}).fill('2027');
      await page.getByLabel('同步提案商品名稱（選填）',{exact:true}).fill('Synthetic registration product');
      await page.getByLabel('商品規格與說明',{exact:true}).fill('Synthetic resource specifications');
      await page.getByLabel('商品提案年度',{exact:true}).fill('2027');
      await page.getByLabel('商品提案數量',{exact:true}).fill('8');
      await page.getByLabel('商品參考市價（NT$／件）',{exact:true}).fill('250');
      await page.getByLabel('商品參考市價佐證',{exact:true}).fill('Synthetic confidential retailer quote');
      await page.getByLabel('商品照片（選填，最多五張）',{exact:true}).setInputFiles({
        name:'synthetic-product.png', mimeType:'image/png',
        buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGPsKXBjoAZgooopowaNGjRq0KhBowaNGkQRAABFEQFybJFhWAAAAABJRU5ErkJggg==','base64'),
      });
      await expect(page.getByText(/已選擇 1 張商品照片/)).toBeVisible();
      await page.getByRole('checkbox',{name:/我同意審核通過後/}).check();
      await page.getByLabel('共享專業網絡公開介紹＊',{exact:true}).fill('Synthetic public event and video service.');
      await page.getByRole('button',{name:'下一步 →',exact:true}).click();
      await expect(page.getByRole('button',{name:'確認並送出共享合作夥伴註冊',exact:true})).toBeDisabled();
      await page.getByRole('checkbox',{name:'我已核對單位、聯絡窗口與 1% 內容，確認資料正確。',exact:true}).check();
      await page.getByRole('button',{name:'確認並送出共享合作夥伴註冊',exact:true}).click();
      await expect(page.getByRole('status')).toContainText('共享合作夥伴註冊資料已送出');
      if(sql(`select count(*) from public.enterprise_applications where requester_user_id='${id}' and status='submitted' and industry_code='events.planning' and professional_codes=array['design.video'] and address='Synthetic registration address' and phone_extension='123' and contribution_kind='both';`)!=='1') throw new Error('Signup did not save complete pending enterprise registration');
      await page.reload();
      await expect(page.getByText('共享合作夥伴申請進度：已送出',{exact:true})).toBeVisible();
      await expect(page.getByText(signupCompany,{exact:true})).toBeVisible();
      const signupApp=sql(`select id from public.enterprise_applications where requester_user_id='${id}';`);
      const registrationReviewer=await (await browser.newContext()).newPage();diagnosticPages.push(registrationReviewer);
      registrationReviewer.on('dialog',dialog=>dialog.accept());
      await login(registrationReviewer,admin,'/admin/partners');
      const registrationCard=registrationReviewer.locator('article').filter({has:registrationReviewer.getByRole('heading',{name:signupCompany,exact:true})});
      await expect(registrationCard).toContainText('Synthetic registration address');
      await expect(registrationCard).toContainText('專案經理');
      await expect(registrationCard).toContainText('分機 123');
      await expect(registrationCard).toContainText('Synthetic product and event service');
      await expect(registrationCard).toContainText('Synthetic registration service');
      await expect(registrationCard).toContainText('Synthetic registration product');
      await expect(registrationCard).toContainText('商品參考市價 NT$ 250／件');
      await expect(registrationCard).toContainText('Synthetic confidential retailer quote');
      await registrationCard.getByRole('button',{name:'查看商品照片',exact:true}).click();
      const registrationPhoto=registrationCard.getByRole('img',{name:'商品照片 1',exact:true});
      await expect(registrationPhoto).toBeVisible();
      await expect.poll(()=>registrationPhoto.evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
      await registrationCard.getByPlaceholder('審核說明／需補資料').fill('Synthetic additional detail required');
      await registrationCard.getByRole('button',{name:'請補資料',exact:true}).click();
      await expect(registrationReviewer.getByText('申請狀態已更新並通知申請人。',{exact:true})).toBeVisible();
      await page.reload();
      await expect(page.getByText('Synthetic additional detail required',{exact:true})).toBeVisible();
      for(let step=0;step<2;step++) await page.getByRole('button',{name:'下一步 →',exact:true}).click();
      await expect(page.getByRole('combobox',{name:'承諾週期',exact:true})).toHaveValue('yearly');
      await expect(page.getByRole('spinbutton',{name:'每期提供數量',exact:true})).toHaveValue('12');
      await expect(page.getByLabel('同步提案服務名稱（選填）',{exact:true})).toHaveValue('Synthetic registration service');
      await expect(page.getByLabel('商品提案數量',{exact:true})).toHaveValue('8');
      await expect(page.getByLabel('商品參考市價（NT$／件）',{exact:true})).toHaveValue('250');
      await expect(page.getByLabel('商品參考市價佐證',{exact:true})).toHaveValue('Synthetic confidential retailer quote');
      await page.getByLabel('商品參考市價（NT$／件）',{exact:true}).fill('275');
      await expect(page.getByText(/已選擇 1 張商品照片/)).toBeVisible();
      await expect(page.getByRole('textbox',{name:'預計提供月份／季度',exact:true})).toHaveValue('每年 6 月');
      await page.getByLabel('1% 產品／服務內容＊',{exact:true}).fill('Synthetic corrected product and service description.');
      await page.getByRole('button',{name:'下一步 →',exact:true}).click();
      await page.getByRole('checkbox',{name:'我已核對單位、聯絡窗口與 1% 內容，確認資料正確。',exact:true}).check();
      await page.getByRole('button',{name:'確認並送出共享合作夥伴註冊',exact:true}).click();
      await expect(page.getByRole('status')).toContainText('共享合作夥伴註冊資料已送出');
      if(sql(`select count(*) from public.enterprise_applications where requester_user_id='${id}' and id='${signupApp}' and status='submitted' and contribution_description=concat_ws(chr(10),'共享內容：Synthetic corrected product and service description.','承諾週期：年度','每期預計數量：12','預計提供時間：每年 6 月');`)!=='1') throw new Error('Correction did not reuse original registration');
      await registrationReviewer.reload();
      await registrationCard.getByPlaceholder('審核說明／需補資料').fill('Verified classified partner and consented public introduction.');
      await registrationCard.getByRole('button',{name:'核准企業身份',exact:true}).click();
      await expect(registrationReviewer.getByText('企業已核准，申請帳號已連結企業身份。',{exact:true})).toBeVisible();
      if(sql(`select count(*) from public.enterprise_share_plans where registration_application_id='${signupApp}'
        and title='Synthetic registration service' and description='Synthetic corrected product and service description.'
        and resource_type='service' and status='proposed' and committed_quantity=12 and approved_points is null;`)!=='1') throw new Error('Approval did not stage the corrected service commitment');
      if(sql(`select count(*) from public.enterprise_share_plans where registration_application_id='${signupApp}'
        and resource_type='product' and title='Synthetic registration product' and description='Synthetic resource specifications'
        and reference_value_twd=275 and reference_value_evidence='Synthetic confidential retailer quote'
        and status='proposed' and committed_quantity=8 and approved_points is null;`)!=='1') throw new Error('Approval did not stage the product commitment');
      expect(sql(`select count(*) from public.enterprise_share_plan_images i
        join public.enterprise_share_plans p on p.id=i.plan_id
        join public.enterprise_applications a on a.id=p.registration_application_id
        where p.registration_application_id='${signupApp}' and p.resource_type='product'
          and i.storage_path=a.product_commitment->'photos'->>0;`)).toBe('1');
      const productPlan=sql(`select id from public.enterprise_share_plans
        where registration_application_id='${signupApp}' and resource_type='product';`);
      const supplementReviewPage=await browser.newPage({viewport:{width:390,height:844}});
      diagnosticPages.push(supplementReviewPage);
      await login(supplementReviewPage,historyAdmin,'/admin/rewards');
      const commitmentReview=supplementReviewPage.getByRole('region',{name:'企業共享承諾與點數審核'});
      await commitmentReview.getByRole('textbox',{name:'企業名稱或統編',exact:true}).fill(signupCompany);
      await commitmentReview.getByRole('button',{name:'查詢企業及待審承諾',exact:true}).click();
      await commitmentReview.getByRole('combobox',{name:'待審承諾',exact:true}).selectOption(productPlan);
      await commitmentReview.getByRole('combobox',{name:'審核結果',exact:true}).selectOption('needs_info');
      await commitmentReview.getByRole('textbox',{name:'審核原因',exact:true}).fill('請補充商品包裝規格');
      await commitmentReview.getByRole('button',{name:'儲存審核結果',exact:true}).click();
      await expect(commitmentReview.getByRole('status')).toHaveText('已請企業補件。');
      await page.goto('http://127.0.0.1:3301/1percent-partner/offers');
      const partnerCommitments=page.getByRole('region',{name:'企業共享承諾',exact:true});
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      const productCommitment=partnerCommitments.getByRole('article').filter({has:page.getByRole('heading',{name:'Synthetic registration product',exact:true})});
      await expect(productCommitment).toContainText('待補件');
      await expect(productCommitment).toContainText('請補充商品包裝規格');
      await productCommitment.getByRole('textbox',{name:'補件內容',exact:true}).fill('每件獨立紙盒包裝');
      await productCommitment.getByRole('textbox',{name:'其他商品佐證（選填）',exact:true}).fill('Synthetic private QC record 2027-01');
      const supplementImage={
        name:'synthetic-supplement.png',mimeType:'image/png',
        buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGPsKXBjoAZgooopowaNGjRq0KhBowaNGkQRAABFEQFybJFhWAAAAABJRU5ErkJggg==','base64'),
      };
      await productCommitment.getByLabel('補件照片（整筆承諾合計最多五張）',{exact:true}).setInputFiles(supplementImage);
      await productCommitment.getByRole('button',{name:'補件並送回審核',exact:true}).click();
      await expect(productCommitment).toContainText('待審核');
      await productCommitment.getByText('已送出的商品佐證',{exact:true}).click();
      await expect(productCommitment.getByText('其他商品佐證：Synthetic private QC record 2027-01',{exact:true})).toBeVisible();
      await expect(productCommitment.getByText('最近一次補件：每件獨立紙盒包裝',{exact:true})).toBeVisible();
      expect(sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select count(*) from jsonb_array_elements(public.partner_service_share_workspace_v2()->'plans') p
        where p->>'id'='${productPlan}';`).split('\n').at(-1)).toBe('0');

      await commitmentReview.getByRole('button',{name:'查詢企業及待審承諾',exact:true}).click();
      await commitmentReview.getByRole('combobox',{name:'待審承諾',exact:true}).selectOption(productPlan);
      await expect(commitmentReview).toContainText('企業最新補件：每件獨立紙盒包裝');
      await expect(commitmentReview).toContainText('其他商品佐證：Synthetic private QC record 2027-01');
      expect(sql(`select count(*) from public.enterprise_share_plan_images where plan_id='${productPlan}';`)).toBe('2');
      const signPhotoBatch='**/storage/v1/object/sign/service-share-photos';
      await page.route(signPhotoBatch,async route=>{
        const response=await route.fetch();
        const photos=await response.json();
        expect(photos).toHaveLength(2);
        photos[0]={...photos[0],signedURL:null,error:'Synthetic individual photo unavailable'};
        const headers=response.headers();
        delete headers['content-length'];
        delete headers['content-encoding'];
        await route.fulfill({status:response.status(),headers,json:photos});
      },{times:1});
      const productPhotoButton=productCommitment.getByRole('button',{name:'查看商品照片',exact:true});
      await productPhotoButton.click();
      await expect(productCommitment.getByRole('status')).toHaveText('部分商品照片無法載入，請再按「查看商品照片」。');
      await expect(productCommitment.getByRole('img',{name:'商品照片 1',exact:true})).toHaveCount(0);
      const availableProductPhoto=productCommitment.getByRole('img',{name:'商品照片 2',exact:true});
      await availableProductPhoto.scrollIntoViewIfNeeded();
      await expect.poll(()=>availableProductPhoto.evaluate(img=>img.naturalWidth),{timeout:15000}).toBeGreaterThan(0);
      await productPhotoButton.click();
      await expect(productCommitment.getByRole('img',{name:'商品照片 1',exact:true})).toBeVisible();
      await expect(productCommitment.getByRole('status')).toHaveCount(0);
      console.log('PASS: mobile photo preview preserves available photos when individual signing fails');
      await commitmentReview.getByLabel('核定點數',{exact:true}).fill('50');
      await commitmentReview.getByRole('textbox',{name:'審核原因',exact:true}).fill('Synthetic verified product points');
      await commitmentReview.getByRole('button',{name:'儲存審核結果',exact:true}).click();
      await expect(commitmentReview.getByRole('status')).toHaveText('商品承諾已核准，待實體驗收。');
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      const sourceCommitment=productCommitment.filter({hasText:/ · 2027 年度 · /});
      await sourceCommitment.getByRole('button',{name:'填寫新一期商品承諾',exact:true}).click();
      const renewalForm=sourceCommitment.getByRole('form',{name:'續期提案：Synthetic registration product',exact:true});
      await expect(renewalForm.getByText(/^來源期別：2027 年度/)).toContainText('原承諾');
      await renewalForm.getByText('查看原期商品佐證',{exact:true}).click();
      await expect(renewalForm.getByText('其他商品佐證：Synthetic private QC record 2027-01',{exact:true})).toBeVisible();
      await expect(renewalForm.getByText('最近一次補件：每件獨立紙盒包裝',{exact:true})).toBeVisible();
      await expect(renewalForm.getByLabel('新一期其他商品佐證',{exact:true})).toHaveValue('');
      await renewalForm.getByText('查看原期商品佐證',{exact:true}).click();
      console.log('PASS: renewal form displays previous evidence without copying it into the new submission');

      await expect(sourceCommitment.getByRole('button',{name:'填寫新一期商品承諾',exact:true}))
        .toHaveAttribute('aria-controls',`renewal-form-${productPlan}`);
      await expect(sourceCommitment.getByLabel('新一期年度',{exact:true})).toHaveValue('2028');
      await expect(sourceCommitment.getByLabel('新一期週期',{exact:true})).toHaveValue('');
      await sourceCommitment.getByLabel('新一期週期',{exact:true}).selectOption('1');
      await sourceCommitment.getByLabel('新一期承諾數量',{exact:true}).fill('3');
      await sourceCommitment.getByLabel('新一期參考市價（新台幣）',{exact:true}).fill('280');
      await sourceCommitment.getByLabel('新一期市價佐證',{exact:true}).fill('Synthetic 2028 quote');
      await sourceCommitment.getByLabel('新一期其他商品佐證',{exact:true}).fill('Synthetic 2028 QC record');
      await sourceCommitment.getByLabel('新一期年度',{exact:true}).fill('2027');
      await sourceCommitment.getByRole('button',{name:'送出新一期商品承諾',exact:true}).click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('新承諾週期須在原週期結束後開始。');
      await expect(sourceCommitment.getByLabel('新一期其他商品佐證',{exact:true})).toHaveValue('Synthetic 2028 QC record');
      await sourceCommitment.getByLabel('新一期年度',{exact:true}).fill('2028');
      console.log('PASS: mobile product renewal rejects overlap and preserves draft evidence');
      const renewalEndpoint='**/rest/v1/rpc/partner_renew_product_share_v2';
      let firstRenewalOperation;
      await page.route(renewalEndpoint,async route=>{
        firstRenewalOperation=route.request().postDataJSON().p_operation;
        const committedResponse=await route.fetch();
        expect(committedResponse.ok()).toBe(true);
        expect(await committedResponse.json()).toBe(firstRenewalOperation);
        await route.fulfill({status:503,json:{message:'Synthetic renewal response unavailable'}});
      },{times:1});
      await sourceCommitment.getByRole('button',{name:'送出新一期商品承諾',exact:true}).click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('送審結果尚未確認。保留原欄位重送會沿用同一筆請求。');
      await expect(sourceCommitment.getByLabel('新一期其他商品佐證',{exact:true})).toHaveValue('Synthetic 2028 QC record');
      expect(firstRenewalOperation).toBeTruthy();
      const storedRenewalCount=()=>sql(`select count(*) from public.enterprise_share_plans
        where renewed_from_plan_id='${productPlan}' and period_year=2028 and period_quarter=1;`);
      expect(storedRenewalCount()).toBe('1');
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      await expect(productCommitment.filter({hasText:/ · 2028 年第 1 季 · /})).toContainText('待審核');
      await expect(sourceCommitment.getByLabel('新一期其他商品佐證',{exact:true})).toHaveValue('Synthetic 2028 QC record');
      await page.route('**/rest/v1/rpc/partner_service_share_workspace_v2',route=>
        route.fulfill({status:400,json:{message:'Synthetic renewal list unavailable'}}),{times:1});
      const retryRenewal=page.waitForRequest(request=>request.url().endsWith('/rpc/partner_renew_product_share_v2'));
      await sourceCommitment.getByRole('button',{name:'送出新一期商品承諾',exact:true}).click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('新一期商品承諾已送審。清單更新失敗，請重新讀取。');
      await page.route('**/rest/v1/rpc/partner_service_share_workspace_v2',async route=>{
        const response=await route.fetch();
        const workspace=await response.json();
        expect(workspace.plans.some(plan=>plan.id===firstRenewalOperation)).toBe(true);
        workspace.plans=workspace.plans.filter(plan=>plan.id!==firstRenewalOperation);
        await route.fulfill({response,json:workspace});
      },{times:1});
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('新一期商品承諾已送審。清單尚未顯示這筆提案，可重新讀取。');
      await expect(partnerCommitments.getByRole('link',{name:'查看本次送審提案',exact:true})).toHaveCount(0);
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      await expect(productCommitment.filter({hasText:/ · 2028 年第 1 季 · /})).toContainText('3 份 · 待審核');
      expect((await retryRenewal).postDataJSON().p_operation).toBe(firstRenewalOperation);
      expect(storedRenewalCount()).toBe('1');
      console.log('PASS: mobile product renewal recovers after reloading a committed proposal without duplicating it');
      const renewalConfirmation=partnerCommitments.getByRole('status');
      await expect(renewalConfirmation).toContainText('2028 年第 1 季 · 承諾 3 份');
      const submittedRenewal=productCommitment.filter({hasText:/ · 2028 年第 1 季 · /});
      await submittedRenewal.getByText('已送出的商品佐證',{exact:true}).click();
      await expect(submittedRenewal.getByText('參考市價 NT$ 280',{exact:true})).toBeVisible();
      await expect(submittedRenewal.getByText('市價佐證：Synthetic 2028 quote',{exact:true})).toBeVisible();
      await expect(submittedRenewal.getByText('其他商品佐證：Synthetic 2028 QC record',{exact:true})).toBeVisible();
      console.log('PASS: partner can review persisted product renewal evidence and latest supplement');

      await renewalConfirmation.getByRole('link',{name:'查看本次送審提案',exact:true}).click();
      await expect(productCommitment.filter({hasText:/ · 2028 年第 1 季 · /})).toBeFocused();
      console.log('PASS: mobile renewal restores its confirmation link after failed and incomplete readbacks');
      await expect(sourceCommitment).toContainText('核定 50 點');
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      await expect(productCommitment.filter({hasText:/ · 2028 年第 1 季 · /}).getByText('續自：2027 年度',{exact:true})).toBeVisible();
      await expect(sourceCommitment.getByText(/^續自：/)).toHaveCount(0);
      console.log('PASS: mobile product renewal shows the persisted source period');
      const sourceLink=productCommitment.filter({hasText:/ · 2028 年第 1 季 · /}).getByRole('link',{name:'查看原商品承諾',exact:true});
      await expect(sourceLink).toHaveAttribute('href',`#share-commitment-${productPlan}`);
      const yearFilter=partnerCommitments.getByLabel('承諾年度',{exact:true});
      const statusFilter=partnerCommitments.getByLabel('承諾狀態',{exact:true});
      await yearFilter.selectOption('2028');
      await statusFilter.selectOption('accepted');
      await expect(partnerCommitments.getByText('沒有符合篩選條件的共享承諾。',{exact:true})).toBeVisible();
      await statusFilter.selectOption('proposed');
      await expect(sourceCommitment).toBeHidden();
      await expect(sourceLink).toBeVisible();
      await sourceLink.click();
      await expect(yearFilter).toHaveValue('');
      await expect(statusFilter).toHaveValue('');
      await expect(sourceCommitment).toBeFocused();
      console.log('PASS: mobile product renewal link focuses the original commitment');
      const followupLink=sourceCommitment.getByRole('link',{name:'查看後續承諾：2028 年第 1 季',exact:true});
      await expect(followupLink.locator('..')).toContainText('待審核');
      await followupLink.click();
      await expect(productCommitment.filter({hasText:/ · 2028 年第 1 季 · /})).toBeFocused();
      console.log('PASS: mobile original commitment links back to the pending renewal');
      await sourceCommitment.getByRole('button',{name:'填寫新一期商品承諾',exact:true}).click();
      await sourceCommitment.getByLabel('新一期週期',{exact:true}).selectOption('1');
      await sourceCommitment.getByLabel('新一期承諾數量',{exact:true}).fill('4');
      await sourceCommitment.getByRole('button',{name:'送出新一期商品承諾',exact:true}).click();
      const duplicateNotice=partnerCommitments.getByRole('status');
      await expect(duplicateNotice).toContainText('這筆商品承諾已有相同期別的提案。');
      await duplicateNotice.getByRole('link',{name:'查看已送出的同一期提案',exact:true}).click();
      await expect(productCommitment.filter({hasText:/ · 2028 年第 1 季 · /})).toBeFocused();
      await expect(sourceCommitment.getByLabel('新一期承諾數量',{exact:true})).toHaveValue('4');
      await sourceCommitment.getByRole('button',{name:'填寫新一期商品承諾',exact:true}).click();
      await expect(sourceCommitment.getByLabel('新一期承諾數量',{exact:true})).toBeHidden();
      await sourceCommitment.getByRole('button',{name:'填寫新一期商品承諾',exact:true}).click();
      await expect(sourceCommitment.getByLabel('新一期承諾數量',{exact:true})).toBeVisible();
      await expect(sourceCommitment.getByLabel('新一期承諾數量',{exact:true})).toHaveValue('4');
      console.log('PASS: mobile product renewal preserves edits after closing and reopening the form');
      await sourceCommitment.getByRole('button',{name:'清除這筆續期表單',exact:true}).click();
      await expect(sourceCommitment.getByLabel('新一期承諾數量',{exact:true})).toHaveValue('');
      await expect(sourceCommitment.getByLabel('新一期年度',{exact:true})).toHaveValue('2028');
      await expect(sourceCommitment.getByLabel('新一期週期',{exact:true})).toHaveValue('');
      await expect(partnerCommitments.getByRole('status')).toHaveText('已清除這筆續期表單。');
      await sourceCommitment.getByRole('button',{name:'填寫新一期商品承諾',exact:true}).click();
      console.log('PASS: mobile product renewal can reset a retained draft to period defaults');
      console.log('PASS: mobile product renewal detects a loaded duplicate period and preserves edits');
      const renewedProduct=sql(`select id from public.enterprise_share_plans where renewed_from_plan_id='${productPlan}'
        and status='proposed' and approved_points is null;`);
      if(!renewedProduct) throw new Error('Renewed product plan was not independently staged for review');
      expect(sql(`select count(*) from public.enterprise_share_receipts where plan_id='${renewedProduct}';`)).toBe('0');
      await commitmentReview.getByRole('button',{name:'查詢企業及待審承諾',exact:true}).click();
      await commitmentReview.getByRole('combobox',{name:'待審承諾',exact:true}).selectOption(renewedProduct);
      await expect(commitmentReview).toContainText('2028 年第 1 季 · 承諾 3 份');
      await expect(commitmentReview.getByText(/^來源承諾：2027 年度/)).toContainText('核定 50 點');
      console.log('PASS: mobile admin renewal review shows prior period and approved points');
      await expect(commitmentReview).toContainText('其他商品佐證：Synthetic 2028 QC record');
      await commitmentReview.getByRole('combobox',{name:'審核結果',exact:true}).selectOption('needs_info');
      await commitmentReview.getByRole('textbox',{name:'審核原因',exact:true}).fill('請補充新一期包裝資訊');
      await commitmentReview.getByRole('button',{name:'儲存審核結果',exact:true}).click();
      await expect(commitmentReview.getByRole('status')).toHaveText('已請企業補件。');
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      const renewalSupplement=productCommitment.filter({hasText:/ · 2028 年第 1 季 · /});
      await expect(renewalSupplement).toContainText('請補充新一期包裝資訊');
      await expect(renewalSupplement.getByRole('textbox',{name:'其他商品佐證（選填）',exact:true}))
        .toHaveAccessibleDescription('留白會保留原有的其他商品佐證。');
      const renewalSupplementForm=renewalSupplement.getByRole('form',{name:'補件：Synthetic registration product',exact:true});
      await renewalSupplementForm.getByText('查看目前商品佐證',{exact:true}).click();
      await expect(renewalSupplementForm.getByText('其他商品佐證：Synthetic 2028 QC record',{exact:true})).toBeVisible();
      await expect(renewalSupplementForm.getByLabel('其他商品佐證（選填）',{exact:true})).toHaveValue('');
      await renewalSupplementForm.getByText('查看目前商品佐證',{exact:true}).click();
      console.log('PASS: renewal supplement form shows the evidence that a blank field preserves');

      await renewalSupplement.getByRole('textbox',{name:'補件內容',exact:true}).fill('新版包裝維持每件獨立裝盒');
      await renewalSupplement.getByLabel('補件照片（整筆承諾合計最多五張）',{exact:true}).setInputFiles(supplementImage);
      const pendingPhotos=renewalSupplement.getByRole('list',{name:'本次補件照片',exact:true});
      await expect(pendingPhotos.getByRole('listitem')).toHaveText(supplementImage.name);
      await renewalSupplement.getByRole('button',{name:'移除本次選取的補件照片',exact:true}).click();
      await expect(pendingPhotos).toHaveCount(0);
      await expect(renewalSupplement.getByRole('textbox',{name:'補件內容',exact:true})).toHaveValue('新版包裝維持每件獨立裝盒');
      await renewalSupplement.getByLabel('補件照片（整筆承諾合計最多五張）',{exact:true}).setInputFiles(supplementImage);
      await expect(pendingPhotos.getByRole('listitem')).toHaveText(supplementImage.name);
      console.log('PASS: mobile supplement can review, clear and reselect photos without losing its draft');

      const supplementEndpoint='**/rest/v1/rpc/partner_resubmit_product_share_v2';
      let supplementOperation;
      let supplementPhotoPaths;
      await page.route(supplementEndpoint,async route=>{
        const submission=route.request().postDataJSON();
        supplementOperation=submission.p_operation;
        supplementPhotoPaths=submission.p_photos;
        const committed=await route.fetch();
        expect(committed.ok()).toBe(true);
        expect(await committed.json()).toBe(supplementOperation);
        await route.fulfill({status:503,json:{message:'Synthetic supplement response unavailable'}});
      },{times:1});
      await renewalSupplement.getByRole('button',{name:'補件並送回審核',exact:true}).click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('補件結果尚未確認。保留原欄位重送會沿用同一筆請求。');
      await expect(renewalSupplement.getByRole('textbox',{name:'補件內容',exact:true})).toHaveValue('新版包裝維持每件獨立裝盒');
      await page.route('**/rest/v1/rpc/partner_service_share_workspace_v2',route=>
        route.fulfill({status:400,json:{message:'Synthetic supplement list unavailable'}}),{times:1});
      const supplementRetry=page.waitForRequest(request=>request.url().endsWith('/rpc/partner_resubmit_product_share_v2'));
      await renewalSupplement.getByRole('button',{name:'補件並送回審核',exact:true}).click();
      const retriedSupplement=(await supplementRetry).postDataJSON();
      expect(retriedSupplement.p_operation).toBe(supplementOperation);
      expect(supplementPhotoPaths).toHaveLength(1);
      expect(retriedSupplement.p_photos).toEqual(supplementPhotoPaths);
      const supplementNotice=partnerCommitments.getByRole('status');
      await expect(supplementNotice).toHaveText('補件已送出。清單更新失敗，請重新讀取。');
      await page.route('**/rest/v1/rpc/partner_service_share_workspace_v2',async route=>{
        const response=await route.fetch();
        const workspace=await response.json();
        const supplemented=workspace.plans.find(plan=>plan.id===renewedProduct);
        expect(supplemented.status).toBe('proposed');
        supplemented.status='needs_info';
        await route.fulfill({response,json:workspace});
      },{times:1});
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      await expect(supplementNotice).toHaveText('補件已送出。清單尚未顯示更新，可重新讀取。');
      await expect(supplementNotice.getByRole('link')).toHaveCount(0);
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      await supplementNotice.getByRole('link',{name:'查看本次補件的承諾',exact:true}).click();
      await expect(renewalSupplement).toBeFocused();
      console.log('PASS: mobile supplement restores its proposal link after failed and stale list refreshes');
      expect(sql(`select count(*) from private.service_share_supplement_history_v2 where plan_id='${renewedProduct}';`)).toBe('1');
      expect(sql(`select count(*) from public.enterprise_share_plan_images
        where plan_id='${renewedProduct}' and supplement_id='${supplementOperation}';`)).toBe('1');
      console.log('PASS: mobile renewal supplement retry preserves a single photo and history entry');
      await page.route('**/storage/v1/object/sign/service-share-photos/**',async route=>{
        if(route.request().method()==='GET') await route.abort('failed');
        else await route.fallback();
      });
      await renewalSupplement.getByRole('button',{name:'查看商品照片',exact:true}).click();
      await expect(renewalSupplement.getByRole('status')).toHaveText('部分商品照片無法載入，請再按「查看商品照片」。');
      await page.unroute('**/storage/v1/object/sign/service-share-photos/**');
      await renewalSupplement.getByRole('button',{name:'查看商品照片',exact:true}).click();
      const partnerSupplementPhoto=renewalSupplement.getByRole('img',{name:'商品照片 1',exact:true});
      await expect.poll(()=>partnerSupplementPhoto.evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
      await expect(renewalSupplement.getByRole('status')).toHaveCount(0);
      console.log('PASS: mobile commitment photo recovers after an image download fails');
      const enlargePhoto=renewalSupplement.getByRole('button',{name:'放大商品照片 1',exact:true});
      await enlargePhoto.click();
      const enlargedPhoto=renewalSupplement.getByRole('dialog',{name:'商品照片 1',exact:true});
      await expect(enlargedPhoto.getByRole('img',{name:'商品照片 1',exact:true})).toBeVisible();
      await enlargedPhoto.getByRole('button',{name:'關閉放大照片',exact:true}).click();
      await expect(enlargedPhoto).toHaveCount(0);
      await expect(enlargePhoto).toBeFocused();
      console.log('PASS: mobile commitment photo opens enlarged and restores focus when closed');
      await renewalSupplement.getByRole('button',{name:'收起商品照片',exact:true}).click();
      await expect(partnerSupplementPhoto).toHaveCount(0);
      await expect(renewalSupplement).toContainText('待審核');
      await commitmentReview.getByRole('button',{name:'查詢企業及待審承諾',exact:true}).click();
      await commitmentReview.getByRole('combobox',{name:'待審承諾',exact:true}).selectOption(renewedProduct);
      await expect(commitmentReview).toContainText('企業最新補件：新版包裝維持每件獨立裝盒');
      await expect(commitmentReview).toContainText('其他商品佐證：Synthetic 2028 QC record');
      await expect(commitmentReview.getByText(/^來源承諾：2027 年度/)).toContainText('核定 50 點');
      expect(storedRenewalCount()).toBe('1');
      console.log('PASS: mobile renewal supplement keeps the same proposal, prior evidence and source period');
      const reviewPhotos=commitmentReview.getByRole('group',{name:'待審承諾照片',exact:true});
      await reviewPhotos.getByRole('button',{name:'查看商品照片',exact:true}).click();
      const adminSupplementPhoto=reviewPhotos.getByRole('img',{name:'商品照片 1',exact:true});
      await expect.poll(()=>adminSupplementPhoto.evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
      console.log('PASS: mobile renewal supplement photo opens for the enterprise and reviewer and can be hidden');
      await commitmentReview.getByLabel('核定點數',{exact:true}).fill('55');
      await commitmentReview.getByRole('textbox',{name:'審核原因',exact:true}).fill('Synthetic new period points');
      await commitmentReview.getByRole('button',{name:'儲存審核結果',exact:true}).click();
      await expect(commitmentReview.getByRole('status')).toHaveText('商品承諾已核准，待實體驗收。');
      const periodIntake=supplementReviewPage.getByRole('region',{name:'企業商品實體驗收入庫',exact:true});
      await periodIntake.getByRole('button',{name:'讀取商品承諾及批次',exact:true}).click();
      const periodSelect=periodIntake.getByRole('combobox',{name:'商品承諾',exact:true});
      await periodSelect.selectOption({label:`${signupCompany}｜Synthetic registration product｜2027 年度`});
      await expect(periodSelect).toHaveValue(productPlan);
      await periodSelect.selectOption({label:`${signupCompany}｜Synthetic registration product｜2028 年第 1 季`});
      await expect(periodSelect).toHaveValue(renewedProduct);
      await expect(periodIntake).toContainText('承諾 3 份｜已驗收 0 份｜每份核定 55 點');
      // Use the already-approved synthetic proposal to cover year rollover.
      sql(`update public.enterprise_share_plans set period_quarter=4 where id='${renewedProduct}';`);
      try {
        await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
        const fourthQuarter=productCommitment.filter({hasText:/ · 2028 年第 4 季 · /});
        await fourthQuarter.getByRole('button',{name:'填寫新一期商品承諾',exact:true}).click();
        await expect(fourthQuarter.getByLabel('新一期年度',{exact:true})).toHaveValue('2029');
        await expect(fourthQuarter.getByLabel('新一期週期',{exact:true})).toHaveValue('1');
        console.log('PASS: mobile fourth-quarter product renewal defaults to next year first quarter');
      } finally {
        sql(`update public.enterprise_share_plans set period_quarter=1 where id='${renewedProduct}';`);
      }
      await partnerCommitments.getByRole('button',{name:'新增商品承諾',exact:true}).click();
      const freshProductForm=partnerCommitments.getByRole('form',{name:'新增商品承諾',exact:true});
      await freshProductForm.locator('[name="enterprise"]').selectOption({label:signupCompany});
      const freshProductTitle='Synthetic standalone product commitment';
      await freshProductForm.getByLabel('商品名稱',{exact:true}).fill(freshProductTitle);
      await freshProductForm.getByLabel('商品介紹',{exact:true}).fill('A new product for the next year');
      await freshProductForm.getByLabel('商品規格',{exact:true}).fill('Individual paper cartons');
      await freshProductForm.getByLabel('年度',{exact:true}).fill('2029');
      await freshProductForm.locator('[name="quarter"]').selectOption('2');
      await freshProductForm.getByLabel('承諾數量',{exact:true}).fill('4');
      await freshProductForm.getByLabel('參考市價（新台幣）',{exact:true}).fill('320');
      await freshProductForm.getByLabel('市價佐證',{exact:true}).fill('Synthetic standalone retailer quote');
      await freshProductForm.getByLabel('其他商品佐證（選填）',{exact:true}).fill('Synthetic standalone lot inspection');
      await freshProductForm.getByLabel('商品照片（最多五張）',{exact:true}).setInputFiles(supplementImage);
      const submitFreshProduct=freshProductForm.getByRole('button',{name:'送出商品承諾',exact:true});
      const freshProductEndpoint='**/rest/v1/rpc/partner_submit_product_share_v2';
      let freshProductPayload;
      await page.route(freshProductEndpoint,async route=>{
        const stored=await route.fetch();
        expect(stored.ok()).toBeTruthy();
        freshProductPayload=route.request().postDataJSON();
        await route.fulfill({status:503,json:{message:'Synthetic product submission response unavailable'}});
      },{times:1});
      await submitFreshProduct.click();
      await expect(partnerCommitments.getByRole('status')).toContainText('保留原欄位重送');
      await page.route('**/rest/v1/rpc/partner_service_share_workspace_v2',
        route=>route.fulfill({status:503,json:{message:'Synthetic product readback unavailable'}}),{times:1});
      const retriedFreshProduct=page.waitForRequest(freshProductEndpoint);
      await submitFreshProduct.click();
      expect((await retriedFreshProduct).postDataJSON()).toEqual(freshProductPayload);
      await expect(partnerCommitments.getByRole('status')).toHaveText('商品承諾已送審。清單更新失敗，請重新讀取。');
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      const freshProductId=freshProductPayload.p_operation;
      const newProductLink=partnerCommitments.getByRole('link',{name:'查看本次新增的商品承諾',exact:true});
      await expect(newProductLink).toHaveAttribute('href',`#share-commitment-${freshProductId}`);
      await newProductLink.click();
      await expect(partnerCommitments.locator(`article[id="share-commitment-${freshProductId}"]`)).toBeFocused();
      console.log('PASS: mobile new product submission restores the direct link after readback failure');
      expect(sql(`select count(*) from public.enterprise_share_plans
        where enterprise_id='${freshProductPayload.p_enterprise}' and title='${freshProductTitle}' and renewed_from_plan_id is null;`)).toBe('1');
      expect(sql(`select count(*) from public.enterprise_share_plan_images where plan_id='${freshProductId}';`)).toBe('1');
      sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        do $test$
        begin
          perform public.partner_submit_product_share_v2(gen_random_uuid(),'${freshProductPayload.p_enterprise}',
            'Unauthorized','Description','Specification',2029,2,1,320,'Quote',null,null);
          raise exception 'permission check failed';
        exception when raise_exception then
          if sqlerrm <> 'enterprise_editor_required' then raise; end if;
        end;
        $test$;`);
      sql(`insert into public.enterprise_share_points_policies
        (points_per_twd,rounding_increment,effective_from,approved_by)
        values(2,10,now()-interval '1 second','${historyAdmin.id}');`);
      await commitmentReview.getByRole('button',{name:'查詢企業及待審承諾',exact:true}).click();
      await commitmentReview.getByRole('combobox',{name:'待審承諾',exact:true}).selectOption(freshProductId);
      await expect(commitmentReview).toContainText('其他商品佐證：Synthetic standalone lot inspection');
      await expect(commitmentReview).toContainText('建議 640 點');
      await reviewPhotos.getByRole('button',{name:'查看商品照片',exact:true}).click();
      const freshProductPhoto=reviewPhotos.getByRole('img',{name:'商品照片 1',exact:true});
      await expect.poll(()=>freshProductPhoto.evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
      await commitmentReview.getByLabel('核定點數',{exact:true}).fill('60');
      await commitmentReview.getByRole('textbox',{name:'審核原因',exact:true}).fill('Synthetic verified new product');
      await commitmentReview.getByRole('button',{name:'儲存審核結果',exact:true}).click();
      await expect(commitmentReview.getByRole('status')).toHaveText('商品承諾已核准，待實體驗收。');
      await periodIntake.getByRole('button',{name:'讀取商品承諾及批次',exact:true}).click();
      await periodSelect.selectOption(freshProductId);
      await expect(periodIntake).toContainText('承諾 4 份｜已驗收 0 份｜每份核定 60 點');
      const freshProductCard=partnerCommitments.locator(`article[id="share-commitment-${freshProductId}"]`);
      const reloadProductProgress=partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true});
      await reloadProductProgress.click();
      await expect(freshProductCard).toContainText('實體驗收 0／4 份');
      for (const received of [2,4]) {
        await periodIntake.getByLabel('合格入庫數量',{exact:true}).fill('2');
        await periodIntake.getByLabel('批次識別',{exact:true}).fill(`Synthetic progress batch ${received}`);
        await periodIntake.getByLabel('驗收紀錄',{exact:true}).fill('Synthetic internal inspection note');
        await periodIntake.getByRole('button',{name:'確認驗收入庫',exact:true}).click();
        await expect(periodIntake).toContainText(`承諾 4 份｜已驗收 ${received} 份`);
        await reloadProductProgress.click();
        await expect(freshProductCard).toContainText(`實體驗收 ${received}／4 份`);
        if (received===2) {
          const filter=partnerCommitments.getByLabel('商品實體驗收進度',{exact:true});
          await filter.selectOption('partial');
          await expect(partnerCommitments.getByText('符合篩選的驗收承諾 1 筆 · 承諾 4 份 · 合格入庫 2 份 · 尚差 2 份',{exact:true})).toBeVisible();
          await expect(freshProductCard).toBeVisible();
          await filter.selectOption('fulfilled');
          await expect(freshProductCard).toBeHidden();
          await filter.selectOption('');
        }
      }
      const intakeProgressFilter=partnerCommitments.getByLabel('商品實體驗收進度',{exact:true});
      await intakeProgressFilter.selectOption('pending');
      await expect(freshProductCard).toBeHidden();
      await intakeProgressFilter.selectOption('fulfilled');
      await expect(freshProductCard).toBeVisible();
      await expect(sourceCommitment).toBeHidden();
      await expect(partnerCommitments.getByText('符合篩選的驗收承諾 1 筆 · 承諾 4 份 · 合格入庫 4 份 · 尚差 0 份',{exact:true})).toBeVisible();
      const nameFilter=partnerCommitments.getByLabel('商品或服務名稱',{exact:true});
      await nameFilter.fill('沒有符合的承諾');
      await expect(freshProductCard).toBeHidden();
      await expect(partnerCommitments.getByRole('button',{name:'下載篩選結果驗收進度 CSV',exact:true})).toHaveCount(0);
      await nameFilter.fill('  STANDALONE  ');
      await expect(freshProductCard).toBeVisible();
      console.log('PASS: commitment name search combines with intake filters and report export');
      const progressDownloadEvent=page.waitForEvent('download');
      await partnerCommitments.getByRole('button',{name:'下載篩選結果驗收進度 CSV',exact:true}).click();
      const progressFile=await progressDownloadEvent;
      expect(progressFile.suggestedFilename()).toBe('product-intake-progress.csv');
      const progressChunks=[];
      for await (const chunk of await progressFile.createReadStream()) progressChunks.push(chunk);
      const progressRows=parseCSVMatrix(Buffer.concat(progressChunks).toString('utf8').replace(/^\uFEFF/,''));
      expect(progressRows).toEqual([
        ['企業','商品名稱','承諾期別','承諾數量','合格入庫數量','尚差數量','承諾編號'],
        [signupCompany,freshProductTitle,'2029 年第 2 季','4','4','0',freshProductId],
      ]);
      console.log('PASS: enterprise exports only commitments matching its intake progress filter');
      await partnerCommitments.getByRole('button',{name:'清除承諾篩選',exact:true}).click();
      await expect(sourceCommitment).toBeVisible();
      await expect(nameFilter).toHaveValue('');
      console.log('PASS: enterprise can filter product commitments by physical intake progress');
      await expect(freshProductCard).toContainText('已達承諾數量');
      const commitmentNumber=partnerCommitments.getByLabel('完整承諾編號',{exact:true});
      const findCommitment=partnerCommitments.getByRole('button',{name:'查詢承諾編號',exact:true});
      await commitmentNumber.fill('invalid');
      await findCommitment.click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('請輸入完整的承諾編號。');
      await commitmentNumber.fill(randomUUID());
      await findCommitment.click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('查無這筆企業共享承諾。');
      await commitmentNumber.fill(freshProductId);
      await findCommitment.click();
      await partnerCommitments.getByRole('link',{name:'查看查到的承諾',exact:true}).click();
      await expect(freshProductCard).toBeFocused();
      expect(sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select public.partner_share_commitment_by_id_v2('${freshProductId}') is null;`).split('\n').at(-1)).toBe('t');
      await expect(freshProductCard.getByText(`承諾編號 ${freshProductId}`,{exact:true})).toBeVisible();
      await page.bringToFront();
      await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:'http://127.0.0.1:3301'});
      await freshProductCard.getByRole('button',{name:'複製承諾編號',exact:true}).click();
      await expect(partnerCommitments.getByRole('status')).toHaveText('已複製承諾編號。');
      expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(freshProductId);
      console.log('PASS: enterprise commitment copy and intake export preserve the exact lookup number');

      console.log('PASS: exact partner commitment lookup focuses the requested plan and keeps other enterprises isolated');
      expect(sql(`begin;
        insert into public.enterprise_share_plans
          (enterprise_id,resource_type,title,description,period_year,committed_quantity,created_at)
        select '${freshProductPayload.p_enterprise}','product','Synthetic newer commitment','Fixture',2029,1,now()+interval '1 day'
          from generate_series(1,50);
        set local role authenticated;
        select set_config('request.jwt.claims','{"sub":"${freshProductPayload.p_photos[0].split('/')[0]}","role":"authenticated"}',true);
        select count(*) from jsonb_array_elements(public.partner_service_share_workspace_v2()->'plans') p
          where p->>'id'='${freshProductId}';
        select public.partner_share_commitment_by_id_v2('${freshProductId}')->>'id';
        rollback;`).split('\n').slice(-3,-1)).toEqual(['0',freshProductId]);
      console.log('PASS: exact partner commitment lookup reaches past the first 50 loaded plans');


      const batchesEndpoint='**/rest/v1/rpc/partner_product_intake_batch_audit_v2';
      await page.route(batchesEndpoint,
        route=>route.fulfill({status:503,json:{message:'Synthetic intake batch read unavailable'}}),{times:1});
      await freshProductCard.getByText('查看實體驗收批次',{exact:true}).click();
      await expect(freshProductCard.getByRole('status')).toHaveText('暫時無法讀取驗收批次。');
      await freshProductCard.getByRole('button',{name:'重試讀取驗收批次',exact:true}).click();
      const batchHistory=freshProductCard.getByRole('list',{name:'實體驗收批次',exact:true});
      await expect(batchHistory.getByRole('listitem')).toHaveText([
        /^\d{4}-\d{2}-\d{2} · 合格入庫 2 份\s*驗收批次編號\s+[a-f0-9-]{36}$/,
        /^\d{4}-\d{2}-\d{2} · 合格入庫 2 份\s*驗收批次編號\s+[a-f0-9-]{36}$/,
      ]);
      await expect(batchHistory).not.toContainText('Synthetic progress batch');
      await page.route(batchesEndpoint,
        route=>route.fulfill({status:503,json:{message:'Synthetic intake batch refresh unavailable'}}),{times:1});
      await freshProductCard.getByRole('button',{name:'重新讀取驗收批次',exact:true}).click();
      await expect(freshProductCard.getByRole('status')).toHaveText('暫時無法讀取驗收批次。');
      await expect(batchHistory.getByRole('listitem')).toHaveCount(2);
      await freshProductCard.getByRole('button',{name:'重試讀取驗收批次',exact:true}).click();
      await expect(freshProductCard.getByRole('button',{name:'重新讀取驗收批次',exact:true})).toBeEnabled();
      await expect(batchHistory.getByRole('listitem')).toHaveCount(2);
      console.log('PASS: enterprise can refresh intake batches and retains loaded rows if refresh fails');
      const intakeDownloadEvent=page.waitForEvent('download');
      await freshProductCard.getByRole('button',{name:'下載驗收批次 CSV',exact:true}).click();
      const intakeDownload=await intakeDownloadEvent;
      expect(intakeDownload.suggestedFilename()).toBe(`product-intake-${freshProductId}.csv`);
      const intakeStream=await intakeDownload.createReadStream();
      const intakeChunks=[];
      for await (const chunk of intakeStream) intakeChunks.push(chunk);
      const intakeRows=parseCSVMatrix(Buffer.concat(intakeChunks).toString('utf8').replace(/^\uFEFF/,''));
      expect(intakeRows[0]).toEqual(['商品名稱','承諾期別','驗收日期（台北時間）','合格入庫數量','驗收批次編號','批次效期']);
      expect(intakeRows.slice(1)).toEqual(Array.from({length:2},()=>[
        freshProductTitle,'2029 年第 2 季',expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),'2',expect.stringMatching(/^[a-f0-9-]{36}$/),'',
      ]));
      console.log('PASS: enterprise intake CSV matches the permitted batch history rows');
      const batchIdSearch=freshProductCard.getByRole('searchbox',{name:'查詢驗收批次編號',exact:true});
      const batchExpiryFilter=freshProductCard.getByLabel('批次效期篩選',{exact:true});
      await batchExpiryFilter.selectOption('expired');
      await expect(freshProductCard.getByText('沒有符合篩選條件的驗收批次。',{exact:true})).toBeVisible();
      await expect(freshProductCard.getByRole('button',{name:'下載驗收批次 CSV',exact:true})).toHaveCount(0);
      await batchExpiryFilter.selectOption('unrecorded');
      const selectedBatch=intakeRows[1];
      await batchIdSearch.fill(`  ${selectedBatch[4].toUpperCase()}  `);
      await expect(batchHistory.getByRole('listitem')).toHaveCount(1);
      await expect(batchHistory.getByRole('listitem')).toContainText(selectedBatch[4]);
      const filteredBatchDownload=page.waitForEvent('download');
      await freshProductCard.getByRole('button',{name:'下載驗收批次 CSV',exact:true}).click();
      const filteredBatchFile=await filteredBatchDownload;
      const filteredBatchChunks=[];
      for await(const chunk of await filteredBatchFile.createReadStream()) filteredBatchChunks.push(chunk);
      expect(parseCSVMatrix(Buffer.concat(filteredBatchChunks).toString('utf8').replace(/^\uFEFF/,''))).toEqual([
        intakeRows[0],selectedBatch,
      ]);
      await freshProductCard.getByRole('button',{name:'清除批次篩選',exact:true}).click();
      await expect(batchHistory.getByRole('listitem')).toHaveCount(2);
      const otherBatch=intakeRows[2];
      const taipeiToday=sql("select (now() at time zone 'Asia/Taipei')::date;");
      const taipeiYesterday=sql("select (now() at time zone 'Asia/Taipei')::date-1;");
      await page.route(batchesEndpoint,async route=>{
        const response=await route.fetch();
        const rows=await response.json();
        for (const row of rows) {
          row.expires_on=row.batch_id===selectedBatch[4] ? taipeiYesterday : taipeiToday;
        }
        await route.fulfill({response,json:rows});
      },{times:1});
      await freshProductCard.getByRole('button',{name:'重新讀取驗收批次',exact:true}).click();
      await expect(batchHistory.getByText('效期已過',{exact:false})).toHaveCount(1);
      await batchExpiryFilter.selectOption('expired');
      await expect(batchHistory.getByRole('listitem')).toContainText(selectedBatch[4]);
      await batchExpiryFilter.selectOption('current');
      await expect(batchHistory.getByRole('listitem')).toContainText(otherBatch[4]);
      await freshProductCard.getByRole('button',{name:'清除批次篩選',exact:true}).click();
      console.log('PASS: batch identifier and expiry filters match CSV and include the Taiwan expiry day');



      expect(sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select count(*) from public.partner_product_intake_batch_audit_v2('${freshProductId}');`).split('\n').at(-1)).toBe('0');
      expect(sql("select has_function_privilege('anon','public.partner_product_intake_batch_audit_v2(uuid)','execute');")).toBe('f');
      console.log('PASS: partner batch audit recovers on retry and limits access to the owning enterprise');

      await expect(freshProductCard).not.toContainText('Synthetic internal inspection note');
      expect(sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select count(*) from jsonb_array_elements(public.partner_service_share_workspace_v2()->'plans') p
        where p->>'id'='${freshProductId}';`).split('\n').at(-1)).toBe('0');
      console.log('PASS: enterprise sees two verified intake batches as progress without internal notes or cross-enterprise visibility');

      console.log('PASS: mobile enterprise submits a new product once, reviewer sees evidence and photo, and approval awaits physical intake');
      await page.route('**/rest/v1/rpc/partner_service_share_workspace_v2',async route=>{
        const response=await route.fetch();
        const workspace=await response.json();
        workspace.plans=workspace.plans.filter(plan=>plan.id!==productPlan);
        const headers=response.headers();
        delete headers['content-length'];
        delete headers['content-encoding'];
        await route.fulfill({status:response.status(),headers,json:workspace});
      },{times:1});
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      const historicalSourceButton=partnerCommitments.locator(`article[id="share-commitment-${renewedProduct}"]`)
        .getByRole('button',{name:'查看原商品承諾',exact:true});
      await expect(historicalSourceButton).toBeVisible();
      await historicalSourceButton.click();
      await expect(partnerCommitments.locator(`article[id="share-commitment-${productPlan}"]`)).toBeFocused();
      console.log('PASS: mobile renewal retrieves a source commitment missing from the recent workspace');
      await page.route('**/rest/v1/rpc/partner_service_share_workspace_v2',async route=>{
        const response=await route.fetch();
        const workspace=await response.json();
        workspace.plans=workspace.plans.filter(plan=>plan.id!==renewedProduct);
        const headers=response.headers();
        delete headers['content-length'];
        delete headers['content-encoding'];
        await route.fulfill({status:response.status(),headers,json:workspace});
      },{times:1});
      await partnerCommitments.getByRole('button',{name:'讀取共享承諾',exact:true}).click();
      const historicalSource=partnerCommitments.locator(`article[id="share-commitment-${productPlan}"]`);
      await historicalSource.getByText('查閱完整續期歷程',{exact:true}).click();
      await historicalSource.getByRole('button',{name:'讀取續期歷程',exact:true}).click();
      const renewalHistory=historicalSource.getByRole('list',{name:'完整續期紀錄',exact:true});
      const renewalStatus=historicalSource.getByLabel('續期審核狀態',{exact:true});
      await renewalStatus.selectOption('needs_info');
      await expect(historicalSource.getByText('沒有符合篩選條件的續期提案。',{exact:true})).toBeVisible();
      await expect(historicalSource.getByRole('button',{name:'下載續期歷程 CSV',exact:true})).toHaveCount(0);
      await renewalStatus.selectOption('accepted');
      const historyYear=historicalSource.getByLabel('續期年度',{exact:true});
      const historyQuarter=historicalSource.getByLabel('續期週期',{exact:true});
      await historyYear.selectOption('2028');
      await historyQuarter.selectOption('0');
      await expect(historicalSource.getByText('沒有符合篩選條件的續期提案。',{exact:true})).toBeVisible();
      await historyQuarter.selectOption('1');
      const renewalIntakeFilter=historicalSource.getByLabel('續期實體驗收進度',{exact:true});
      await renewalIntakeFilter.selectOption('pending');
      await expect(renewalHistory).toContainText('承諾 3 份 · 合格入庫 0 份');
      await expect(historicalSource.getByText('符合篩選的續期驗收 1 筆 · 承諾 3 份 · 合格入庫 0 份 · 尚差 3 份',{exact:true})).toBeVisible();
      await expect(renewalHistory.getByText('查看實體驗收批次',{exact:true})).toHaveCount(0);
      await periodIntake.getByRole('button',{name:'讀取商品承諾及批次',exact:true}).click();
      await periodSelect.selectOption(renewedProduct);
      await periodIntake.getByLabel('合格入庫數量',{exact:true}).fill('1');
      await periodIntake.getByLabel('批次識別',{exact:true}).fill('Synthetic renewal progress batch');
      await periodIntake.getByLabel('有效日期（選填）',{exact:true}).fill('2099-12-31');
      await periodIntake.getByLabel('驗收紀錄',{exact:true}).fill('Synthetic confidential renewal inspection');
      await periodIntake.getByRole('button',{name:'確認驗收入庫',exact:true}).click();
      await expect(periodIntake).toContainText('承諾 3 份｜已驗收 1 份');
      await historicalSource.getByRole('button',{name:'讀取續期歷程',exact:true}).click();
      await expect(historicalSource.getByText('沒有符合篩選條件的續期提案。',{exact:true})).toBeVisible();
      await renewalIntakeFilter.selectOption('partial');
      await expect(renewalHistory).toContainText('承諾 3 份 · 合格入庫 1 份');
      await expect(historicalSource.getByText('符合篩選的續期驗收 1 筆 · 承諾 3 份 · 合格入庫 1 份 · 尚差 2 份',{exact:true})).toBeVisible();
      await expect(renewalHistory).not.toContainText('Synthetic confidential renewal inspection');
      const renewalRow=renewalHistory.getByRole('listitem').filter({hasText:'開啟 2028 年第 1 季提案'});
      await renewalRow.getByText('查看實體驗收批次',{exact:true}).click();
      const renewalBatches=renewalRow.getByRole('list',{name:'實體驗收批次',exact:true});
      const renewalReceipt=sql(`select id from public.enterprise_share_receipts
        where plan_id='${renewedProduct}' and physical_batch_label='Synthetic renewal progress batch';`);
      await expect(renewalBatches.getByRole('listitem')).toContainText('合格入庫 1 份 · 批次效期 2099-12-31');
      await expect(renewalBatches.getByRole('listitem')).toContainText(renewalReceipt);
      await expect(renewalBatches).not.toContainText('Synthetic confidential renewal inspection');
      const renewalExpiryFilter=renewalRow.getByLabel('批次效期篩選',{exact:true});
      await renewalExpiryFilter.selectOption('unrecorded');
      await expect(renewalRow.getByText('沒有符合篩選條件的驗收批次。',{exact:true})).toBeVisible();
      await renewalExpiryFilter.selectOption('current');
      await expect(renewalBatches.getByRole('listitem')).toContainText(renewalReceipt);

      const renewalBatchDownloadEvent=page.waitForEvent('download');
      await renewalRow.getByRole('button',{name:'下載驗收批次 CSV',exact:true}).click();
      const renewalBatchFile=await renewalBatchDownloadEvent;
      expect(renewalBatchFile.suggestedFilename()).toBe(`product-intake-${renewedProduct}.csv`);
      const renewalBatchChunks=[];
      for await(const chunk of await renewalBatchFile.createReadStream()) renewalBatchChunks.push(chunk);
      const renewalBatchRows=parseCSVMatrix(Buffer.concat(renewalBatchChunks).toString('utf8').replace(/^\uFEFF/,''));
      expect(renewalBatchRows.slice(1)).toEqual([[
        'Synthetic registration product','2028 年第 1 季',expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),'1',renewalReceipt,'2099-12-31',
      ]]);
      await expect(partnerCommitments.locator(`article[id="share-commitment-${renewedProduct}"]`)).toHaveCount(0);
      console.log('PASS: mobile renewal history opens and exports verified intake batches without loading the successor card');
      const batchReport=historicalSource.getByRole('button',{name:'下載篩選結果驗收批次 CSV',exact:true});
      await page.route('**/rest/v1/rpc/partner_product_intake_batch_audit_v2',
        route=>route.fulfill({status:503,json:{message:'Synthetic batch export unavailable'}}),{times:1});
      await batchReport.click();
      await expect(historicalSource.getByText('暫時無法匯出續期驗收批次，請重試。',{exact:true})).toBeVisible();
      await page.route('**/rest/v1/rpc/partner_product_intake_batch_audit_v2',
        route=>route.fulfill({status:200,json:[]}),{times:1});
      await batchReport.click();
      await expect(historicalSource.getByText('驗收批次與清單數量不符，請重新讀取續期歷程後再匯出。',{exact:true})).toBeVisible();
      const batchReportEvent=page.waitForEvent('download');
      await batchReport.click();
      const batchReportFile=await batchReportEvent;
      expect(batchReportFile.suggestedFilename()).toBe(`product-renewal-batches-${productPlan}.csv`);
      const batchReportChunks=[];
      for await(const chunk of await batchReportFile.createReadStream()) batchReportChunks.push(chunk);
      expect(parseCSVMatrix(Buffer.concat(batchReportChunks).toString('utf8').replace(/^\uFEFF/,''))).toEqual([
        ['原承諾編號','續期承諾編號','年度','季度','驗收日期（台北時間）','合格入庫數量','驗收批次編號','批次效期'],
        [productPlan,renewedProduct,'2028','1',renewalBatchRows[1][2],'1',renewalReceipt,'2099-12-31'],
      ]);
      console.log('PASS: renewal batch audit matches verified receipt identifiers and expiry in the UI and both exports');
      await periodSelect.selectOption(freshProductId);
      await expect(periodIntake.getByText('Synthetic renewal progress batch',{exact:false})).toHaveCount(0);
      const adminBatchLookup=periodIntake.getByRole('searchbox',{name:'驗收批次編號',exact:true});
      const adminBatchSearch=periodIntake.getByRole('button',{name:'查詢驗收批次',exact:true});
      await adminBatchLookup.fill('invalid');
      await adminBatchSearch.click();
      await expect(periodIntake.getByText('請輸入完整的驗收批次編號。',{exact:true})).toBeVisible();
      await adminBatchLookup.fill(renewalReceipt.toUpperCase());
      await adminBatchSearch.click();
      await expect(periodIntake.getByRole('heading',{name:'批次編號查詢結果',exact:true})).toBeVisible();
      const locatedBatch=periodIntake.getByRole('listitem').filter({hasText:renewalReceipt});
      await expect(locatedBatch).toContainText('2028 年第 1 季');
      await expect(locatedBatch).toContainText('2099-12-31');
      await locatedBatch.getByText('查看驗收紀錄',{exact:true}).click();
      await expect(locatedBatch.getByText('Synthetic confidential renewal inspection',{exact:true})).toBeVisible();
      await expect(periodIntake.getByText('查詢結果 1 批 · 驗收 1 份 · 未分配 1 份',{exact:true})).toBeVisible();
      const adminExactExport=supplementReviewPage.waitForEvent('download');
      await periodIntake.getByRole('button',{name:'下載查詢結果 CSV',exact:true}).click();
      const adminExactFile=await adminExactExport;
      expect(adminExactFile.suggestedFilename()).toBe(`product-intake-receipt-${renewalReceipt}.csv`);
      const adminExactChunks=[];
      for await(const chunk of await adminExactFile.createReadStream()) adminExactChunks.push(chunk);
      const adminExactCsv=Buffer.concat(adminExactChunks).toString('utf8').replace(/^\uFEFF/,'');
      expect(adminExactCsv).not.toContain('Synthetic confidential renewal inspection');
      const adminExactRows=parseCSVMatrix(adminExactCsv);
      expect(adminExactRows[1]).toEqual([
        renewalReceipt,signupCompany,'Synthetic registration product','2028 年第 1 季',
        'Synthetic renewal progress batch',renewalBatchRows[1][2],'1','1','2099-12-31','否','',
      ]);

      await adminBatchLookup.fill(randomUUID());
      await adminBatchSearch.click();
      await expect(periodIntake.getByText('找不到此驗收批次。',{exact:true})).toBeVisible();
      await periodIntake.getByRole('button',{name:'清除批次查詢',exact:true}).click();
      await expect(periodIntake.getByRole('heading',{name:'此承諾的驗收批次',exact:true})).toBeVisible();
      await expect(periodSelect).toHaveValue(freshProductId);
      await expect(periodIntake.getByText('本頁 2 批 · 驗收 4 份 · 未分配 4 份',{exact:true})).toBeVisible();
      const adminPageExport=supplementReviewPage.waitForEvent('download');
      await periodIntake.getByRole('button',{name:'下載本頁驗收批次 CSV',exact:true}).click();
      const adminPageFile=await adminPageExport;
      expect(adminPageFile.suggestedFilename()).toBe(`product-intake-${freshProductId}-page-1.csv`);
      const adminPageChunks=[];
      for await(const chunk of await adminPageFile.createReadStream()) adminPageChunks.push(chunk);
      const adminPageRows=parseCSVMatrix(Buffer.concat(adminPageChunks).toString('utf8').replace(/^\uFEFF/,''));
      expect(adminPageRows[0]).toEqual(adminExactRows[0]);
      expect(adminPageRows.slice(1).map(row=>row[0]).sort()).toEqual(intakeRows.slice(1).map(row=>row[4]).sort());
      console.log('PASS: admin intake export matches the exact lookup or current plan page and its totals');
      const verifiedFrom=periodIntake.getByLabel('驗收日期起日（台北時間）',{exact:true});
      const verifiedThrough=periodIntake.getByLabel('驗收日期迄日（台北時間）',{exact:true});
      const effectiveExpiry=periodIntake.getByLabel('批次有效狀態',{exact:true});
      const applyIntakeFilters=periodIntake.getByRole('button',{name:'套用驗收批次篩選',exact:true});
      await verifiedFrom.fill('2099-01-01');
      await verifiedThrough.fill('2000-01-01');
      await applyIntakeFilters.click();
      await expect(periodIntake.getByText('請確認驗收日期起日早於或等於迄日。',{exact:true})).toBeVisible();
      await verifiedFrom.fill(adminPageRows[1][5]);
      await verifiedThrough.fill(adminPageRows[1][5]);
      await effectiveExpiry.selectOption('expired');
      await applyIntakeFilters.click();
      await expect(periodIntake.getByText('這一頁沒有驗收批次。',{exact:true})).toBeVisible();
      await expect(periodIntake.getByText('符合條件共 0 批 · 驗收 0 份 · 未分配 0 份',{exact:true})).toBeVisible();
      await expect(periodIntake.getByRole('button',{name:'下載本頁驗收批次 CSV',exact:true})).toHaveCount(0);
      await effectiveExpiry.selectOption('current');
      await applyIntakeFilters.click();
      await expect(periodIntake.getByRole('listitem').filter({hasText:adminPageRows[1][0]})).toBeVisible();
      await periodIntake.getByRole('button',{name:'清除驗收批次篩選',exact:true}).click();
      await expect(verifiedFrom).toHaveValue('');
      await expect(verifiedThrough).toHaveValue('');
      await expect(effectiveExpiry).toHaveValue('');
      await expect(periodIntake.getByText('本頁 2 批 · 驗收 4 份 · 未分配 4 份',{exact:true})).toBeVisible();
      console.log('PASS: admin intake filters apply before pagination and include the full Taiwan verification date');
      await expect(periodIntake.getByText('符合條件共 2 批 · 驗收 4 份 · 未分配 4 份',{exact:true})).toBeVisible();
      const totalsBeyondPage=JSON.parse(sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select public.admin_product_intake_receipt_page_v4('${freshProductId}',1,null,null,null,false);`).split('\n').at(-1));
      expect(totalsBeyondPage.receipts).toHaveLength(1);
      expect(totalsBeyondPage.totals).toEqual({count:2,received:4,available:4});
      console.log('PASS: admin intake totals count filtered batches before pagination and return zero for empty results');
      sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select public.admin_verify_product_intake_v2(
          '${freshProductId}',gen_random_uuid(),1,'Synthetic export batch '||g,null,'Synthetic private export note')
        from generate_series(1,20) g;`);
      await periodIntake.getByRole('button',{name:'讀取商品承諾及批次',exact:true}).click();
      await expect(periodIntake.getByText('符合條件共 22 批 · 驗收 24 份 · 未分配 24 份',{exact:true})).toBeVisible();
      await expect(periodIntake.getByRole('listitem')).toHaveCount(20);
      await effectiveExpiry.selectOption('current');
      await periodIntake.getByLabel('目錄連結狀態',{exact:true}).selectOption('unlinked');
      await applyIntakeFilters.click();
      const exportAllButton=periodIntake.getByRole('button',{name:'下載全部符合條件的驗收批次 CSV',exact:true});
      await supplementReviewPage.route('**/rest/v1/rpc/admin_product_intake_receipt_export_v4',
        route=>route.fulfill({status:503,json:{message:'Synthetic export error'}}),{times:1});
      await exportAllButton.click();
      await expect(periodIntake.getByText('無法匯出完整驗收批次，請重試。',{exact:true})).toBeVisible();
      const exportAllEvent=supplementReviewPage.waitForEvent('download');
      await exportAllButton.click();
      const exportAllFile=await exportAllEvent;
      expect(exportAllFile.suggestedFilename()).toBe(`product-intake-${freshProductId}-filtered.csv`);
      const exportAllChunks=[];
      for await(const chunk of await exportAllFile.createReadStream()) exportAllChunks.push(chunk);
      const exportAllText=Buffer.concat(exportAllChunks).toString('utf8').replace(/^\uFEFF/,'');
      expect(exportAllText).not.toContain('Synthetic private export note');
      const exportAllRows=parseCSVMatrix(exportAllText);
      expect(exportAllRows[0]).toEqual(adminExactRows[0]);
      expect(exportAllRows.slice(1)).toHaveLength(22);
      expect(new Set(exportAllRows.slice(1).map(row=>row[0])).size).toBe(22);
      expect(exportAllRows.slice(1).every(row=>row[2]===freshProductTitle)).toBeTruthy();
      expect(exportAllRows.slice(1).reduce((total,row)=>total+Number(row[6]),0)).toBe(24);
      console.log('PASS: admin intake exports all matching batches beyond the current page and retries after errors');
      const intakeDraftId=sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select public.admin_link_product_batch_v2('${exportAllRows[1][0]}');
        select public.admin_link_product_batch_v2('${exportAllRows[2][0]}');`).split('\n').at(-1);
      await periodIntake.getByRole('button',{name:'清除驗收批次篩選',exact:true}).click();
      const draftLookup=periodIntake.getByRole('searchbox',{name:'目錄草稿編號',exact:true});
      await draftLookup.fill('invalid');
      await applyIntakeFilters.click();
      await expect(periodIntake.getByText('請輸入完整的目錄草稿編號。',{exact:true})).toBeVisible();
      await draftLookup.fill(intakeDraftId.toUpperCase());
      await applyIntakeFilters.click();
      await expect(periodIntake.getByRole('listitem')).toHaveCount(2);
      await expect(periodIntake.getByText(intakeDraftId,{exact:true})).toHaveCount(2);
      const draftExportEvent=supplementReviewPage.waitForEvent('download');
      await exportAllButton.click();
      const draftFile=await draftExportEvent;
      const draftChunks=[];
      for await(const chunk of await draftFile.createReadStream()) draftChunks.push(chunk);
      const draftRows=parseCSVMatrix(Buffer.concat(draftChunks).toString('utf8').replace(/^\uFEFF/,''));
      expect(draftRows.slice(1).map(row=>row[0]).sort()).toEqual(exportAllRows.slice(1,3).map(row=>row[0]).sort());
      expect(draftRows.slice(1).every(row=>row[10]===intakeDraftId)).toBeTruthy();
      console.log('PASS: admin intake traces all matching batches back to one draft and exports the same records');
      await supplementReviewPage.reload();
      const catalogPreview=supplementReviewPage.getByRole('region',{name:'可兌換商品目錄預覽',exact:true});
      await catalogPreview.getByRole('button',{name:'讀取目前庫存',exact:true}).click();
      const tracedItem=catalogPreview.getByRole('listitem').filter({hasText:freshProductTitle});
      await tracedItem.getByRole('button',{name:'查閱來源驗收批次',exact:true}).click();
      await expect(periodIntake.getByRole('heading',{name:'企業商品實體驗收入庫',exact:true})).toBeFocused();
      await expect(draftLookup).toHaveValue(intakeDraftId);
      await expect(periodIntake.getByRole('listitem')).toHaveCount(2);
      await expect(periodIntake.getByText(intakeDraftId,{exact:true})).toHaveCount(2);
      console.log('PASS: admin catalog preview opens source intake batches on a fresh page without entering identifiers');
      const followDraft=periodIntake.getByRole('listitem')
        .filter({hasText:exportAllRows[1][0]})
        .getByRole('button',{name:'查閱此草稿的可兌換庫存',exact:true});
      await supplementReviewPage.route('**/rest/v1/rpc/admin_search_enterprise_product_catalog_v3',
        route=>route.fulfill({status:503,json:{message:'Synthetic catalog preview error'}}),{times:1});
      await followDraft.click();
      await expect(catalogPreview.getByRole('heading')).toBeFocused();
      await expect(catalogPreview.getByRole('alert')).toContainText('無法讀取商品目錄');
      await catalogPreview.getByRole('button',{name:'重試讀取此草稿',exact:true}).click();
      await expect(catalogPreview.getByText(intakeDraftId,{exact:true})).toBeVisible();
      await expect(catalogPreview.getByRole('listitem')).toHaveCount(1);
      await expect(catalogPreview.getByRole('listitem')).toContainText(freshProductTitle);
      await expect(catalogPreview.getByRole('listitem')).toContainText('可用 2 件');
      await catalogPreview.getByRole('button',{name:'讀取目前庫存',exact:true}).click();
      await expect(catalogPreview.getByText(intakeDraftId,{exact:true})).toHaveCount(0);
      await expect(tracedItem).toBeVisible();
      console.log('PASS: admin intake follows a linked batch to its exact catalog availability and restores the full preview');
      const previewSearch=catalogPreview.getByRole('searchbox',{name:'搜尋目錄商品',exact:true});
      const runPreviewSearch=catalogPreview.getByRole('button',{name:'搜尋庫存',exact:true});
      await previewSearch.fill('%');
      await runPreviewSearch.click();
      await expect(catalogPreview.getByText('沒有符合搜尋條件的目錄商品。',{exact:true})).toBeVisible();
      const previewExport=catalogPreview.getByRole('button',{name:'下載顯示的庫存 CSV',exact:true});
      await expect(previewExport).toHaveCount(0);
      await previewSearch.fill('standalone product');
      await runPreviewSearch.click();
      await expect(catalogPreview.getByText('顯示 1 項商品 · 可用共 2 件',{exact:true})).toBeVisible();
      await previewSearch.fill(intakeDraftId.toUpperCase());
      await runPreviewSearch.click();
      await expect(catalogPreview.getByRole('listitem')).toHaveCount(1);
      const minPreviewStock=catalogPreview.getByLabel('最低可用件數',{exact:true});
      const maxPreviewPoints=catalogPreview.getByLabel('每件最高兌換點數',{exact:true});
      const previewPointCost=(await tracedItem.innerText()).match(/每件 (\d+) 點/)[1];
      await minPreviewStock.fill('3');
      await runPreviewSearch.click();
      await expect(catalogPreview.getByText('沒有符合搜尋條件的目錄商品。',{exact:true})).toBeVisible();
      await minPreviewStock.fill('2');
      await maxPreviewPoints.fill(String(Number(previewPointCost)-1));
      await runPreviewSearch.click();
      await expect(catalogPreview.getByText('沒有符合搜尋條件的目錄商品。',{exact:true})).toBeVisible();
      await maxPreviewPoints.fill(previewPointCost);
      await runPreviewSearch.click();
      await expect(catalogPreview.getByText('顯示 1 項商品 · 可用共 2 件',{exact:true})).toBeVisible();
      const previewExportEvent=supplementReviewPage.waitForEvent('download');
      await previewExport.click();
      const previewFile=await previewExportEvent;
      expect(previewFile.suggestedFilename()).toBe('product-catalog-preview.csv');
      const previewChunks=[];
      for await(const chunk of await previewFile.createReadStream()) previewChunks.push(chunk);
      expect(parseCSVMatrix(Buffer.concat(previewChunks).toString('utf8').replace(/^\uFEFF/,''))).toEqual([
        ['目錄草稿編號','商品名稱','每件兌換點數','目前可用件數'],
        [intakeDraftId,freshProductTitle,previewPointCost,'2'],
      ]);
      await catalogPreview.getByRole('button',{name:'清除目錄搜尋',exact:true}).click();
      await expect(previewSearch).toHaveValue('');
      await expect(minPreviewStock).toHaveValue('');
      await expect(maxPreviewPoints).toHaveValue('');
      console.log('PASS: catalog stock and point limits are inclusive and share the exact filtered CSV');







      expect(sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${packingMember.id}","role":"authenticated"}',false);
        do $$ begin
          begin
            perform public.admin_product_intake_receipt_export_v2(null,null,null,null);
            raise exception 'Expected export admin_required';
          exception when raise_exception then
            if sqlerrm <> 'admin_required' then raise; end if;
          end;
          perform public.admin_product_intake_receipt_page_v3(null,0,'${renewalReceipt}');
          raise exception 'Expected admin_required';
        exception when raise_exception then
          if sqlerrm <> 'admin_required' then raise; end if;
        end $$;
        select 'denied';`).split('\n').at(-1)).toBe('denied');
      console.log('PASS: admin batch lookup finds a receipt outside the selected plan and rejects non-admin access');


      const renewalDownloadEvent=page.waitForEvent('download');
      await historicalSource.getByRole('button',{name:'下載續期歷程 CSV',exact:true}).click();
      const renewalFile=await renewalDownloadEvent;
      expect(renewalFile.suggestedFilename()).toBe(`product-renewals-${productPlan}.csv`);
      const renewalChunks=[];
      for await(const chunk of await renewalFile.createReadStream()) renewalChunks.push(chunk);
      const renewalRows=parseCSVMatrix(Buffer.concat(renewalChunks).toString('utf8').replace(/^\uFEFF/,''));
      expect(renewalRows[0]).toEqual(['原承諾編號','續期承諾編號','年度','季度','審核狀態','承諾數量','合格入庫數量','尚差數量']);
      expect(renewalRows.slice(1)).toContainEqual([productPlan,renewedProduct,'2028','1','已核准，待驗收','3','1','2']);
      expect(renewalRows.slice(1).every(row=>row[2]==='2028'&&row[3]==='1'&&row[4]==='已核准，待驗收')).toBeTruthy();
      await historicalSource.getByRole('button',{name:'清除續期篩選',exact:true}).click();
      await expect(historyYear).toHaveValue('');
      await expect(historyQuarter).toHaveValue('');
      await expect(renewalStatus).toHaveValue('');
      await expect(renewalIntakeFilter).toHaveValue('');
      console.log('PASS: renewal intake filter follows verified receipts and exports matching outstanding quantities');
      console.log('PASS: renewal history combines period and status filters for display and CSV export');
      console.log('PASS: renewal history CSV preserves identifiers and reflects verified physical intake');

      await renewalHistory.getByRole('button',{name:'開啟 2028 年第 1 季提案',exact:true}).click();
      await expect(partnerCommitments.locator(`article[id="share-commitment-${renewedProduct}"]`)).toBeFocused();
      expect(sql(`set role authenticated;
        select set_config('request.jwt.claims','{"sub":"${historyAdmin.id}","role":"authenticated"}',false);
        select count(*) from public.partner_product_renewal_progress_v2('${productPlan}');`).split('\n').at(-1)).toBe('0');
      console.log('PASS: renewal history finds hidden successor commitments and isolates other enterprises');

      await supplementReviewPage.close();
      await page.goto('http://127.0.0.1:3301/1percent-network/directory');
      await page.getByRole('textbox',{name:'搜尋名稱、產業、地區或服務',exact:true}).fill(signupCompany);
      await page.getByRole('combobox').selectOption('events.planning');
      await expect(page.getByRole('heading',{name:signupCompany,exact:true})).toBeVisible();
      await expect(page.getByText('Synthetic public event and video service.',{exact:true})).toBeVisible();
      await expect(page.getByText('Synthetic confidential retailer quote',{exact:true})).toHaveCount(0);
      await expect(page.getByText('Synthetic private QC record 2027-01',{exact:false})).toHaveCount(0);
      if((await page.locator('.portalGrid').innerText()).includes('Synthetic registration address')) throw new Error('Private registration address leaked into network');
      await page.getByRole('combobox').selectOption('design.video');
      await expect(page.getByRole('heading',{name:signupCompany,exact:true})).toBeVisible();
      await registrationReviewer.context().close();

    }
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)) throw new Error('Registration flow overflows mobile viewport');
    await page.context().close();
  }
  console.log('PASS: explicit personal/enterprise registration → real disposable verification email → PKCE callback → owned profile; preserved next destination, enterprise pending application, no automatic formal membership/admin');
  for (const script of ["verify:browser", "verify:auth-e2e"]) {
    await new Promise((resolve, reject) => {
      const child = spawn("npm", ["run", script], { env: testEnv, stdio: "inherit" });
      child.on("error", reject);
      child.on("exit", code => code === 0 ? resolve() : reject(new Error(`${script} failed in disposable stack (${code})`)));
    });
  }
  console.log("PASS: desktop/mobile formal-member sign-in/out, account read-error recovery, SSR cookie authorization and admin denial against disposable users");
  const adminPage = await (await browser.newContext()).newPage();
  const ownerPage = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  diagnosticPages.push(adminPage, ownerPage);
  const errors = [];
  for (const page of [adminPage, ownerPage]) {
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (response) => {
      if (response.url().startsWith(env.API_URL) && response.status() >= 400) {
        errors.push(`http: ${response.status()} ${new URL(response.url()).pathname}`);
      }
    });
    page.on("dialog", (dialog) => dialog.accept());
    page.setDefaultTimeout(30000);
  }
  await login(adminPage,admin,"/admin/partners");
  const application = adminPage.locator("article").filter({ has: adminPage.getByRole("heading", { name: company, exact: true }) });
  await application.getByPlaceholder("審核說明／需補資料").fill("Replay supplemental note");
  await application.getByRole("button", { name: "請補資料", exact: true }).click();
  await expect(adminPage.getByText("申請狀態已更新並通知申請人。", { exact: true })).toBeVisible();
  await application.getByRole("button", { name: "核准企業身份", exact: true }).click();
  await expect(adminPage.getByText("企業已核准，申請帳號已連結企業身份。", { exact: true })).toBeVisible();
  await login(ownerPage,owner,"/1percent-partner/dashboard");
  await ownerPage.getByLabel("內容名稱", { exact: true }).fill(shareTitle);
  await ownerPage.getByLabel("補充說明", { exact: true }).fill("Replay enterprise sharing details");
  await ownerPage.getByRole("button", { name: "送出審核", exact: true }).click();
  await expect(ownerPage.getByText("已送出給 RCSCA 審核；核准前不會公開。", { exact: true })).toBeVisible();
  await adminPage.reload();
  const share = adminPage.locator("article").filter({ has: adminPage.getByRole("heading", { name: shareTitle, exact: true }) });
  await share.getByPlaceholder("給企業的審核說明（選填）").fill("Please add delivery details");
  await share.getByRole("button", { name: "請補資料", exact: true }).click();
  await expect(adminPage.getByText("審核狀態已更新，企業端會收到通知。", { exact: true })).toBeVisible();
  await ownerPage.reload();
  const correction = ownerPage.locator(".elRow").filter({ hasText: shareTitle });
  await expect(correction.getByRole("button", { name: "補件並重新送審", exact: true })).toBeVisible();
  await correction.locator("textarea").fill("Complete delivery details after review");
  await correction.getByRole("button", { name: "補件並重新送審", exact: true }).click();
  await expect(correction.getByRole("button", { name: "取消申請", exact: true })).toBeVisible();
  await adminPage.reload();
  await expect(share.getByText("Complete delivery details after review", { exact: true })).toBeVisible();
  await share.getByRole("button", { name: "核准但不公開", exact: true }).click();
  await expect(adminPage.getByText("已完成企業共享審核。", { exact: true })).toBeVisible();
  await ownerPage.reload();
  const row = ownerPage.locator(".elRow").filter({ hasText: shareTitle });
  await expect(row.getByRole("button", { name: "申請修改", exact: true })).toBeVisible();
  const state = JSON.parse(sql(`select json_build_object('status',s.status,'public',s.public_result,'role',eu.role,'notifications',(select count(*) from public.user_notifications where related_type='enterprise_share' and related_id=s.id)) from public.enterprise_shares s join public.enterprise_users eu on eu.enterprise_id=s.enterprise_id and eu.user_id='${owner.id}' where s.title='${shareTitle}';`));
  if (state.status !== "approved" || state.public !== false || state.role !== "manager" || state.notifications !== 1 || errors.length) throw new Error(`Enterprise browser state mismatch: ${JSON.stringify(state)}; ${errors.join(";")}`);
  await ownerPage.goto("http://127.0.0.1:3301/1percent-partner/esg");
  await ownerPage.getByLabel("企業或品牌名稱", { exact: true }).fill(company);
  await ownerPage.getByLabel("聯絡人", { exact: true }).fill("Replay contact");
  await ownerPage.getByLabel("Email", { exact: true }).fill(owner.email);
  await ownerPage.getByLabel("合作目標", { exact: true }).fill("Verified community cooperation");
  await ownerPage.getByRole("button", { name: "建立正式合作案件 →", exact: true }).click();
  await expect(ownerPage.getByText(/已建立正式合作案件 ESG-/)).toBeVisible();
  await adminPage.goto("http://127.0.0.1:3301/admin/enterprise-cases");
  const serviceCase = adminPage.locator("article").filter({ has: adminPage.getByRole("heading", { name: company, exact: true }) });
  await serviceCase.getByRole("button", { name: "進入評估", exact: true }).click();
  await expect(serviceCase.getByText("評估中", { exact: true })).toBeVisible();
  await serviceCase.getByRole("button", { name: "完成", exact: true }).click();
  await expect(serviceCase.getByText("已完成", { exact: true })).toBeVisible();
  await adminPage.goto("http://127.0.0.1:3301/admin/outcomes");
  const queue = adminPage.locator("section.panel").filter({ has: adminPage.getByRole("heading", { name: "待整理成果", exact: true }) });
  await queue.getByRole("button", { name: "建立成果草稿", exact: true }).click();
  await expect(queue.getByRole("button", { name: "草稿已建立", exact: true })).toBeDisabled();
  await adminPage.reload();
  const assetTitle = `Browser ESG ${randomUUID()}`;
  const draft = adminPage.locator("article").filter({ has: adminPage.getByRole("heading", { name: "ESG 成果素材草稿", exact: true }) });
  await draft.getByLabel("成果標題", { exact: true }).fill(assetTitle);
  await draft.getByLabel("成果摘要", { exact: true }).fill("Verified community cooperation result");
  await draft.getByLabel("成果期間", { exact: true }).fill("2026");
  await draft.getByRole("button", { name: "完成企業素材", exact: true }).click();
  await expect(adminPage.getByText("ESG 素材已完成，企業端將收到通知。", { exact: true })).toBeVisible();
  await adminPage.reload();
  const asset = adminPage.locator("article").filter({ has: adminPage.getByRole("heading", { name: assetTitle, exact: true }) });
  await expect(asset.getByRole("button", { name: "確認可供報告使用", exact: true })).toBeDisabled();
  await asset.getByRole("button", { name: "編輯核實依據", exact: true }).click();
  await asset.getByLabel("核實依據", { exact: true }).fill("Verified completed case records");
  await asset.getByLabel("SDG 對應（逗號分隔）", { exact: true }).fill("SDG 1, SDG 10");
  await asset.getByRole("button", { name: "儲存核實依據", exact: true }).click();
  await expect(asset.getByRole("button", { name: "確認可供報告使用", exact: true })).toBeEnabled();
  await asset.getByRole("button", { name: "確認可供報告使用", exact: true }).click();
  await expect(asset.getByText("✓ 可正式交付", { exact: true })).toBeVisible();
  await asset.getByRole("button", { name: "暫緩交付", exact: true }).click();
  await expect(asset.getByText("尚未達正式交付標準", { exact: true })).toBeVisible();
  await asset.getByRole("button", { name: "確認可供報告使用", exact: true }).click();
  await expect(asset.getByText("✓ 可正式交付", { exact: true })).toBeVisible();
  // An intentionally inconsistent legacy-style flag must not bypass export quality.
  sql(`insert into public.enterprise_service_requests(enterprise_id,requester_user_id,company_name,contact_name,contact_email,status)
    select enterprise_id,'${owner.id}','Invalid export fixture','Replay','invalid@example.test','completed' from public.enterprise_users where user_id='${owner.id}';
    insert into public.enterprise_esg_assets(enterprise_id,title,asset_type,summary,source_type,source_id,status,report_ready)
    select enterprise_id,'Incomplete export fixture','impact_summary','Missing evidence must not export','enterprise_service_request',id,'approved',true from public.enterprise_service_requests where company_name='Invalid export fixture';`);
  await ownerPage.goto("http://127.0.0.1:3301/1percent-partner/impact");
  await expect(ownerPage.locator(".esgAssetPanel").getByRole("heading", { name: assetTitle, exact: true })).toBeVisible();
  const downloadPromise = ownerPage.waitForEvent("download");
  await ownerPage.getByRole("button", { name: "匯出可用成果資料", exact: true }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  let exported = "";
  for await (const chunk of stream) exported += chunk;
  const exportedRows = JSON.parse(exported);
  if (exportedRows.length !== 1 || exportedRows[0].title !== assetTitle || exportedRows[0].source_verified !== true || exportedRows[0].evidence_note !== "Verified completed case records") throw new Error("Browser ESG export mismatch");
  const outcome = JSON.parse(sql(`select json_build_object('queue',(select count(*) from public.outcome_review_queue q join public.enterprise_service_requests r on r.id=q.source_id where r.requester_user_id='${owner.id}'),'asset',(select count(*) from public.enterprise_esg_assets where title='${assetTitle}' and report_ready),'case_notifications',(select count(*) from public.user_notifications where recipient_user_id='${owner.id}' and kind='enterprise_case'),'report_notifications',(select count(*) from public.user_notifications where recipient_user_id='${owner.id}' and kind='esg_report'));`));
  if (JSON.stringify(outcome) !== JSON.stringify({queue:1,asset:1,case_notifications:1,report_notifications:1}) || errors.length) throw new Error(`Browser outcome state mismatch: ${JSON.stringify(outcome)}; ${errors.join(";")}`);
  console.log("PASS: real mobile case intake, reviewer evaluation/completion, outcome drafts, edited ESG approval/evidence, hold/release, owner JSON export, one case/report notification");
  console.log("PASS: real browser sign-in, enterprise needs-info→approval/manager link, mobile sharing submission/correction/resubmission, admin private approval, owner sees approved result and one notification");
  const membershipTeam = randomUUID(), membershipTeamName = `Membership source team ${randomUUID()}`;
  sql(`insert into public.teams(id,name,leader_user_id,is_active) values('${membershipTeam}','${membershipTeamName}','${owner.id}',true);
    insert into public.team_members(team_id,user_id,role) values('${membershipTeam}','${owner.id}','leader');`);
  const applicant = await user("membership-applicant"), membershipAdmin = await user("membership-admin");
  sql(`insert into public.admin_roles(user_id,role_key) values('${membershipAdmin.id}','admin');`);
  const membershipPage = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const reviewPage = await (await browser.newContext()).newPage();
  diagnosticPages.push(membershipPage, reviewPage);
  await login(membershipPage, applicant, "/membership/apply");
  const applicantName = `Synthetic member ${randomUUID()}`;
  await membershipPage.getByLabel("生日＊", {exact:true}).fill("1990-02-28");
  await membershipPage.getByLabel("姓名＊", {exact:true}).fill(applicantName);
  await membershipPage.getByLabel("身分證字號＊", {exact:true}).fill("A123456789");
  await membershipPage.getByLabel("聯絡電話＊", {exact:true}).fill("0900000000");
  await membershipPage.getByLabel("信箱＊", {exact:true}).fill(applicant.email);
  await membershipPage.getByLabel("通訊地址＊", {exact:true}).fill("Synthetic address");
  await expect(membershipPage.getByRole("heading",{name:"2027年年度會員",exact:true})).toBeVisible();
  await membershipPage.getByLabel("介紹人或所屬企業",{exact:true}).fill(company);
  await expect(membershipPage.getByLabel("介紹人小隊",{exact:true})).toHaveValue(membershipTeamName);
  await expect(membershipPage.getByLabel("介紹人小隊",{exact:true})).toHaveJSProperty("readOnly",true);
  await membershipPage.getByRole("checkbox", {name:/我同意核准後加入/}).check();
  await membershipPage.getByRole("checkbox", {name:/我同意協會/}).check();
  await membershipPage.getByRole("button", {name:"送出申請",exact:true}).click();
  await expect(membershipPage.getByText("待審核", {exact:true})).toBeVisible();
  if(sql(`select count(*) from public.memberships where user_id='${applicant.id}';`)!=="0") throw new Error("Pending application activated membership");
  await login(reviewPage, membershipAdmin, "/admin/members");
  const membershipCard = reviewPage.locator("article").filter({has:reviewPage.getByRole("heading", {name:applicantName,exact:true})});
  await expect(reviewPage.locator(".liveAccountLoading")).toHaveCount(0);
  await expect(reviewPage.getByText("目前帳號沒有會員管理權限，或資料讀取失敗。",{exact:true})).toHaveCount(0);
  await membershipCard.getByRole("button",{name:"檢視及審核"}).click();
  await reviewPage.getByRole("combobox",{name:"審核結果",exact:true}).selectOption("approved");
  await reviewPage.getByLabel("正式入會日期＊",{exact:true}).fill(new Date().toISOString().slice(0,10));
  await reviewPage.getByLabel("處理原因＊",{exact:true}).fill("Synthetic verified membership");
  await reviewPage.getByRole("checkbox",{name:/已核對/}).check();
  await reviewPage.getByRole("button",{name:"確認處理",exact:true}).click();
  await expect(membershipCard.getByText("已核准",{exact:true})).toBeVisible();
  await membershipPage.getByRole('button',{name:'重新讀取申請進度',exact:true}).click();
  await expect(membershipPage.getByText('已核准',{exact:true})).toBeVisible();
  await membershipPage.getByRole('link',{name:'查看年度會員名冊 →',exact:true}).click();
  await expect(membershipPage.getByRole("heading",{name:applicantName,exact:true})).toBeVisible();
  const approvedRosterCard=membershipPage.locator('.membershipRoster article').filter({
    has:membershipPage.getByRole('heading',{name:applicantName,exact:true}),
  });
  await expect(approvedRosterCard.getByText('一般會員',{exact:true})).toBeVisible();
  if((await membershipPage.locator(".membershipRoster").innerText()).includes(applicant.email)) throw new Error("Membership directory exposed contact information");
  if(sql(`select count(*) from public.team_members where user_id='${applicant.id}' and team_id='${membershipTeam}' and left_at is null;`)!=="1") throw new Error("Typed enterprise source did not join its resolved team");
  console.log("PASS: typed enterprise source auto-fills a read-only team, survives submission and approval, and joins the verified team");
  console.log("PASS: real mobile membership form → protected RPC/Vault → admin approval → activated membership and member-only directory; no contact leakage");
  sql(`insert into public.point_transactions(user_id,tx_type,points,source_type) values('${applicant.id}','adjust',42,'isolated_anniversary_browser');`);
  const verifiedWallet=JSON.parse(sql(`select private.member_points_wallet('${applicant.id}');`));
  await membershipPage.goto("http://127.0.0.1:3301/my-1percent");
  await expect(membershipPage.locator(".digitalIdentityCard .pointsAvailable strong")).toHaveText("42");
  await expect(membershipPage.locator(".digitalIdentityCard time")).toHaveAttribute("datetime",verifiedWallet.expires_on);
  await membershipPage.goto("http://127.0.0.1:3301/share-market");
  await expect(membershipPage.locator(".marketWallet>strong")).toHaveText("42");
  await expect(membershipPage.locator(".marketWallet time")).toHaveAttribute("datetime",verifiedWallet.expires_on);
  console.log("PASS: confirmed admission → real point wallet → matching mobile identity card and market balances/deadlines");
  const resetReason=`Synthetic full reset request ${randomUUID()}`;
  await membershipPage.goto("http://127.0.0.1:3301/account/data-requests");
  await membershipPage.getByLabel("申請項目").selectOption("reset");
  await membershipPage.getByLabel("申請原因或補充說明＊").fill(resetReason);
  await membershipPage.getByRole("button",{name:"繼續確認申請",exact:true}).click();
  const resetDialog=membershipPage.getByRole("dialog");
  await expect(resetDialog.getByRole("heading")).toContainText("第一次提醒");
  await resetDialog.getByRole("checkbox").check();
  await resetDialog.getByRole("button",{name:"繼續第二次確認"}).click();
  await expect(resetDialog.getByRole("heading")).toContainText("第二次確認");
  await resetDialog.getByRole("checkbox").check();
  await resetDialog.getByRole("button",{name:"確認送出審核申請"}).click();
  await expect(membershipPage.getByText("待審核",{exact:true})).toBeVisible();
  await reviewPage.goto("http://127.0.0.1:3301/admin/members/data-requests");
  const resetCard=reviewPage.locator("article").filter({hasText:resetReason});
  await resetCard.getByRole('textbox',{name:'處理說明（會員可查看）＊'}).fill('Synthetic scope confirmation requested');
  await resetCard.getByRole('button',{name:'請會員補充資料',exact:true}).click();
  await expect(resetCard.getByText('待補件',{exact:true})).toBeVisible();
  await membershipPage.getByRole('button',{name:'重新讀取資料申請進度',exact:true}).click();
  await expect(membershipPage.getByText('協會回覆：Synthetic scope confirmation requested',{exact:true})).toBeVisible();
  await membershipPage.getByRole('button',{name:'補充資料',exact:true}).click();
  await expect(membershipPage.getByLabel('申請項目')).toHaveValue('reset');
  await membershipPage.getByLabel('申請原因或補充說明＊').fill(resetReason+' supplemental scope confirmed');
  await membershipPage.getByRole('button',{name:'繼續確認申請',exact:true}).click();
  await resetDialog.getByRole('checkbox').check();
  await resetDialog.getByRole('button',{name:'繼續第二次確認',exact:true}).click();
  await resetDialog.getByRole('checkbox').check();
  await resetDialog.getByRole('button',{name:'確認送出審核申請',exact:true}).click();
  await expect(membershipPage.getByText('待審核',{exact:true})).toBeVisible();
  expect(sql(`select count(*) from private.personal_data_requests where user_id='${applicant.id}' and confirmation_one and confirmation_two;`)).toBe('1');
  await reviewPage.reload();await expect(resetCard.getByText('待審核',{exact:true})).toBeVisible();
  await resetCard.getByRole("textbox",{name:"處理說明（會員可查看）＊"}).fill("Synthetic approval only; no reset executed");
  await resetCard.getByRole("button",{name:"核准申請（尚未執行）",exact:true}).click();
  await expect(resetCard.getByText("已核准，待處理",{exact:true})).toBeVisible();
  await membershipPage.getByRole('button',{name:'重新讀取資料申請進度',exact:true}).click();
  await expect(membershipPage.getByText("已核准，待處理",{exact:true})).toBeVisible();
  await expect(membershipPage.getByRole('form',{name:'個人資料申請',exact:true})).toHaveCount(0);
  if(JSON.parse(sql(`select private.member_points_wallet('${applicant.id}');`)).balance!==42) throw new Error("Data request approval unexpectedly reset points");
  console.log("PASS: real mobile double-confirmed reset request → admin needs-info → owner refresh and double-confirmed supplementation reuses the same request → independent approval → refreshed pending execution; balance remains unchanged");
  const participant=await user('activity-participant'),activityId=randomUUID(),activityName=`Synthetic activity ${randomUUID()}`;
  sql(`insert into public.activities(id,code,name,status) values('${activityId}','${activityId}','${activityName}','published');`);
  const activityPage=await (await browser.newContext({viewport:{width:390,height:844}})).newPage();diagnosticPages.push(activityPage);
  await login(activityPage,participant,'/care-actions/participate');
  await activityPage.getByRole('combobox',{name:'選擇目前活動',exact:true}).selectOption(activityId);
  await activityPage.getByRole('combobox',{name:'預計交付／參與方式',exact:true}).selectOption('transfer');
  await activityPage.getByRole('button',{name:'登記參與 →',exact:true}).click();await expect(activityPage.getByRole('button',{name:'已登記',exact:true})).toBeDisabled();
  const activityHistoryLink=activityPage.getByRole('navigation',{name:'活動參與操作',exact:true})
    .getByRole('link',{name:'我的登記與共享足跡 →',exact:true});
  await expect(async () => {
    if (new URL(activityPage.url()).pathname==='/care-actions/participate') {
      await activityHistoryLink.click({timeout:5000});
    }
    await expect(activityPage).toHaveURL('http://127.0.0.1:3301/account/activity',{timeout:8000});
  }).toPass({timeout:25000});
  await expect(activityPage.getByText('待核實',{exact:true})).toBeVisible({timeout:15000});
  await activityPage.getByRole('button',{name:'取消登記',exact:true}).click();
  await expect(activityPage.getByRole('status').filter({hasText:'已取消尚未核實'})).toBeVisible();
  expect(sql(`select count(*) from public.activity_participations where user_id='${participant.id}';`)).toBe('0');
  await activityPage.getByRole('navigation',{name:'活動參與操作',exact:true}).getByRole('link',{name:'登記參與 →',exact:true}).click();
  await activityPage.getByRole('combobox',{name:'選擇目前活動',exact:true}).selectOption(activityId);
  await activityPage.getByRole('combobox',{name:'預計交付／參與方式',exact:true}).selectOption('cash');
  await activityPage.getByRole('button',{name:'登記參與 →',exact:true}).click();await expect(activityPage.getByRole('button',{name:'已登記',exact:true})).toBeDisabled();
  sql(`update public.activities set status='completed' where id='${activityId}';`);
  await reviewPage.goto('http://127.0.0.1:3301/admin/verification');
  const activityReview=reviewPage.locator('.vtRow').filter({hasText:activityName});
  reviewPage.once('dialog',dialog=>dialog.accept());await activityReview.getByRole('button',{name:'核實完成',exact:true}).click();
  await expect(reviewPage.getByRole('status').filter({hasText:'已完成核實並建立共享足跡。'})).toBeVisible();
  await activityPage.getByRole('navigation',{name:'活動參與操作',exact:true}).getByRole('link',{name:'查看核實狀態 →',exact:true}).click();
  await expect(activityPage.locator('.activityVerification').getByText('已完成核實',{exact:true})).toBeVisible();
  await expect(activityPage.locator('.activityVerification').getByText('現金轉交',{exact:true})).toBeVisible();
  await activityPage.getByRole('navigation',{name:'活動參與操作',exact:true}).getByRole('link',{name:'我的登記與共享足跡 →',exact:true}).click();
  await expect(activityPage.getByRole('heading',{name:'公益行動完成參與並經核實',exact:true})).toBeVisible();await expect(activityPage.getByRole('button',{name:'取消登記',exact:true})).toHaveCount(0);
  expect(sql(`select count(*) from public.sharing_footprints where user_id='${participant.id}' and source_type='activity_participation';`)).toBe('1');
  if(await activityPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Activity workspace overflows mobile');
  await activityPage.context().close();
  console.log('PASS: real mobile registration → own pending record → cancellation → register again → independent review of completed activity → verified status → single sharing footprint; verified registration cannot be cancelled');
  sql(`insert into public.admin_roles(user_id,role_key) values('${membershipAdmin.id}','case_manager');`);
  const careRegion=`Synthetic care region ${randomUUID()}`,careReply=`Synthetic owner reply ${randomUUID()}`,careInternal=`Synthetic internal note ${randomUUID()}`;
  await membershipPage.goto('http://127.0.0.1:3301/care-actions/request');
  await membershipPage.getByRole('checkbox',{name:'生活物資',exact:true}).check();
  await membershipPage.getByPlaceholder('聯絡人',{exact:true}).fill('Synthetic care requester');
  await membershipPage.getByPlaceholder('手機',{exact:true}).fill('0900000000');
  await membershipPage.getByPlaceholder('所在縣市',{exact:true}).fill(careRegion);
  await membershipPage.getByPlaceholder('請簡單說明目前遇到的狀況與實際缺口',{exact:true}).fill('Synthetic private care details');
  await membershipPage.getByRole('button',{name:'提出需求 →',exact:true}).click();
  await expect(membershipPage.getByRole('status').filter({hasText:'需求已進入受保護評估流程'})).toBeVisible();
  const careId=sql(`select id from public.support_cases where owner_user_id='${applicant.id}' order by created_at desc limit 1;`);
  await membershipPage.getByRole('link',{name:'查看我的需求與進度 →',exact:true}).click();
  await membershipPage.locator('.requestProgress article').filter({hasText:careRegion}).getByRole('link',{name:'查看相關流程 →',exact:true}).click();
  await expect(membershipPage).toHaveURL(`http://127.0.0.1:3301/account/requests/support/${careId}`);
  await reviewPage.goto('http://127.0.0.1:3301/admin/cases');
  const careReview=reviewPage.locator('article.caseCard').filter({hasText:careId.slice(0,8)});
  await careReview.getByRole('combobox',{name:'案件狀態',exact:true}).selectOption('needs_info');
  await careReview.getByRole('textbox',{name:'給使用者看的回覆',exact:true}).fill('Synthetic visible supplement request');
  await careReview.getByRole('textbox',{name:'內部工作筆記',exact:true}).fill(careInternal);
  reviewPage.once('dialog',dialog=>dialog.accept());await careReview.getByRole('button',{name:'更新案件',exact:true}).click();
  await expect(careReview.locator('.statusChip')).toHaveText('需要補充');
  const careDetail=membershipPage.locator('.caseDetail');
  await careDetail.getByRole('button',{name:'重新讀取案件與歷程',exact:true}).click();
  await expect(careDetail.getByText('Synthetic visible supplement request',{exact:true})).toBeVisible();await expect(careDetail.getByText(careInternal,{exact:true})).toHaveCount(0);
  await careDetail.getByRole('textbox',{name:'補充資料／回覆',exact:true}).fill(careReply);
  await careDetail.getByRole('button',{name:'送出補充／回覆',exact:true}).click();
  await expect(careDetail.getByRole('status').filter({hasText:'補充資料已送出。'})).toBeVisible();await expect(careDetail.getByText(careReply,{exact:true})).toBeVisible();
  await reviewPage.reload();await expect(careReview.getByText(careReply,{exact:true})).toBeVisible();
  await careReview.getByRole('combobox',{name:'案件狀態',exact:true}).selectOption('completed');
  await careReview.getByRole('textbox',{name:'給使用者看的回覆',exact:true}).fill('Synthetic case completed');
  reviewPage.once('dialog',dialog=>dialog.accept());await careReview.getByRole('button',{name:'更新案件',exact:true}).click();await expect(careReview.locator('.statusChip')).toHaveText('已完成');
  await careDetail.getByRole('button',{name:'重新讀取案件與歷程',exact:true}).click();await expect(careDetail.getByText('案件已結束，目前不能再補充或回覆。',{exact:true})).toBeVisible();await expect(careDetail.getByRole('textbox')).toHaveCount(0);
  if(sql(`select count(*) from public.support_case_events where case_id='${careId}' and event_type='owner_reply';`)!=='1')throw new Error('Support reply was duplicated');
  if(await membershipPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Support case detail overflows mobile');
  await careDetail.getByRole('link',{name:'回到我的進度 →',exact:true}).click();await expect(membershipPage.locator('.requestProgress article').filter({hasText:careRegion}).getByText('已完成',{exact:true})).toBeVisible();
  console.log('PASS: real mobile protected care intake → own progress link → independent reviewer requests information → owner reload/reply → single reply event → reviewer completion → read-only detail and completed progress; internal note remains hidden');
  membershipPage.on('dialog',dialog=>dialog.accept());
  reviewPage.on('dialog',dialog=>dialog.accept());
  const serviceTitle=`Browser service ${randomUUID()}`,deliveryTitle=`Browser delivery ${randomUUID()}`;
  await reviewPage.goto("http://127.0.0.1:3301/admin/rewards");
  await reviewPage.getByLabel("履約方式",{exact:true}).selectOption("service");
  await reviewPage.getByLabel("負責夥伴的登入信箱",{exact:true}).fill(owner.email);
  await reviewPage.getByLabel("名稱",{exact:true}).fill(serviceTitle);
  await reviewPage.getByLabel("共享點",{exact:true}).fill("10");
  await reviewPage.getByLabel("總名額",{exact:true}).fill("3");
  await reviewPage.getByLabel("狀態",{exact:true}).selectOption("approved");
  await reviewPage.getByRole("button",{name:"建立共享回饋",exact:true}).click();
  await expect(reviewPage.getByRole("status").filter({hasText:"共享回饋目錄已更新。"})).toBeVisible();
  const serviceId=sql(`select id from public.reward_catalog where title='${serviceTitle}';`);
  const firstSlot=randomUUID(),alternateSlot=randomUUID();
  sql(`insert into private.reward_slots(id,reward_id,starts_at,ends_at,capacity) values('${firstSlot}','${serviceId}',now()+interval '3 days',now()+interval '3 days 1 hour',1),('${alternateSlot}','${serviceId}',now()+interval '4 days',now()+interval '4 days 1 hour',1);`);
  await membershipPage.goto("http://127.0.0.1:3301/share-market");
  const serviceCard=membershipPage.locator('.rewardCard').filter({has:membershipPage.getByRole('heading',{name:serviceTitle,exact:true})});
  await serviceCard.getByRole('button',{name:'查看兌換 →',exact:true}).click();
  let fulfillmentDialog=membershipPage.getByRole('dialog');
  await fulfillmentDialog.getByLabel('希望預約時段＊',{exact:true}).selectOption(firstSlot);
  await fulfillmentDialog.getByLabel('聯絡姓名＊',{exact:true}).fill('Synthetic booking member');
  await fulfillmentDialog.getByLabel('聯絡電話＊',{exact:true}).fill('0900000000');
  await fulfillmentDialog.getByRole('checkbox').check();
  await fulfillmentDialog.getByRole('button',{name:'送出兌換申請',exact:true}).click();
  await expect(fulfillmentDialog.getByRole('status')).toContainText('尚未扣點');
  await expect(membershipPage.locator('.marketWallet>strong')).toHaveText('32');
  await ownerPage.goto("http://127.0.0.1:3301/account/fulfillment");
  const managedService=ownerPage.locator('article').filter({has:ownerPage.getByRole('heading',{name:serviceTitle,exact:true})});
  await managedService.getByRole('button',{name:'提出替代時段',exact:true}).click();
  await managedService.getByLabel('替代時段',{exact:true}).selectOption(alternateSlot);
  await managedService.getByRole('button',{name:'送出替代時段',exact:true}).click();
  await expect(managedService.getByText('夥伴提出新時段，等待你確認',{exact:true})).toBeVisible();
  await fulfillmentDialog.getByRole('link',{name:'查看我的兌換 →',exact:true}).click();
  const memberService=membershipPage.locator('article').filter({has:membershipPage.getByRole('heading',{name:serviceTitle,exact:true})});
  await memberService.getByRole('button',{name:'接受替代時段並兌換',exact:true}).click();
  await expect(memberService.getByText('預約已確認',{exact:true})).toBeVisible();
  sql(`update private.reward_slots set starts_at=now()-interval '1 hour',ends_at=now()+interval '1 hour' where id='${alternateSlot}';`);
  await ownerPage.reload();
  await managedService.getByRole('button',{name:'記錄服務已提供',exact:true}).click();
  await expect(managedService.getByText('服務已提供，等待你確認',{exact:true})).toBeVisible();
  await membershipPage.getByRole('button',{name:'重新讀取預約與配送',exact:true}).click();
  await memberService.getByRole('button',{name:'確認已收到商品／服務',exact:true}).click();
  await expect(memberService.getByText('已完成',{exact:true})).toBeVisible();
  await reviewPage.getByLabel("履約方式",{exact:true}).selectOption("delivery");
  await reviewPage.getByLabel("負責夥伴的登入信箱",{exact:true}).fill(owner.email);
  await reviewPage.getByLabel("名稱",{exact:true}).fill(deliveryTitle);
  await reviewPage.getByLabel("共享點",{exact:true}).fill("5");
  await reviewPage.getByLabel("總名額",{exact:true}).fill("3");
  await reviewPage.getByLabel("狀態",{exact:true}).selectOption("approved");
  await reviewPage.getByLabel("配送與運費說明",{exact:true}).fill('Synthetic free shipping terms');
  await reviewPage.getByRole("button",{name:"建立共享回饋",exact:true}).click();
  await expect(reviewPage.getByRole('heading',{name:deliveryTitle,exact:true})).toBeVisible();
  await membershipPage.goto("http://127.0.0.1:3301/share-market");
  const deliveryCard=membershipPage.locator('.rewardCard').filter({has:membershipPage.getByRole('heading',{name:deliveryTitle,exact:true})});
  await deliveryCard.getByRole('button',{name:'查看兌換 →',exact:true}).click();
  fulfillmentDialog=membershipPage.getByRole('dialog');
  await fulfillmentDialog.getByLabel('郵遞區號＊',{exact:true}).fill('100');
  await fulfillmentDialog.getByLabel('收件地址＊',{exact:true}).fill('Synthetic private browser address');
  await fulfillmentDialog.getByLabel('收件人姓名＊',{exact:true}).fill('Synthetic recipient');
  await fulfillmentDialog.getByLabel('聯絡電話＊',{exact:true}).fill('0900000000');
  await fulfillmentDialog.getByRole('checkbox').check();
  await fulfillmentDialog.getByRole('button',{name:'送出兌換申請',exact:true}).click();
  await expect(fulfillmentDialog.getByRole('status')).toContainText('尚未扣點');
  await ownerPage.reload();
  const managedDelivery=ownerPage.locator('article').filter({has:ownerPage.getByRole('heading',{name:deliveryTitle,exact:true})});
  await managedDelivery.getByRole('button',{name:'確認並扣點',exact:true}).click();
  await managedDelivery.getByLabel('物流名稱',{exact:true}).fill('Synthetic carrier');
  await managedDelivery.getByLabel('物流單號',{exact:true}).fill('TEST-ONLY-BROWSER');
  await managedDelivery.getByRole('button',{name:'記錄已出貨',exact:true}).click();
  await expect(managedDelivery.getByText('已出貨',{exact:true})).toBeVisible();
  await membershipPage.goto("http://127.0.0.1:3301/account/redemptions");
  const memberDelivery=membershipPage.locator('article').filter({has:membershipPage.getByRole('heading',{name:deliveryTitle,exact:true})});
  await expect(memberDelivery).toContainText('TEST-ONLY-BROWSER');
  await memberDelivery.getByRole('button',{name:'確認已收到商品／服務',exact:true}).click();
  await expect(memberDelivery.getByText('已完成',{exact:true})).toBeVisible();
  await membershipPage.getByRole('navigation',{name:'兌換操作',exact:true}).getByRole('link',{name:'查看共享所 →',exact:true}).click();
  await expect(membershipPage).toHaveURL(/\/share-market$/);
  if(JSON.parse(sql(`select private.member_points_wallet('${applicant.id}');`)).balance!==27) throw new Error('Fulfillment balance mismatch');
  console.log('PASS: admin creates fulfillment catalogs → mobile booking holds points → provider proposes slot → member accepts → service completion; delivery address → provider approval → shipment tracking → member receipt; exactly 15 points spent');
  const postTitle=`Browser community ${randomUUID()}`;
  await membershipPage.goto('http://127.0.0.1:3301/community');
  await membershipPage.getByLabel('標題＊',{exact:true}).fill(postTitle);
  await membershipPage.getByLabel('分享內容＊',{exact:true}).fill('Synthetic activity reflection, no personal information.');
  await membershipPage.getByLabel('投稿圖片',{exact:true}).setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGPsKXBjoAZgooopowaNGjRq0KhBowaNGkQRAABFEQFybJFhWAAAAABJRU5ErkJggg==','base64')});
  await expect(membershipPage.getByAltText('待上傳圖片 1',{exact:true})).toBeVisible();
  await membershipPage.getByRole('checkbox').check();
  await membershipPage.getByRole('button',{name:'送出投稿審核',exact:true}).click();
  const ownPost=membershipPage.locator('article').filter({has:membershipPage.getByRole('heading',{name:postTitle,exact:true})});
  await expect(ownPost.getByText('待審核',{exact:true})).toBeVisible();
  const uploadedImagePath=sql(`select i.object_path from private.community_images i join private.community_posts p on p.id=i.post_id where p.title='${postTitle}';`);
  if(sql(`select metadata->>'mimetype' from storage.objects where bucket_id='community-media' and name='${uploadedImagePath}';`)!=='image/jpeg')throw new Error('Original image was not re-encoded as JPEG');
  const imageProbe=createClient(env.API_URL,publicKey,{auth:{persistSession:false}});
  const probeLogin=await imageProbe.auth.signInWithPassword({email:member.email,password});
  if(probeLogin.error)throw probeLogin.error;
  const pendingImage=await imageProbe.storage.from('community-media').createSignedUrl(uploadedImagePath,60);
  if(!pendingImage.error)throw new Error('Another user signed a pending image URL');

  const viewerPage=await (await browser.newContext({viewport:{width:390,height:844}})).newPage();
  diagnosticPages.push(viewerPage);
  await login(viewerPage,member,'/community');
  await expect(viewerPage.getByRole('heading',{name:postTitle,exact:true})).toHaveCount(0);
  await reviewPage.goto('http://127.0.0.1:3301/admin/community');
  const adminPost=reviewPage.locator('article').filter({has:reviewPage.getByRole('heading',{name:postTitle,exact:true})});
  await adminPost.getByLabel('審核說明＊',{exact:true}).fill('Synthetic publication consent and image checked');
  await adminPost.getByRole('button',{name:'核准發布',exact:true}).click();
  await viewerPage.reload();
  const viewedPost=viewerPage.locator('article').filter({has:viewerPage.getByRole('heading',{name:postTitle,exact:true})});
  const publishedImage=viewedPost.getByAltText(`${postTitle} 圖片 1`,{exact:true});
  await expect(publishedImage).toBeVisible();
  await expect.poll(()=>publishedImage.evaluate(img=>img.complete&&img.naturalWidth>0)).toBe(true);
  // The real mobile thread uses the same authenticated ledger as MY 1%.
  const forumPostId=sql(`select id from private.community_posts where title='${postTitle}';`);
  if(sql(`select sum(points) from public.point_transactions where source_type='community_topic' and source_id='${forumPostId}';`)!=='2')throw new Error('Approved topic did not credit exactly two points');
  await viewedPost.getByRole('button',{name:'查看留言／參與討論',exact:true}).click();
  await viewedPost.getByLabel('回覆這個主題',{exact:true}).fill('Synthetic first discussion reply');
  await viewedPost.getByRole('button',{name:'發布留言',exact:true}).click();
  await expect(viewedPost.getByRole('status')).toContainText('本次獲得 1 分');
  await expect(viewerPage.getByText(/今日已取得 1 個主題的留言積分/)).toBeVisible();
  await viewedPost.getByLabel('回覆這個主題',{exact:true}).fill('Synthetic second same-topic reply');
  await viewedPost.getByRole('button',{name:'發布留言',exact:true}).click();
  await expect(viewedPost.getByRole('status')).toContainText('不重複給分');
  const concurrentReplies=await Promise.all([randomUUID(),randomUUID()].map(id=>imageProbe.rpc('community_comment_submit',{p_id:id,p_post:forumPostId,p_body:'Concurrent same-topic test reply'})));
  if(concurrentReplies.some(r=>r.error||r.data.awarded))throw new Error('Concurrent reply awarded twice');
  if(sql(`select count(*) from public.point_transactions where user_id='${member.id}' and source_type='community_reply' and source_id='${forumPostId}';`)!=='1')throw new Error('Same-thread reply reward duplicated');
  await membershipPage.reload();
  await expect(membershipPage.getByText('今日已送出 1／1 個主題',{exact:true})).toBeVisible();
  await membershipPage.getByLabel('標題＊',{exact:true}).fill('Synthetic second same-day topic');
  await membershipPage.getByLabel('分享內容＊',{exact:true}).fill('Must be rejected by the daily quota');
  await membershipPage.getByRole('checkbox').check();
  await membershipPage.getByRole('button',{name:'送出投稿審核',exact:true}).click();
  await expect(membershipPage.getByRole('status')).toContainText('每人每天限一個');
  if(await viewerPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Forum overflows mobile viewport');
  const imagePath=sql(`select i.object_path from private.community_images i join private.community_posts p on p.id=i.post_id where p.title='${postTitle}';`);
  const anonymousImage=await fetch(`${env.API_URL}/storage/v1/object/public/community-media/${imagePath}`);
  if(anonymousImage.status===200)throw new Error('Private community image is publicly readable');
  await viewedPost.getByLabel('檢舉原因',{exact:true}).fill('Synthetic report for moderation');
  await viewedPost.getByRole('button',{name:'檢舉內容',exact:true}).click();
  await reviewPage.reload();
  await expect(adminPost).toContainText('Synthetic report for moderation');
  await adminPost.getByLabel('審核說明＊',{exact:true}).fill('Synthetic moderation takedown');
  await adminPost.getByRole('button',{name:'下架內容與圖片',exact:true}).click();
  await viewerPage.reload();
  await expect(viewerPage.getByRole('heading',{name:postTitle,exact:true})).toHaveCount(0);
  const hiddenImage=await imageProbe.storage.from('community-media').createSignedUrl(uploadedImagePath,60);
  if(!hiddenImage.error)throw new Error('Another user signed a hidden image URL');
  await reviewPage.goto('http://127.0.0.1:3301/admin/contributions');
  const manualDonation=reviewPage.getByRole('form',{name:'逐筆捐款核實',exact:true});
  await manualDonation.getByLabel('捐款人登入信箱',{exact:true}).fill(applicant.email);
  await manualDonation.getByLabel('核實金額（新台幣元）',{exact:true}).fill('1000');
  await manualDonation.getByLabel('實際入帳日期',{exact:true}).fill(new Date().toISOString().slice(0,10));
  const donationReference=`Synthetic-${randomUUID()}`.toUpperCase();
  await manualDonation.getByLabel('唯一入帳／收據編號',{exact:true}).fill(donationReference);
  await manualDonation.getByLabel('核實依據（僅管理員查看）',{exact:true}).fill('Synthetic receipt in disposable test stack only');
  await manualDonation.getByRole('checkbox',{name:/我已核對協會實際入帳/}).check();
  await manualDonation.getByRole('button',{name:'登錄核實紀錄',exact:true}).click();
  await expect(reviewPage.locator("body")).toContainText(donationReference);
  await membershipPage.goto('http://127.0.0.1:3301/account/contributions');
  await expect(membershipPage.locator("body")).toContainText('已核實累計：新台幣 1,000 元');
  await expect(membershipPage.locator("body")).toContainText('徽章名稱與門檻尚待協會核定');
  if(JSON.parse(sql(`select private.member_points_wallet('${applicant.id}');`)).balance!==30)throw new Error('Topic approval must add exactly two points and a verified NT$1,000 donation must add one point');
  console.log('PASS: mobile image recompression/upload → private pending post → independent admin publishes → signed image visible to logged-in viewer → report and takedown; topic approval grants two points, mobile replies grant one point only once, daily topic quota holds; verified donation stays private, grants one spendable point per complete NT$1,000, and grants no unconfigured badge or XP');

  // Natural-name pledge → saved draft → checked account match → real contribution.
  await reviewPage.goto('http://127.0.0.1:3301/admin/contributions');
  const donationBatch=reviewPage.locator('#donation-batch');
  const batchActivity=`Browser subscription ${randomUUID()}`;
  await donationBatch.getByLabel('活動名稱＊',{exact:true}).fill(batchActivity);
  await donationBatch.getByLabel('貼上認購名單／活動明細＊',{exact:true}).fill('林○○先生認購2單位');
  await expect(donationBatch).toContainText('認購合計 2,000 元');
  await donationBatch.getByRole('button',{name:'先儲存認購名單（尚未收款）',exact:true}).click();
  await expect(donationBatch.getByRole('status')).toContainText('尚未累積捐款貢獻');
  if(sql(`select sum(amount) from private.donation_records where user_id='${applicant.id}' and status='verified';`)!=='1000')throw new Error('Pledge credited before payment');
  await reviewPage.reload();
  await donationBatch.getByRole('button',{name:'繼續核對此認購名單',exact:true}).click();
  await expect(donationBatch.getByLabel('貼上認購名單／活動明細＊',{exact:true})).toHaveValue('林○○先生認購2單位');
  await donationBatch.getByRole('checkbox').first().check();
  await donationBatch.getByLabel('實際入帳日期',{exact:true}).fill(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()));
  await donationBatch.getByLabel('收款核實依據（僅管理員可見）',{exact:true}).fill('Synthetic actual bank receipt verification');
  await donationBatch.getByRole('button',{name:'預覽配對與檢查重複',exact:true}).click();
  await expect(donationBatch).toContainText('可入帳 0／1 筆');
  await expect(donationBatch.getByRole('button',{name:'確認整批核實入帳',exact:true})).toBeDisabled();
  await donationBatch.getByLabel('核對帳號信箱（需要時填寫）',{exact:true}).fill(applicant.email);
  await donationBatch.getByRole('button',{name:'預覽配對與檢查重複',exact:true}).click();
  await expect(donationBatch).toContainText('可入帳 1／1 筆');
  await donationBatch.getByRole('checkbox').last().check();
  await donationBatch.getByRole('button',{name:'確認整批核實入帳',exact:true}).click();
  await expect(reviewPage.getByRole('status')).toContainText('已確認此批 1 筆、實收 2,000 元');
  if(sql(`select sum(amount) from private.donation_records where user_id='${applicant.id}' and status='verified';`)!=='3000')throw new Error('Natural import contribution mismatch');
  await membershipPage.goto('http://127.0.0.1:3301/account/contributions');
  await expect(membershipPage.locator('body')).toContainText('已核實累計：新台幣 3,000 元');
  await expect(membershipPage.locator('body')).toContainText(batchActivity);
  console.log('PASS: natural subscription names → private unpaid draft → reload → masked name blocked → email-confirmed match → actual received contribution exactly once');

  // Seed one unused, already-paid code to exercise cancellation independently.
  const cancelReward=randomUUID(),cancelOrder=randomUUID(),cancelTitle=`Browser cancellation ${randomUUID()}`;
  sql(`insert into public.reward_catalog(id,title,category,point_cost,stock_total,stock_remaining,status) values('${cancelReward}','${cancelTitle}','daily',7,2,1,'approved');
    insert into public.reward_redemptions(id,reward_id,user_id,point_cost,status,redemption_code,points_expires_at) values('${cancelOrder}','${cancelReward}','${applicant.id}',7,'approved','SYNTHETIC-CANCEL',now()+interval '1 day');
    insert into public.point_transactions(user_id,tx_type,points,source_type,source_id) values('${applicant.id}','spend',-7,'reward_redemption','${cancelOrder}');`);
  await membershipPage.goto('http://127.0.0.1:3301/account/redemptions');
  const cancelSection=membershipPage.getByRole('region',{name:'兌換取消與退點',exact:true});
  const cancelCard=cancelSection.locator('article').filter({has:membershipPage.getByRole('heading',{name:`取消申請：${cancelTitle}`,exact:true})});
  await cancelCard.getByLabel('取消原因＊',{exact:true}).fill('Synthetic unused code cancellation');
  await cancelCard.getByRole('button',{name:'送出取消申請',exact:true}).click();
  await expect(cancelCard).toContainText('取消審核中');
  if(JSON.parse(sql(`select private.member_points_wallet('${applicant.id}');`)).balance!==25)throw new Error('Cancellation credited before review');
  await reviewPage.goto('http://127.0.0.1:3301/admin/rewards');
  const reviewCancel=reviewPage.getByRole('region',{name:'兌換取消與退點',exact:true}).locator('article').filter({hasText:cancelOrder});
  await expect(reviewCancel.getByRole('button',{name:'核准取消並退點',exact:true})).toBeDisabled();
  await reviewCancel.getByLabel('審核說明＊',{exact:true}).fill('Synthetic unused code verified');
  await reviewCancel.getByRole('checkbox').check();
  await reviewCancel.getByRole('button',{name:'核准取消並退點',exact:true}).click();
  await expect(reviewCancel).toContainText('取消已核准');
  await cancelSection.getByRole('button',{name:'重新讀取取消申請',exact:true}).click();
  await expect(cancelCard).toContainText('已記錄退回 7 點');
  await expect(membershipPage.getByText('SYNTHETIC-CANCEL',{exact:true})).toHaveCount(0);
  if(await membershipPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Cancellation UI overflows mobile viewport');
  const cancellation=JSON.parse(sql(`select json_build_object('balance',private.member_points_wallet('${applicant.id}')->>'balance','refunds',(select count(*) from public.point_transactions where source_type='reward_refund' and source_id='${cancelOrder}'),'stock',(select stock_remaining from public.reward_catalog where id='${cancelReward}'));`));
  if(cancellation.balance!=='32'||cancellation.refunds!==1||cancellation.stock!==2)throw new Error('Browser cancellation settlement mismatch');
  console.log('PASS: mobile cancellation request → independent admin confirms review → one original-expiry refund → invalidated code → stock restored; no mobile overflow');

  const importMember=await user('roster-import');
  sql(`insert into public.memberships(user_id,membership_type,member_since,status) values('${importMember.id}','annual','2018-01-01','active');`);
  const importPage=await (await browser.newContext({viewport:{width:390,height:844}})).newPage();diagnosticPages.push(importPage);
  importPage.on('dialog',dialog=>dialog.accept());
  await login(importPage,membershipAdmin,'/admin/members/import');
  await expect(importPage.getByRole('button',{name:'下載空白 CSV 範本',exact:true})).toBeVisible();
  const csv=memberCSVTemplate()+`${importMember.email},Synthetic roster member,一般會員,2018-01-01,\r\n`;
  await importPage.getByLabel('選擇 CSV UTF-8 檔案（上限 128 KB）',{exact:true}).setInputFiles({name:'synthetic-roster.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await importPage.getByRole('button',{name:'預覽檢查',exact:true}).click();
  await expect(importPage.getByRole('heading',{name:'預覽結果：1／1 筆可登錄',exact:true})).toBeVisible();
  await expect(importPage.getByRole('button',{name:'確認登錄年度名冊',exact:true})).toBeDisabled();
  if(sql(`select count(*) from private.membership_register where user_id='${importMember.id}';`)!=='0')throw new Error('Import preview wrote to roster');
  await importPage.getByLabel('核對依據＊',{exact:true}).fill('Synthetic verified roster source');
  await importPage.getByRole('checkbox',{name:/我已逐筆核對/}).check();
  await importPage.getByRole('button',{name:'確認登錄年度名冊',exact:true}).click();
  await expect(importPage.getByRole('status')).toContainText('已完成 1 筆年度名冊登錄');
  if(sql(`select count(*) from private.membership_register where user_id='${importMember.id}' and member_since='2018-01-01';`)!=='1')throw new Error('Imported roster date/count incorrect');
  await importPage.getByRole('button',{name:'清除本批資料',exact:true}).click();
  await importPage.getByLabel('選擇 CSV UTF-8 檔案（上限 128 KB）',{exact:true}).setInputFiles({name:'synthetic-roster.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await importPage.getByRole('button',{name:'預覽檢查',exact:true}).click();
  await expect(importPage.getByText('本年度名冊已登錄',{exact:true})).toBeVisible();
  await expect(importPage.getByRole('button',{name:'確認登錄年度名冊',exact:true})).toBeDisabled();
  if(await importPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Roster import overflows mobile viewport');
  await membershipPage.goto('http://127.0.0.1:3301/admin/members/import');
  await expect(membershipPage.getByRole('alert').filter({hasText:'目前無法使用名冊匯入'})).toBeVisible();
  await expect(membershipPage.locator('input[type=file]')).toHaveCount(0);
  console.log('PASS: mobile CSV selection → server preview without writes → evidence/confirmation → one roster entry with original date → repeated import blocked; ordinary member denied and no mobile overflow');



  const periodicTitle=`Browser monthly supply ${randomUUID()}`;
  const periodStart=new Date(Date.now()-3600000+8*3600000).toISOString().slice(0,16);
  const periodEnd=new Date(Date.now()+30*86400000+8*3600000).toISOString().slice(0,16);
  await ownerPage.goto('http://127.0.0.1:3301/1percent-partner/offers');
  await ownerPage.getByLabel('項目名稱＊',{exact:true}).fill(periodicTitle);
  await ownerPage.getByLabel('期別名稱＊',{exact:true}).fill('Synthetic current period');
  await ownerPage.getByLabel('本期份數＊',{exact:true}).fill('5');
  await ownerPage.getByLabel('開放兌換時間＊',{exact:true}).fill(periodStart);
  await ownerPage.getByLabel('兌換截止時間＊',{exact:true}).fill(periodEnd);
  await ownerPage.getByLabel('產品／服務說明＊',{exact:true}).fill('Synthetic monthly product with reviewed image.');
  await ownerPage.getByLabel('適用對象、服務地區與使用條件＊',{exact:true}).fill('Synthetic eligibility and usage conditions.');
  await ownerPage.getByLabel('配送與運費說明＊',{exact:true}).fill('Synthetic free delivery.');
  await ownerPage.locator('input[type=file]').setInputFiles({name:'periodic.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGPsKXBjoAZgooopowaNGjRq0KhBowaNGkQRAABFEQFybJFhWAAAAABJRU5ErkJggg==','base64')});
  await expect(ownerPage.getByRole('status').filter({hasText:'圖片已上傳'})).toBeVisible();
  await ownerPage.getByRole('button',{name:'儲存草稿',exact:true}).click();
  const periodicRow=ownerPage.locator('article').filter({has:ownerPage.getByRole('heading',{name:periodicTitle,exact:true})});
  await expect(periodicRow).toContainText('草稿');
  await periodicRow.getByRole('button',{name:'繼續編輯／補件',exact:true}).click();
  await ownerPage.getByRole('button',{name:'送交協會審核',exact:true}).click();
  await expect(periodicRow).toContainText('待審核');
  const periodicId=sql(`select id from private.partner_period_offers where details->>'title'='${periodicTitle}';`);
  const periodicPath=sql(`select details->'images'->>0 from private.partner_period_offers where id='${periodicId}';`);
  const publicOfferClient=createClient(env.API_URL,publicKey,{auth:{persistSession:false}});
  if(!(await publicOfferClient.storage.from('partner-offer-media').createSignedUrl(periodicPath,60)).error)throw new Error('Unreviewed product image readable anonymously');
  await reviewPage.goto('http://127.0.0.1:3301/admin/rewards');
  const reviewOffer=reviewPage.locator('#partner-offer-review article').filter({has:reviewPage.getByRole('heading',{name:periodicTitle,exact:true})});
  await expect(reviewOffer.locator('img')).toBeVisible();
  await reviewOffer.getByLabel('審核說明（補件、拒絕、下架時必填）',{exact:true}).fill('Clarify synthetic terms.');
  await reviewOffer.getByRole('button',{name:'要求補件',exact:true}).click();
  await expect(reviewOffer).toHaveCount(0);
  await ownerPage.reload();
  await expect(periodicRow).toContainText('待補資料');
  await periodicRow.getByRole('button',{name:'繼續編輯／補件',exact:true}).click();
  await ownerPage.getByLabel('適用對象、服務地區與使用條件＊',{exact:true}).fill('Corrected synthetic eligibility and conditions.');
  await ownerPage.getByRole('button',{name:'送交協會審核',exact:true}).click();
  await expect(periodicRow).toContainText('待審核');
  await reviewPage.getByRole('button',{name:'重新讀取待審供應',exact:true}).click();
  await reviewOffer.getByLabel('核定兌換點數＊',{exact:true}).fill('6');
  await reviewOffer.getByRole('checkbox').check();
  await reviewOffer.getByRole('button',{name:'核准本期供應並上架',exact:true}).click();
  await expect(reviewOffer).toHaveCount(0);
  const periodicReward=sql(`select reward_id from private.partner_period_offers where id='${periodicId}' and state='approved';`);
  if(!periodicReward)throw new Error('Periodic offer did not publish a reward');
  const publicMarket=await (await browser.newContext({viewport:{width:390,height:844}})).newPage();diagnosticPages.push(publicMarket);
  await publicMarket.goto('http://127.0.0.1:3301/share-market');
  const publicCard=publicMarket.locator('.rewardCard').filter({has:publicMarket.getByRole('heading',{name:periodicTitle,exact:true})});
  await expect(publicCard).toContainText('6 共享點');await expect(publicCard).toContainText('剩餘份數 5');
  await expect(publicCard.locator('img')).toBeVisible();
  await expect.poll(()=>publicCard.locator('img').evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
  if(await publicMarket.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw new Error('Periodic market overflows mobile');
  await ownerPage.reload();
  await periodicRow.getByRole('button',{name:'複製為下一期',exact:true}).click();
  await expect(ownerPage.getByLabel('期別名稱＊',{exact:true})).toHaveValue('');
  await expect(ownerPage.getByLabel('項目名稱＊',{exact:true})).toHaveValue(periodicTitle);
  await periodicRow.getByRole('button',{name:'申請下架',exact:true}).click();
  await expect(periodicRow).toContainText('下架審核中');
  await reviewPage.getByRole('button',{name:'重新讀取待審供應',exact:true}).click();
  await reviewOffer.getByLabel('審核說明（補件、拒絕、下架時必填）',{exact:true}).fill('Synthetic period closed.');
  await reviewOffer.getByRole('button',{name:'核准下架',exact:true}).click();
  await expect(reviewOffer).toHaveCount(0);
  await publicMarket.reload();await expect(publicCard).toHaveCount(0);
  if(!(await publicOfferClient.storage.from('partner-offer-media').createSignedUrl(periodicPath,60)).error)throw new Error('Withdrawn product image permits new anonymous signed links');
  console.log('PASS: mobile periodic product → real compressed private image upload → saved draft → correction/resubmission → independent points approval → anonymous image/text/stock card → next-period copy → withdrawal and image access revoked');

} catch (error) {
  for (const page of diagnosticPages) {
    if (!page.isClosed()) {
      console.error(`Isolated browser failure at ${new URL(page.url()).pathname}: ${await page.locator("body").innerText().catch(()=>"Page unavailable")}`);
      console.error("Invalid form controls:",await page.locator("input,select,textarea").evaluateAll(controls=>controls.filter(control=>!control.validity.valid).map(control=>({name:control.name,label:control.getAttribute("aria-label"),message:control.validationMessage}))).catch(()=>[]));
    }
  }
  throw error;
} finally {
  await browser?.close();
  server?.kill("SIGTERM");
  // The enclosing replay runner removes this entire disposable stack, including users.
}
