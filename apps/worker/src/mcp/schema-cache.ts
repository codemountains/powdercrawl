import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';

type JsonSchemaOptions = Parameters<StandardSchemaWithJSON['~standard']['jsonSchema']['input']>[0];

// The SDK converts tool schemas to JSON Schema on each server for tools/list and tools/call, and every
// request has its own server. Keep each conversion for the isolate. Validation stays with the schema.
export function cacheJsonSchema<Input, Output>(
  schema: StandardSchemaWithJSON<Input, Output>,
): StandardSchemaWithJSON<Input, Output> {
  const standard = schema['~standard'];
  const cached = (io: 'input' | 'output') => {
    const byTarget = new Map<string, Record<string, unknown>>();
    return (options: JsonSchemaOptions) => {
      if (Object.keys(options).some((key) => key !== 'target')) return standard.jsonSchema[io](options);
      let json = byTarget.get(options.target);
      if (!json) byTarget.set(options.target, (json = standard.jsonSchema[io](options)));
      return json;
    };
  };
  return {
    '~standard': {
      version: standard.version,
      vendor: standard.vendor,
      validate: standard.validate,
      jsonSchema: { input: cached('input'), output: cached('output') },
    },
  };
}
