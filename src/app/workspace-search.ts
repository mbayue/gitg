import { z } from 'zod';

/**
 * Search parameters accepted by `/analyses/$analysisId`. Invalid values fall
 * back to `undefined` so a malformed link still opens cleanly.
 */
export const workspaceSearchSchema = z.object({
  view: z.enum(['graph', 'summary']).optional().catch(undefined),
  node: z.string().optional().catch(undefined),
  kinds: z.string().optional().catch(undefined),
  classes: z.string().optional().catch(undefined),
  colorBy: z.enum(['community', 'complexity']).optional().catch(undefined),
  sizeBy: z.enum(['imports', 'complexity']).optional().catch(undefined),
});

export type WorkspaceSearch = z.infer<typeof workspaceSearchSchema>;
