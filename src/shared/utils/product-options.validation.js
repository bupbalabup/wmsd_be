import { z } from 'zod';
import { empty } from './command-validation.js';
import { objectIdString } from './domain.js';

export const productSearchSchema = z.object({
  params: empty,
  body: empty,
  query: z.object({ q: z.string().trim().min(1).max(200) }).strict(),
});

export const productOptionBatchSchema = z.object({
  params: empty,
  query: empty,
  body: z.object({ productIds: z.array(objectIdString).min(1).max(200) }).strict(),
});

export const productOptionParamsSchema = z.object({
  params: z.object({ productId: objectIdString }).strict(),
  body: empty,
  query: empty,
});
