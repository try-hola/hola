// Tool definitions shared by the upstream fixture and the driver (ground truth for preservation checks).
export const RICH_INPUT = {
    type: 'object',
    $defs: {
        point: {
            type: 'object',
            properties: { x: { type: 'number' }, y: { type: 'number' } },
            required: ['x', 'y'],
            additionalProperties: false
        }
    },
    properties: {
        query: { type: 'string', minLength: 1, maxLength: 200, description: 'search text', examples: ['hello'] },
        mode: { type: 'string', enum: ['fast', 'exact'], default: 'fast' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        at: { $ref: '#/$defs/point' },
        tags: { type: 'array', items: { type: 'string', pattern: '^[a-z]+$' }, uniqueItems: true },
        when: { type: 'string', format: 'date-time' },
        filter: { oneOf: [{ type: 'string' }, { type: 'object', properties: { field: { type: 'string' } }, required: ['field'] }] },
        extra: { type: 'object', additionalProperties: { type: 'number' } },
        nullable: { type: ['string', 'null'] }
    },
    required: ['query'],
    additionalProperties: false
};
