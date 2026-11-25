import {Decimal as BaseDecimal} from 'decimal.js';

// Sized for exact multiplication of the supported fixed-format price and quantity inputs.
export const Decimal=BaseDecimal.clone({precision:128});
export type Decimal=BaseDecimal;
export type DecimalValue=BaseDecimal.Value;
