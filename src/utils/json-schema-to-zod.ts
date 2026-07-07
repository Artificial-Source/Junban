/**
 * JSON Schema → Zod shape converter.
 * Converts the JSON Schema parameter objects used by ToolRegistry definitions
 * into Zod raw shapes compatible with McpServer.registerTool().
 *
 * Handles nested objects/arrays, required fields, enums, numeric/string
 * bounds, array item bounds, nullable union types, additionalProperties, and descriptions.
 */

import { z } from "zod";

interface JsonSchemaNode {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean | JsonSchemaNode;
  items?: JsonSchemaNode;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

interface JsonSchemaObject extends JsonSchemaNode {
  type: "object";
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean | JsonSchemaNode;
}

function literalUnion(values: unknown[]): z.ZodTypeAny | null {
  const literals = values.map((value) => z.literal(value as never));
  if (literals.length === 0) return null;
  if (literals.length === 1) return literals[0];
  return z.union(literals as unknown as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
}

function getTypes(node: JsonSchemaNode): { types: string[]; nullable: boolean } {
  const rawTypes = Array.isArray(node.type) ? node.type : node.type ? [node.type] : [];
  return {
    types: rawTypes.filter((type) => type !== "null"),
    nullable: rawTypes.includes("null"),
  };
}

function applyDescription(schema: z.ZodTypeAny, description: string | undefined): z.ZodTypeAny {
  return description ? schema.describe(description) : schema;
}

function applyStringBounds(schema: z.ZodString, node: JsonSchemaNode): z.ZodString {
  let bounded = schema;
  if (typeof node.minLength === "number") bounded = bounded.min(node.minLength);
  if (typeof node.maxLength === "number") bounded = bounded.max(node.maxLength);
  return bounded;
}

function applyNumberBounds(schema: z.ZodNumber, node: JsonSchemaNode): z.ZodNumber {
  let bounded = schema;
  if (typeof node.minimum === "number") bounded = bounded.min(node.minimum);
  if (typeof node.maximum === "number") bounded = bounded.max(node.maximum);
  return bounded;
}

function applyArrayBounds(
  schema: z.ZodArray<z.ZodTypeAny>,
  node: JsonSchemaNode,
): z.ZodArray<z.ZodTypeAny> {
  let bounded = schema;
  if (typeof node.minItems === "number") bounded = bounded.min(node.minItems);
  if (typeof node.maxItems === "number") bounded = bounded.max(node.maxItems);
  return bounded;
}

function objectToZod(node: JsonSchemaNode) {
  const properties = node.properties ?? {};
  const required = new Set(node.required ?? []);
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, property] of Object.entries(properties)) {
    shape[key] = nodeToZod(property, required.has(key));
  }

  const schema = z.object(shape);
  if (node.additionalProperties === false) return schema.strict();
  if (typeof node.additionalProperties === "object") {
    return schema.catchall(nodeToZod(node.additionalProperties, true));
  }
  return schema.passthrough();
}

/** Convert a single JSON Schema node to a Zod type. */
function nodeToZod(node: JsonSchemaNode, isRequired: boolean): z.ZodTypeAny {
  const { types, nullable } = getTypes(node);
  const primaryType =
    types[0] ?? (node.properties || node.additionalProperties ? "object" : undefined);
  let schema: z.ZodTypeAny;

  if (node.enum) {
    if (node.enum.every((value) => typeof value === "string") && node.enum.length > 0) {
      schema = z.enum(node.enum as [string, ...string[]]);
    } else {
      schema = literalUnion(node.enum) ?? z.unknown();
    }
  } else {
    switch (primaryType) {
      case "string":
        schema = applyStringBounds(z.string(), node);
        break;

      case "number":
        schema = applyNumberBounds(z.number(), node);
        break;

      case "integer":
        schema = applyNumberBounds(z.number().int(), node);
        break;

      case "boolean":
        schema = z.boolean();
        break;

      case "array":
        schema = applyArrayBounds(z.array(nodeToZod(node.items ?? {}, true)), node);
        break;

      case "object":
        schema = objectToZod(node);
        break;

      default:
        schema = z.unknown();
        break;
    }
  }

  if (nullable) schema = schema.nullable();
  schema = applyDescription(schema, node.description);
  if (!isRequired) schema = schema.optional();
  return schema;
}

/**
 * Convert a JSON Schema object (as used by ToolDefinition.parameters) to a
 * Zod raw shape suitable for McpServer.registerTool()'s inputSchema.
 */
export function jsonSchemaToZod(schema: Record<string, unknown>): Record<string, z.ZodTypeAny> {
  const obj = schema as unknown as JsonSchemaObject;
  const objectSchema = objectToZod(obj);
  return objectSchema.shape;
}

/** Convert a JSON Schema object to a full Zod object parser. */
export function jsonSchemaToZodObject(schema: Record<string, unknown>) {
  return objectToZod(schema as unknown as JsonSchemaObject);
}
