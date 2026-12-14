import { z } from 'zod';
import { targetRootSchema } from './spec.js';

export const approvalScopeSchema = z.enum(['implement', 'dependency-upgrade']);
export const approvalSchema = z.strictObject({
  specDigest: z.string().regex(/^[a-f0-9]{64}$/), revision: z.number().int().positive(),
  targetRoot: targetRootSchema, scope: approvalScopeSchema, approvedAt: z.iso.datetime(),
});
export type Approval = z.infer<typeof approvalSchema>;
