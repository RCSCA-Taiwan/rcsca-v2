import V2WorksheetDownload from '../../components/V2WorksheetDownload';
import PartnerServiceSlots from './PartnerServiceSlots';
import ServiceBookingQueue from './ServiceBookingQueue';
import ServiceVoucherRedemption from './ServiceVoucherRedemption';
import PartnerWorkspaceNav from '../../components/PartnerWorkspaceNav';
import SiteHeader from '../../SiteHeader';
import PartnerOffers from './PartnerOffers';
import ServiceCommitments from './ServiceCommitments';
import '../../partner-offers.css';
export default function OffersPage(){return <main><SiteHeader/><section className="flowHero"><div className="portalWrap"><div className="eyebrow">1% PARTNER · 本期共享</div><h1>我的每期供應</h1><p>把這一期願意分享的產品或服務送交審核。下一期可以複製，上一期的訂單與內容會保留。</p><a className="textRoute" href="/1percent-partner/dashboard">返回合作夥伴工作台 →</a></div></section><section className="portalSection"><div className="portalWrap"><PartnerWorkspaceNav/><p><V2WorksheetDownload worksheet="enterprise-commitments" /></p><ServiceCommitments/><ServiceVoucherRedemption/><ServiceBookingQueue/><PartnerServiceSlots/><PartnerOffers/></div></section></main>}
