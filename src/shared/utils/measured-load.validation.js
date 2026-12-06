import { z } from 'zod';
import { decimalStringSchema } from './domain.js';

const dimension = decimalStringSchema({ positive: true, scale: 3 });
export const measuredLoad = z.object({ lengthMm: dimension, widthMm: dimension, heightMm: dimension }).strict().optional();
