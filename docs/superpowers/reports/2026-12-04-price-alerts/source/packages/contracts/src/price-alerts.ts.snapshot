export type PriceAlert={id:string;version:number;instrumentId:string;price:string;enabled:boolean;telegram:boolean;createdAt:number;triggeredAt:number|null};
export type PriceAlertEvent={id:string;seq:number;alertId:string;instrumentId:string;level:string;price:string;direction:'up'|'down';marketAt:number;createdAt:number};
export type PriceAlertSnapshot={alerts:PriceAlert[];events:PriceAlertEvent[];cursor:number};
export type TelegramStatus={configured:boolean;connected:boolean;botUsername?:string;chatLabel?:string;error?:string;pending:number;failed:number};
