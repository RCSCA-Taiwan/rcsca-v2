'use client';
import V2WorksheetDownload from '../../components/V2WorksheetDownload';
import PartnerWorkspaceNav from '../../components/PartnerWorkspaceNav';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import NetworkTaxonomySelect from '../../components/NetworkTaxonomySelect';
import {networkCategoryPath} from '../../../lib/network-taxonomy';
import {useI18n} from '../../i18n';
import {emptyEnterpriseDetails,getEnterpriseRegistrationClient,type EnterpriseDetails,type EnterpriseApplication,type RegistrationServiceCommitment} from '../../../lib/enterprise-registration-api';
import {prepareCommunityImage} from '../../../lib/community-images';
import './registration.css';

const labels = {
 'zh-Hant':{title:'企業/團體/店家 共享合作夥伴註冊',lead:'完成企業/團體/店家與窗口資料，說明願意提供的 1%，再送交協會審核。',steps:['單位資料','聯絡窗口','提供的 1%','確認送審'],fields:['企業/團體/店家名稱','統一編號','產業類別','所在縣市','企業/團體/店家地址','網站（選填）','窗口姓名','窗口職稱','聯絡 Email','公司電話','分機（選填）','手機','提供類型','1% 產品／服務內容'],kinds:['請選擇','產品','服務','產品與服務'],detail:'請說明產品或服務名稱、具體內容、可提供數量或頻率、服務地區，以及適用條件；尚未確定的部分可註明待討論。',next:'下一步 →',previous:'← 上一步',submit:'確認並送出共享合作夥伴註冊',confirm:'我已核對單位、聯絡窗口與 1% 內容，確認資料正確。',privacy:'地址、窗口聯絡方式與未核准的 1% 內容僅供本人及審核人員使用。僅在同意公開且審核通過後顯示公開網絡介紹；送出不會自動取得企業核准、會員資格或標章。',loading:'正在讀取企業註冊資料…',failed:'目前無法讀取資料，請稍後重試。',retry:'重新讀取',sent:'共享合作夥伴註冊資料已送出，待協會審核。',pending:'共享合作夥伴申請進度',needs:'待補資料：請依審核說明修改後重新送出。',new:'登錄另一個企業/團體/店家',dashboard:'企業管理中心 →',login:'請先註冊或登入帳號。',error:'送出未完成，請檢查必填欄位及格式後重試。',existing:'此企業已有申請紀錄，請重新讀取進度。',conflict:'資料已更新或正在審核，請重新讀取後確認。'},
 en:{title:'Enterprise / shop registration',lead:'Complete enterprise and contact details, describe your 1%, then submit for association review.',steps:['Enterprise','Contact','Your 1%','Review'],fields:['Enterprise / shop name','Tax ID','Industry','City or region','Enterprise / shop address','Website (optional)','Contact name','Contact title','Contact email','Company phone','Extension (optional)','Mobile phone','Contribution type','1% product / service details'],kinds:['Select','Product','Service','Product and service'],detail:'Describe the product or service, quantity or frequency, service area and conditions. Mark anything still to be discussed.',next:'Next →',previous:'← Previous',submit:'Confirm and submit registration',confirm:'I have checked the enterprise, contact and 1% details for accuracy.',privacy:'Addresses, contact details and unapproved contributions are accessible only to you and enterprise reviewers. Publication requires separate review. Submission does not grant enterprise approval, membership or a badge.',loading:'Loading registration…',failed:'Unable to load. Please retry later.',retry:'Reload',sent:'Registration submitted for association review.',pending:'Application progress',needs:'More information needed. Update the details according to the review note and resubmit.',new:'Register another enterprise / shop',dashboard:'Enterprise dashboard →',login:'Please register or sign in first.',error:'Unable to submit. Check required fields and formats, then retry.',existing:'An application already exists. Reload to see its progress.',conflict:'The application has changed or is under review. Reload before continuing.'},
 ja:{title:'企業／店舗登録',lead:'企業情報・担当者情報と提供できる1%を記入して審査へ送信します。',steps:['企業情報','担当者','提供する1%','確認'],fields:['企業／店舗名','法人番号（8桁）','業種','地域','企業／店舗住所','ウェブサイト（任意）','担当者名','役職','連絡先メール','会社電話','内線（任意）','携帯電話','提供区分','1%の製品／サービス内容'],kinds:['選択','製品','サービス','製品とサービス'],detail:'内容、数量や頻度、対象地域、利用条件を記載してください。未定の内容は相談予定と記載できます。',next:'次へ →',previous:'← 前へ',submit:'確認して企業登録を送信',confirm:'企業・担当者・1%の内容が正しいことを確認しました。',privacy:'住所・連絡先・未承認の内容は本人と企業審査担当者のみが利用します。公開には別途審査が必要です。送信で承認・会員資格・バッジを取得することはありません。',loading:'読み込み中…',failed:'読み込めません。再試行してください。',retry:'再読み込み',sent:'登録を送信しました。協会が審査します。',pending:'申請状況',needs:'補足が必要です。審査コメントに従って修正し再送信してください。',new:'別の企業／店舗を登録',dashboard:'企業管理 →',login:'登録またはログインしてください。',error:'送信できません。必須項目と形式を確認してください。',existing:'申請済みです。再読み込みで状況を確認してください。',conflict:'申請が更新されたか審査中です。再読み込みしてください。'},
 ko:{title:'기업／매장 가입',lead:'기업과 담당자 정보, 제공할 1%를 작성하여 협회에 검토를 요청합니다.',steps:['기업 정보','담당자','제공할 1%','확인'],fields:['기업／매장명','사업자번호 (8자리)','업종','지역','기업／매장 주소','웹사이트 (선택)','담당자 이름','직책','연락 이메일','회사 전화','내선 (선택)','휴대전화','제공 유형','1% 제품／서비스 내용'],kinds:['선택','제품','서비스','제품과 서비스'],detail:'제품이나 서비스, 수량 또는 빈도, 제공 지역과 조건을 설명하세요. 미정인 내용은 협의 예정으로 적을 수 있습니다.',next:'다음 →',previous:'← 이전',submit:'확인 후 기업 가입 제출',confirm:'기업, 담당자 및 1% 정보가 정확함을 확인했습니다.',privacy:'주소, 연락처와 미승인 내용은 본인과 기업 심사 담당자만 이용합니다. 공개는 별도 심사가 필요하며 제출만으로 승인, 회원 자격이나 배지가 부여되지 않습니다.',loading:'불러오는 중…',failed:'불러오지 못했습니다. 다시 시도하세요.',retry:'다시 불러오기',sent:'기업 가입을 제출했습니다. 협회 검토 대기 중입니다.',pending:'신청 현황',needs:'보완이 필요합니다. 검토 의견에 따라 수정 후 다시 제출하세요.',new:'다른 기업／매장 등록',dashboard:'기업 관리 →',login:'가입하거나 로그인하세요.',error:'제출하지 못했습니다. 필수 항목과 형식을 확인하세요.',existing:'신청이 이미 있습니다. 현황을 다시 불러오세요.',conflict:'신청이 변경되었거나 검토 중입니다. 다시 불러오세요.'}
};
const cooperation = { 'zh-Hant':['合作方向','公益關懷','資源連結','ESG 專案','先聊聊'],en:['Collaboration direction','Community care','Resource connection','ESG project','Discuss first'],ja:['連携方向','公益ケア','資源連携','ESGプロジェクト','まず相談'],ko:['협력 방향','공익 돌봄','자원 연결','ESG 프로젝트','먼저 상담']};
const keys = ['company_name','tax_id','industry','region','address','website_url','contact_name','contact_title','contact_email','contact_phone','phone_extension','mobile','contribution_kind','contribution_description'] as const;
const statusLabels:Record<string,string>={submitted:'已送出',under_review:'審核中',needs_info:'待補資料',approved:'已核准',rejected:'未通過',cancelled:'已取消'};

