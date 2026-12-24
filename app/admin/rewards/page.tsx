import Link from 'next/link';
import ServiceRedemptionStaff from './ServiceRedemptionStaff';
import ServiceVoucherIssuances from './ServiceVoucherIssuances';
import ProductInventoryAudit from './ProductInventoryAudit';
import RewardCancellations from '../../RewardCancellations';
import AdminPageIntro from '../AdminPageIntro';import FulfillmentOrders from '../../FulfillmentOrders';
import SiteHeader from '../../SiteHeader';
import LiveAdminRewards from './LiveAdminRewards';
import PartnerOfferReview from './PartnerOfferReview';
import ServiceSharePlans from './ServiceSharePlans';
import ConfirmedServiceIntake from './ConfirmedServiceIntake';
import LiveRewardCatalog from './LiveRewardCatalog';
export default function AdminRewards(){return <main className="adminPage"><SiteHeader/><section className="flowHero"><div className="portalWrap"><div className="eyebrow">共享所 · 核銷</div><h1>核准、扣點、庫存與兌換碼在同一條受控流程完成。</h1><p>XP 不因兌換扣除；公益指定資源也不會進入這個流程。</p><p><Link className="textRoute" href="/admin/data-readiness#product-intake">準備商品入庫資料</Link> <Link className="textRoute" href="/admin/data-readiness#service-capacity">準備服務名額資料</Link></p></div></section><section className="portalSection"><div className="portalWrap"><PartnerOfferReview/><LiveRewardCatalog/><ServiceSharePlans/><ProductInventoryAudit/><ConfirmedServiceIntake/><ServiceVoucherIssuances/><ServiceRedemptionStaff/><RewardCancellations manage/><FulfillmentOrders manage/><LiveAdminRewards/></div></section></main>}
