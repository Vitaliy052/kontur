export type Coordinate={time:number;price:string};
export type Annotation={kind:'level';price:string}|{kind:'trend';from:Coordinate;to:Coordinate};
export type Drawing={id:string;version:number;value:Annotation};
