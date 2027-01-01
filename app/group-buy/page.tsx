'use client';
import SiteHeader from '../SiteHeader';
import {useEffect,useState} from 'react';
import {getSupabaseBrowserClient} from '../../lib/supabase-browser';
type Offer={id:string;title:string;description:string|null;unit_price:number;planned_quantity:number;committed_gift_quantity:number;delivered_gift_quantity:number;sold_quantity:number;gift_reference_price:number;offering_type:string;service_area:string|null;service_validity:string|null;booking_terms:string|null;starts_at:string|null;ends_at:string|null};
export default function GroupBuyPage(){
 const [offers,setOffers]=useState<Offer[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(false);
 const [orderNotice,setOrderNotice]=useState(''),[ordering,setOrdering]=useState(''),[orders,setOrders]=useState<{id:string;offer_id:string;quantity:number;status:string}[]>([]);const [member,setMember]=useState(false),[signed,setSigned]=useState(false);
 useEffect(()=>{let live=true;(async()=>{try{const s=getSupabaseBrowserClient() as any;const [r,auth]=await Promise.all([s.from('group_buy_offers').select('id,title,description,unit_price,planned_quantity,committed_gift_quantity,delivered_gift_quantity,sold_quantity,gift_reference_price,offering_type,service_area,service_validity,booking_terms,starts_at,ends_at').eq('status','open').order('created_at',{ascending:false}),s.auth.getSession()]);if(r.error)throw r.error;if(!live)return;setOffers((r.data||[]) as Offer[]);const user=auth.data.session?.user;if(user){setSigned(true);const m=await s.from('memberships').select('status').eq('user_id',user.id).maybeSingle();if(live)setMember(!m.error&&m.data?.status==='active');const own=await s.from('group_buy_orders').select('id,offer_id,quantity,status').eq('member_id',user.id).order('created_at',{ascending:false}).limit(50);if(live&&!own.error)setOrders(own.data||[]);}}catch{if(live)setError(true)}finally{if(live)setLoading(false)}})();return()=>{live=false}},[]);
 async function register(offer:Offer){if(!member||ordering)return;const input=window.prompt('請輸入預約數量（1 至 10）。目前僅為團購登記，不會在此收款。','1');if(input===null)return;const n=Number(input);if(!Number.isInteger(n)||n<1||n>10){setOrderNotice('請輸入 1 至 10 的整數');return}setOrdering(offer.id);setOrderNotice('');try{const s=getSupabaseBrowserClient() as any;const u=(await s.auth.getUser()).data.user;if(!u)throw Error('請先登入');const r=await s.from('group_buy_orders').insert({offer_id:offer.id,member_id:u.id,quantity:n,status:'registered'}).select('id,offer_id,quantity,status').single();if(r.error)throw r.error;setOrders(v=>[r.data,...v]);setOrderNotice('已完成團購意向登記。尚未付款，後續交易與履約資訊請以協會公告為準。')}catch(e){setOrderNotice(e instanceof Error?e.message:'登記失敗')}finally{setOrdering('')}}
 return <main className="institutionPage" lang="zh-Hant"><SiteHeader/><section className="portalSection"><div className="portalWrap legalCopy">
 <p className="eyebrow">RCSCA × 1%｜企業共享</p><h1>共享團購</h1><p>團購與企業共享承諾分開管理。下方可瀏覽既有團購並登記意向。新制正式交易待協會公告。</p>
 <div style={{border:'1px solid #c4cec8',borderRadius:16,padding:20,margin:'24px 0'}}>
 <h2 style={{marginTop:0}}>會員專屬團購</h2><p>{member?'已確認有效 RCSCA 會員資格。可進行團購意向登記；尚未提供線上付款。':signed?'您已登入；只有有效正式會員可以參與團購。':'您可瀏覽公開團購資訊，登入並取得有效正式會員資格後才能參與。'}</p>
 <a className="textRoute" href="/account/identity">查看會員資格 →</a>
 </div>
 <nav aria-labelledby="group-buy-v2-preview"><h2 id="group-buy-v2-preview">新制團購驗收</h2><p>供協會授權人員驗收申請及下單流程。驗收單不收款、不出貨。</p>
 <a className="textRoute" href="/group-buy/submit-v2">新制團購申請驗收 →</a>
 <a className="textRoute" href="/group-buy/checkout-v2">下單驗收 →</a>
 </nav>
 <h2>目前團購商品與服務</h2>
 {loading?<p>正在讀取商品…</p>:error?<p role="alert">商品資料讀取失敗，請稍後重試。</p>:offers.length===0?<p>目前尚無正式開團商品。團購須經協會審核及排程後才會顯示。</p>:<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(260px,1fr))',gap:16}}>{offers.map(o=><article key={o.id} style={{border:'1px solid #d6ded9',borderRadius:16,padding:20}}><h3>{o.title}</h3><p>{o.offering_type==='service'?'服務型團購':o.offering_type==='mixed'?'商品＋服務':'實體商品'}</p>{o.service_area&&<p>服務地區：{o.service_area}</p>}{o.service_validity&&<p>服務使用期限：{o.service_validity}</p>}{o.booking_terms&&<p>預約及改期：{o.booking_terms}</p>}<p>{o.description}</p><p><strong>團購價 NT$ {Number(o.unit_price).toLocaleString('zh-TW')}</strong></p><p>企業共享承諾：{o.committed_gift_quantity} {o.offering_type==='service'?'份服務':'件'}</p><p>已核實共享：{o.delivered_gift_quantity} {o.offering_type==='service'?'份服務':'件'}</p><p>{o.ends_at?'截止日期：'+new Date(o.ends_at).toLocaleDateString('zh-TW'):'活動期間依公告'}</p><button type="button" disabled={!member||!!ordering} onClick={()=>register(o)} style={{padding:'10px 16px'}}>{ordering===o.id?'登記中…':member?'登記團購意向':'限有效會員登記'}</button></article>)}</div>}
 {orderNotice&&<p role="status">{orderNotice}</p>}{signed&&<section><h2>我的團購登記</h2>{orders.length?orders.map(o=><p key={o.id}>登記編號 {o.id.slice(0,8)}｜數量 {o.quantity}｜狀態 {o.status}</p>):<p>目前尚無登記紀錄。</p>}</section>}<h2>企業共享承諾如何計算？</h2><p>企業共享採季度或年度自主承諾制，與團購交易分開。實體共享商品經協會驗收入庫後才開放積分兌換；攝影、住宿等服務須先確認可履行名額及使用條件。</p>
 <h2>新制團購上架流程</h2><ol><li>發起者提供單一商品或固定組合、團購價格、50 或 100 份數量及配送條件。</li><li>協會審核商品價格、供應能力及會員權益保障。</li><li>每週最多安排三檔團購，確認排程後開放。</li><li>付款核對、物流與結算依正式上線的新流程辦理。</li></ol>
 <section aria-labelledby="group-buy-v2-applicant-terms">
 <h2 id="group-buy-v2-applicant-terms">新制發起資格與費用</h2>
 <ul>
  <li>企業／店家每檔基本費 NT$2,000，每筆有效成交訂單另計 NT$20。企業共享承諾獨立管理，團購無須另提供 1% 商品。</li>
  <li>有效個人會員每檔行政費 NT$1,000，另須免費提供兩件實體共享品，由協會驗收後供積分兌換。</li>
  <li>費用在最終撥款時扣除，送件時無須繳費。</li>
 </ul>
 </section>
 <p>此頁已連接正式商品資料表；團購意向登記已開放給有效會員；付款、正式訂單確認、履約與自動結算尚未開放。</p>
 <p><a className="textRoute" href="/share-market">前往積分兌換 →</a></p>
 <p><a className="textRoute" href="/love-pool">了解共享愛心公池 →</a></p>
 </div></section></main>
}