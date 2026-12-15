import type {ListingExchange} from './exchanges.ts';

export type ListingMarket='spot'|'perpetual';
export type ListingStatus='announced'|'postponed'|'cancelled'|'launched';
export type ListingTerms={
  market:ListingMarket; symbol:string; startsAt:number|null; depositsAt:number|null; status:ListingStatus;
};
export type Announcement={id:string; url:string; title:string; publishTime:number|null};
export type ListingInput=ListingTerms&{
  exchange:ListingExchange; title:string; url:string; publishTime:number|null; announcementId:string;
};
export type Listing=ListingInput&{id:string; source:'manual'|'official'; version:number; updatedAt:number};
export type SyncState='available'|'partial'|'unavailable'|'waiting';
export type SourceStatus={state:SyncState;lastSuccessAt:number|null;lastAttemptAt:number|null};
export type ListingCalendar={
  upcoming:Listing[]; archive:Listing[]; hasMoreArchive:boolean;
  reviews:(Announcement&{exchange:ListingExchange;reason:string;events:Listing[]})[];
  bybit:SourceStatus;
  binance:SourceStatus;
  sources?:Partial<Record<ListingExchange,SourceStatus>>;
};
