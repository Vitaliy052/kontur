import {z} from 'zod';

// Vataga 8.3 uses numeric labels through 18. The screener starts at 1.
export const maxVatagaGroup=18;
export const vatagaGroup=z.int().min(1).max(maxVatagaGroup);
