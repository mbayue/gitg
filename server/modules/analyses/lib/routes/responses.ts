import { problemDetailsSchema } from '@server/lib/http/problem';
import type { DocumentDecoration } from 'elysia';
import { z } from 'zod';

export type ResponsesMap = NonNullable<DocumentDecoration['responses']>;

const problemJsonSchema: Record<string, unknown> = z.toJSONSchema(problemDetailsSchema);

export function problem(description: string): ResponsesMap[string] {
  return {
    description,
    content: {
      'application/problem+json': { schema: problemJsonSchema },
    },
  };
}

export function json(description: string, schema: Record<string, unknown>): ResponsesMap[string] {
  return {
    description,
    content: {
      'application/json': { schema },
    },
  };
}
