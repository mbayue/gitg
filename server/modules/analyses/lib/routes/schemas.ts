import { repositoryFileSchema } from '@server/modules/repositories';
import { z } from 'zod';

const dateTime = z.iso.datetime();

export const packageSchema = z.object({
  ecosystem: z.string(),
  manager: z.string(),
  name: z.string().optional(),
  rootPath: z.string(),
  manifestPath: z.string(),
});

export const dependencySchema = z.object({
  ecosystem: z.string(),
  name: z.string(),
  versionSpec: z.string().optional(),
  kind: z.string(),
  manifestPath: z.string(),
  packageRootPath: z.string(),
  indirect: z.boolean().optional(),
  replacedBy: z.string().optional(),
  reference: z.string().optional(),
  scope: z.string().optional(),
});

export const diagnosticSchema = z.object({
  path: z.string().nullable(),
  code: z.string(),
  message: z.string(),
});

export const countsSchema = z.object({
  files: z.number().int().nonnegative(),
  folders: z.number().int().nonnegative(),
  nodes: z.number().int().nonnegative(),
  edges: z.number().int().nonnegative(),
});

export const analysisStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
]);

export const analysisViewSchema = z.object({
  id: z.uuid(),
  repository: z.object({
    owner: z.string(),
    repo: z.string(),
    fullName: z.string(),
  }),
  commitSha: z.string(),
  ref: z.string(),
  status: analysisStatusSchema,
  stage: z.string(),
  progress: z.number().int().min(0).max(100),
  errorCode: z.string().nullable(),
  truncated: z.boolean(),
  counts: countsSchema.nullable(),
  packages: z.array(packageSchema).nullable(),
  dependencies: z.array(dependencySchema).nullable(),
  diagnostics: z.array(diagnosticSchema).nullable(),
  createdAt: dateTime,
  updatedAt: dateTime,
  startedAt: dateTime.nullable(),
  completedAt: dateTime.nullable(),
});

export const analysisResponseSchema = z.object({
  data: analysisViewSchema,
  meta: z.object({ requestId: z.string().min(1) }),
});

export const analysisFileResponseSchema = z.object({
  data: z.object({
    analysisId: z.uuid(),
    commitSha: z.string(),
    file: repositoryFileSchema,
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

export const analyzeAcceptedSchema = z.object({
  data: z.object({
    analysisId: z.uuid(),
    status: analysisStatusSchema,
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

export const cancelAnalysisResponseSchema = z.object({
  data: z.object({
    analysisId: z.uuid(),
    status: analysisStatusSchema,
  }),
  meta: z.object({ requestId: z.string().min(1) }),
});

const graphNodeAttributesSchema = z.object({
  kind: z.enum(['repo', 'folder', 'file', 'package']),
  path: z.string(),
  label: z.string(),
  fileClass: z.string().optional(),
  size: z.number().optional(),
  importsIn: z.number().optional(),
  importsOut: z.number().optional(),
  community: z.number().optional(),
  externalImports: z.number().optional(),
  unresolvedImports: z.number().optional(),
  dependencyCount: z.number().optional(),
  prodDependencyCount: z.number().optional(),
  devDependencyCount: z.number().optional(),
  metrics: z
    .object({
      path: z.string(),
      loc: z.number(),
      importCount: z.number(),
      exportCount: z.number(),
      complexityScore: z.number(),
    })
    .optional(),
  packages: z
    .array(
      z.object({
        ecosystem: z.string(),
        manager: z.string(),
        name: z.string().optional(),
        manifestPath: z.string(),
      }),
    )
    .optional(),
});

const graphEdgeAttributesSchema = z.object({
  type: z.enum(['contains', 'imports', 'depends_on']),
  weight: z.number().optional(),
  typeOnly: z.boolean().optional(),
});

export const graphExportSchema = z.object({
  options: z.record(z.string(), z.unknown()),
  attributes: z.record(z.string(), z.unknown()),
  nodes: z.array(z.object({ key: z.string(), attributes: graphNodeAttributesSchema })),
  edges: z.array(
    z.object({
      key: z.string(),
      source: z.string(),
      target: z.string(),
      attributes: graphEdgeAttributesSchema,
    }),
  ),
});

/**
 * Graph endpoint body. This endpoint deliberately skips the `{ data, meta }`
 * envelope: it is the exact stored success body so the API can serve gzip bytes
 * without parsing them. The request id stays in the `x-request-id` header.
 */
export const graphResponseSchema = z
  .object({
    analysisId: z.uuid(),
    sha: z.string(),
    truncated: z.boolean(),
    graph: graphExportSchema,
  })
  .meta({
    description:
      'Raw graph body without the `{ data, meta }` envelope so the stored gzip bytes can be served verbatim. Request id is in `x-request-id`.',
  });
