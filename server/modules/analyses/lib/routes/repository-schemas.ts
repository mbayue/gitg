import { z } from 'zod';

const dateTime = z.iso.datetime();

export const repositoryAnalysisSummarySchema = z.object({
  id: z.uuid(),
  ref: z.string(),
  commitSha: z.string(),
  completedAt: dateTime,
});

export const repositoryListItemSchema = z.object({
  owner: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  language: z.string().nullable(),
  stars: z.number().int().nonnegative(),
  latestAnalysis: repositoryAnalysisSummarySchema,
});

export const repositoryListResponseSchema = z.object({
  data: z.array(repositoryListItemSchema),
  meta: z.object({
    requestId: z.string().min(1),
    nextCursor: z.string().nullable(),
  }),
});

export const repositoryMetadataSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  fullName: z.string(),
  url: z.string(),
  description: z.string().nullable(),
  defaultBranch: z.string(),
  private: z.boolean(),
  stars: z.number(),
  forks: z.number(),
  language: z.string().nullable(),
  topics: z.array(z.string()),
  license: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const repositoryDetailResponseSchema = z.object({
  data: z.object({
    repository: repositoryMetadataSchema,
    latestAnalysis: repositoryAnalysisSummarySchema.nullable(),
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});