export default function EnterpriseRegistration(){
 const {locale}=useI18n();const c=labels[locale];
 const [sharePeriod,setSharePeriod]=useState<'quarterly'|'yearly'>('yearly'),[shareQuantity,setShareQuantity]=useState(''),[shareTiming,setShareTiming]=useState(''),[form,setForm]=useState<EnterpriseDetails>({...emptyEnterpriseDetails}),[step,setStep]=useState(0),[confirmed,setConfirmed]=useState(false),[application,setApplication]=useState<EnterpriseApplication|null>(null),[loading,setLoading]=useState(true),[loadFailed,setLoadFailed]=useState(false),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const [serviceTitle,setServiceTitle]=useState(''),[serviceYear,setServiceYear]=useState(''),[serviceQuarter,setServiceQuarter]=useState('');
 const photoDraft=useRef<{files:File[];paths:string[]}>({files:[],paths:[]});
 const [photoCount,setPhotoCount]=useState(0);
 const productPhotos=useRef<{files:File[];paths:string[]}>({files:[],paths:[]});
 const [productPhotoCount,setProductPhotoCount]=useState(0);
 const [productTitle,setProductTitle]=useState(''),[productDescription,setProductDescription]=useState(''),
   [productYear,setProductYear]=useState(''),[productQuarter,setProductQuarter]=useState(''),[productQuantity,setProductQuantity]=useState('');
 const [productReferenceValue,setProductReferenceValue]=useState(''),[productReferenceEvidence,setProductReferenceEvidence]=useState('');
 const canStageProduct=form.contribution_kind==='product'||form.contribution_kind==='both';
 function loadProduct(commitment?:EnterpriseApplication['product_commitment']){
   setProductTitle(commitment?.title??'');
   setProductDescription(commitment?.description??'');
   setProductYear(commitment?String(commitment.year):'');
   setProductQuarter(commitment?.quarter?String(commitment.quarter):'');
   setProductQuantity(commitment?String(commitment.quantity):'');
   setProductReferenceValue(commitment?.reference_value_twd == null ? '' : String(commitment.reference_value_twd));
   setProductReferenceEvidence(commitment?.reference_value_evidence??'');
   productPhotos.current={files:[],paths:[...(commitment?.photos??[])]};
   setProductPhotoCount(productPhotos.current.paths.length);
 }
 const canStageService=form.contribution_kind==='service'||form.contribution_kind==='both';
 function loadService(commitment?:RegistrationServiceCommitment|null){
   photoDraft.current={files:[],paths:[...(commitment?.photos??[])]};
   setPhotoCount(photoDraft.current.paths.length);
   setServiceTitle(commitment?.title??'');
   setServiceYear(commitment?String(commitment.year):'');
   setServiceQuarter(commitment?.quarter?String(commitment.quarter):'');
 }
 const lock=useRef(false),request=useRef<string|null>(null),loadVersion=useRef(0);
 async function load(){const version=++loadVersion.current;setLoading(true);setLoadFailed(false);try{const s=getEnterpriseRegistrationClient();const {data:{user},error:authError}=await s.auth.getUser();if(authError||!user)throw new Error(c.login);const {data,error}=await s.from('enterprise_applications').select('*').eq('requester_user_id',user.id).order('created_at',{ascending:false}).limit(1).maybeSingle();if(error)throw error;if(version!==loadVersion.current)return;if(data){loadService(data.service_commitment);loadProduct(data.product_commitment);const values={...emptyEnterpriseDetails};for(const key of Object.keys(values) as (keyof EnterpriseDetails)[]){const value=data[key as keyof typeof data];if(typeof value==='string'&&typeof values[key]==='string')Object.assign(values,{[key]:value});}values.professional_codes=Array.isArray(data.professional_codes)?data.professional_codes.filter((value):value is string=>typeof value==='string'):[];values.network_public_consent=data.network_public_consent===true;const existingDescription=values.contribution_description;const match=existingDescription.match(/^共享內容：([\s\S]*?)\n承諾週期：(季度|年度)\n每期預計數量：(\d+)\n預計提供時間：([^\n]*)$/);if(match){values.contribution_description=match[1];setSharePeriod(match[2]==='季度'?'quarterly':'yearly');setShareQuantity(match[3]);setShareTiming(match[4]==='待協會協調'?'':match[4]);}else{setSharePeriod('yearly');setShareQuantity('');setShareTiming('');}setForm(values);setApplication(data as unknown as EnterpriseApplication);}else{loadService();loadProduct();setForm({...emptyEnterpriseDetails,contact_email:user.email||''});setSharePeriod('yearly');setShareQuantity('');setShareTiming('');setApplication(null)}request.current=null;setConfirmed(false);setMessage('')}catch{if(version===loadVersion.current)setLoadFailed(true)}finally{if(version===loadVersion.current)setLoading(false)}}
 useEffect(()=>{void load();return()=>{loadVersion.current++}},[]);
 const editable=!application||application.status==='needs_info';
 function update<K extends keyof EnterpriseDetails>(key:K,value:EnterpriseDetails[K]){setForm(previous=>({...previous,[key]:value}));setConfirmed(false);setMessage('');request.current=null}
 async function submit(event:FormEvent){event.preventDefault();if(step<3){if(step===2&&(!shareQuantity.trim()||!Number.isSafeInteger(Number(shareQuantity))||Number(shareQuantity)<1)){setMessage('請填寫每季或每年預計提供的正整數數量');return}setMessage('');setStep(step+1);return}if(!confirmed||lock.current)return;if(!shareQuantity.trim()||!Number.isSafeInteger(Number(shareQuantity))||Number(shareQuantity)<1){setMessage('請填寫每季或每年預計提供的正整數數量');return;}lock.current=true;setBusy(true);setMessage('');request.current??=crypto.randomUUID();try{const s=getEnterpriseRegistrationClient();const description=form.contribution_description.trim().replace(/\n承諾週期：(季度|年度)\n每期預計數量：[^\n]*\n預計提供時間：[^\n]*$/,'').replace(/^共享內容：/,'');const contributionDescription=['共享內容：'+description,'承諾週期：'+(sharePeriod==='quarterly'?'季度':'年度'),'每期預計數量：'+shareQuantity.trim(),'預計提供時間：'+(shareTiming.trim()||'待協會協調')].join('\n');if(contributionDescription.length>3000){setMessage('共享內容與承諾資訊合計不得超過 3,000 字，請縮短說明後再送出。');return;}const productValuation = canStageProduct && productTitle.trim() && (productReferenceValue || productReferenceEvidence.trim());
 if (productValuation && (!/^[1-9][0-9]{0,9}$/.test(productReferenceValue) || !productReferenceEvidence.trim())) {
   setMessage('請一併填寫商品參考市價及佐證。市價須為正整數。');
   return;
 }
 const drafts = [
   ...(canStageService&&serviceTitle.trim() ? [{photos:photoDraft.current,folder:'registration'}] : []),
   ...(canStageProduct&&productTitle.trim() ? [{photos:productPhotos.current,folder:'registration-product'}] : []),
 ];
 if(drafts.some(({photos})=>photos.files.length>5)){setMessage('每一項提案最多可附五張照片。');return;}
 const uploads=drafts.filter(({photos})=>photos.files.length>photos.paths.length);
 if(uploads.length){
   const {data:{user},error}=await s.auth.getUser();
   if(error||!user)throw error??Error('authentication_required');
   for(const {photos,folder} of uploads){
     for(const file of photos.files.slice(photos.paths.length)){
       const prepared=await prepareCommunityImage(file);
       try{
         const path=`${user.id}/${folder}/${crypto.randomUUID()}.jpg`;
         const upload=await s.storage.from('service-share-photos').upload(path,prepared.blob,{contentType:'image/jpeg'});
         if(upload.error)throw upload.error;
         photos.paths.push(path);
       }finally{URL.revokeObjectURL(prepared.url);}
     }
   }
 }
 const serviceCommitment=canStageService&&serviceTitle.trim()?{title:serviceTitle.trim(),description,year:Number(serviceYear),quarter:sharePeriod==='quarterly'?Number(serviceQuarter):null,quantity:Number(shareQuantity),photos:photoDraft.current.paths}:undefined;const productCommitment=canStageProduct&&productTitle.trim()?{title:productTitle.trim(),description:productDescription.trim(),year:Number(productYear),quarter:sharePeriod==='quarterly'?Number(productQuarter):null,quantity:Number(productQuantity),photos:productPhotos.current.paths,...(productValuation?{
   reference_value_twd:Number(productReferenceValue),reference_value_evidence:productReferenceEvidence.trim()
 }: {})}:undefined;const details={...form,contribution_description:contributionDescription,...(productCommitment?{product_commitment:productCommitment}:{}),...(serviceCommitment?{service_commitment:serviceCommitment}:{})};const {data,error}=await s.rpc('submit_enterprise_registration',{p_details:details,p_request:request.current,p_application:application?.status==='needs_info'?application.id:null});if(error)throw error;setApplication({...form,contribution_description:contributionDescription,id:data,status:'submitted',review_note:null,service_commitment:serviceCommitment,product_commitment:productCommitment});setMessage(c.sent)}catch(error){const reason=error instanceof Error?error.message:String((error as {message?:string})?.message||'');setMessage(reason.includes('application_already_exists')?c.existing:reason.includes('invalid_product_reference_value')?'請一併填寫有效的商品參考市價及佐證。':reason.includes('invalid_product_commitment')?'請確認商品名稱、規格、期別與數量。':/invalid_(service|product)_share_photos/.test(reason)?'照片無法附加，請重新選擇。':/request_conflict|application_not_editable/.test(reason)?c.conflict:c.error)}finally{lock.current=false;setBusy(false)}}
 function input(index:number){const key=keys[index];const optional=key==='website_url'||key==='phone_extension';return <label key={key}>{c.fields[index]}{!optional?'＊':''}<input aria-label={`${c.fields[index]}${!optional?'＊':''}`} name={key} required={!optional} type={key==='contact_email'?'email':key==='website_url'?'url':/phone|mobile/.test(key)?'tel':'text'} inputMode={key==='tax_id'||key==='phone_extension'?'numeric':undefined} pattern={key==='tax_id'?'[0-9]{8}':key==='phone_extension'?'[0-9]{0,10}':undefined} maxLength={key==='tax_id'?8:key==='phone_extension'?10:key==='address'||key==='website_url'?500:key==='contact_email'?254:/phone|mobile/.test(key)?30:160} autoComplete={key==='company_name'?'organization':key==='contact_name'?'name':key==='contact_title'?'organization-title':key==='contact_email'?'email':undefined} value={form[key]} disabled={busy} onChange={event=>update(key,event.target.value)}/></label>}
 const summary=<> {canStageProduct&&productTitle.trim()&&productReferenceValue&&
   <p>商品參考市價 NT$ {productReferenceValue}／件 · {productReferenceEvidence}</p>}{canStageProduct&&productTitle.trim()&&<p>同步商品提案：{productTitle}｜{productYear} 年{sharePeriod==='quarterly'?`第 ${productQuarter} 季`:'度'}｜{productQuantity} 份</p>}{canStageService&&serviceTitle.trim()&&<p>同步服務提案：{serviceTitle}｜{serviceYear} 年{sharePeriod==='quarterly'?`第 ${serviceQuarter} 季`:'度'}</p>}<p><strong>共享週期：</strong>{sharePeriod==='quarterly'?'季度':'年度'}｜<strong>每期數量：</strong>{shareQuantity||'未填寫'}｜<strong>預計時間：</strong>{shareTiming||'待協會協調'}</p><dl className="enterpriseRegistrationSummary">{keys.map((key,index)=><div key={key}><dt>{c.fields[index]}</dt><dd>{key==='contribution_kind'?c.kinds[['','product','service','both'].indexOf(form[key])]||'—':form[key]||'—'}</dd></div>)}</dl><p><strong>其他專業／服務：</strong>{form.professional_codes.map(networkCategoryPath).join('、')||'無'}</p><p><strong>公開網絡：</strong>{form.network_public_consent?'同意於審核通過後自動公開':'僅建立分類對應，不公開'}</p>{form.network_public_consent&&<p style={{whiteSpace:'pre-wrap'}}>{form.network_public_description}</p>}</>;
 return <><section className="flowHero"><div className="portalWrap"><div className="eyebrow">1% PARTNER · {c.title}</div><h1>{c.title}</h1><p>{c.lead}</p></div></section><section className="portalSection"><div className="portalWrap enterpriseRegistration"><p><V2WorksheetDownload worksheet="enterprise-registration" /></p>
 <PartnerWorkspaceNav/>
 {loading?<p role="status">{c.loading}</p>:loadFailed?<div role="alert"><p>{c.failed}</p><button onClick={()=>void load()}>{c.retry}</button></div>:<>
 {application&&<div className="authPrivacy"><strong>{c.pending}：{locale==='zh-Hant'?statusLabels[application.status]||application.status:application.status}</strong>{application.review_note&&<p>{application.review_note}</p>}{application.status==='needs_info'&&<p>{c.needs}</p>}<a href="/1percent-partner/dashboard">{c.dashboard}</a></div>}
 {editable?<><ol className="enterpriseRegistrationSteps">{c.steps.map((label,index)=><li key={label} aria-current={index===step?'step':undefined}>{index+1}. {label}</li>)}</ol><form onSubmit={submit} className="enterpriseRegistrationForm"><h2>{c.steps[step]}</h2>
 {step===0&&<><div className="enterpriseRegistrationFields">{[0,1,3,4,5].map(input)}</div><NetworkTaxonomySelect value={form.industry_code} extras={form.professional_codes} disabled={busy} onChange={value=>{update('industry_code',value);update('industry',networkCategoryPath(value));update('professional_codes',form.professional_codes.filter(code=>code!==value))}} onExtras={values=>update('professional_codes',values)}/></>}
 {step===1&&<div className="enterpriseRegistrationFields">{[6,7,8,9,10,11].map(input)}</div>}
 {step===2&&<><label>{c.fields[12]}＊<select aria-label={`${c.fields[12]}＊`} required value={form.contribution_kind} onChange={event=>update('contribution_kind',event.target.value)}>{['','product','service','both'].map((value,index)=><option key={value} value={value}>{c.kinds[index]}</option>)}</select></label><label>{c.fields[13]}＊<textarea aria-label={`${c.fields[13]}＊`} required maxLength={3000} rows={7} value={form.contribution_description} onChange={event=>update('contribution_description',event.target.value)} aria-describedby="contributionHelp"/></label><p id="contributionHelp">{c.detail} 共享承諾與團購分開，不要求團購另外提供 1% 商品。每期數量由企業自行決定，兌換完畢不會自動要求補貨。</p><fieldset style={{border:'1px solid #cbd5d1',borderRadius:12,padding:16,display:'grid',gap:12}}><legend>共享承諾規劃（註冊必填）</legend><label>承諾週期<select value={sharePeriod} onChange={e=>{setSharePeriod(e.target.value as 'quarterly'|'yearly');request.current=null}}><option value="yearly">年度</option><option value="quarterly">季度</option></select></label><label>每期提供數量<input type="number" min="1" step="1" required value={shareQuantity} onChange={e=>{setShareQuantity(e.target.value);request.current=null}} placeholder="由企業自行決定"/></label><label>預計提供月份／季度<input maxLength={150} value={shareTiming} onChange={e=>{setShareTiming(e.target.value);request.current=null}} placeholder="例如：每年 6 月，或每季第二個月"/></label> {canStageProduct&&<>
 <label>同步提案商品名稱（選填）<input maxLength={180} value={productTitle} onChange={event=>{setProductTitle(event.target.value);request.current=null}}/></label>
 {productTitle.trim()&&<>
 <label>商品規格與說明<input required maxLength={3000} value={productDescription} onChange={event=>{setProductDescription(event.target.value);request.current=null}}/></label>
 <label>商品提案年度<input type="number" min="2026" max="2100" required value={productYear} onChange={event=>{setProductYear(event.target.value);request.current=null}}/></label>
 {sharePeriod==='quarterly'&&<label>商品提案季度<select required value={productQuarter} onChange={event=>{setProductQuarter(event.target.value);request.current=null}}><option value="">請選擇</option>{[1,2,3,4].map(quarter=><option key={quarter} value={quarter}>第 {quarter} 季</option>)}</select></label>}
 <label>商品提案數量<input type="number" min="1" max="999999999" required value={productQuantity} onChange={event=>{setProductQuantity(event.target.value);request.current=null}}/></label>
 <label>商品照片（選填，最多五張）<input type="file" multiple disabled={busy} accept="image/jpeg,image/png,image/webp"
   onChange={event=>{const files=Array.from(event.currentTarget.files??[]);productPhotos.current={files,paths:[]};setProductPhotoCount(files.length);request.current=null}}/></label>
 <label>商品參考市價（NT$／件）<input type="number" min="1" max="9999999999" step="1" value={productReferenceValue}
   required={Boolean(productReferenceEvidence.trim())} disabled={busy} onChange={event=>{setProductReferenceValue(event.target.value);request.current=null}}/></label>
 <label htmlFor="registration-product-reference-evidence">商品參考市價佐證</label>
 <textarea id="registration-product-reference-evidence" maxLength={2000} value={productReferenceEvidence} required={Boolean(productReferenceValue)}
   disabled={busy} onChange={event=>{setProductReferenceEvidence(event.target.value);request.current=null}}/>
 <small>可提供同規格商品的公開售價來源或報價說明。</small>
 {productPhotoCount>0&&<p>已選擇 {productPhotoCount} 張商品照片。重新選擇會替換本次附圖。</p>}
 </>}
 </>}
 {canStageService&&<>
 <label>同步提案服務名稱（選填）<input maxLength={180} value={serviceTitle} onChange={event=>{setServiceTitle(event.target.value);request.current=null}}/></label>
 {serviceTitle.trim()&&<><label>本次提案年度<input type="number" min="2026" max="2100" required value={serviceYear} onChange={event=>{setServiceYear(event.target.value);request.current=null}}/></label>
 {sharePeriod==='quarterly'&&<label>本次提案季度<select required value={serviceQuarter} onChange={event=>{setServiceQuarter(event.target.value);request.current=null}}><option value="">請選擇</option>{[1,2,3,4].map(quarter=><option key={quarter} value={quarter}>第 {quarter} 季</option>)}</select></label>}
 <label>服務照片（選填，最多五張）<input type="file" multiple disabled={busy} accept="image/jpeg,image/png,image/webp"
   onChange={event=>{const files=Array.from(event.currentTarget.files??[]);photoDraft.current={files,paths:[]};setPhotoCount(files.length);request.current=null}}/></label>
 {photoCount>0&&<p>已選擇 {photoCount} 張照片。重新選擇會替換本次附圖。</p>}
 <small>企業資格核准後，這筆服務會進入協會的承諾審核清單。</small></>}
 </>}<small>正式庫存須經協會驗收或確認服務名額後才能上架積分兌換。</small></fieldset><label className="enterpriseRegistrationConfirm"><input type="checkbox" checked={form.network_public_consent} onChange={event=>update('network_public_consent',event.target.checked)}/>我同意審核通過後，將單位名稱、選定分類、縣市、網站與下方公開介紹自動連結至共享專業網絡。</label>{form.network_public_consent&&<label>共享專業網絡公開介紹＊<textarea aria-label="共享專業網絡公開介紹＊" required maxLength={500} rows={4} value={form.network_public_description} onChange={event=>update('network_public_description',event.target.value)}/><small>僅填可公開的產品、服務或專業介紹，請勿填入私人電話、Email 或地址。</small></label>}<label>{cooperation[locale][0]}<select aria-label={cooperation[locale][0]} value={form.direction} onChange={event=>update('direction',event.target.value)}>{['care','connection','esg','consult'].map((value,index)=><option key={value} value={value}>{cooperation[locale][index+1]}</option>)}</select></label></>}
 {step===3&&<>{summary}<label className="enterpriseRegistrationConfirm"><input type="checkbox" required checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy}/>{c.confirm}</label></>}
 <p className="privacyCallout">{c.privacy}</p><div className="flowNav"><button type="button" disabled={step===0||busy} onClick={()=>setStep(value=>value-1)}>{c.previous}</button><button className="primaryFlow" disabled={busy||(step===3&&!confirmed)}>{busy?'…':step===3?c.submit:c.next}</button></div></form></>:<>{summary}<button className="secondaryAction" onClick={()=>{setApplication(null);loadService();loadProduct();setForm({...emptyEnterpriseDetails,contact_email:form.contact_email});setStep(0);setConfirmed(false);request.current=null;setMessage('')}}>{c.new}</button></>}
 {message&&<p className="workflowNotice" role="status">{message}</p>}
 </>}
 </div></section></>;
}
