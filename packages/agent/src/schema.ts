import { runtimeJsonObjectSize } from '@resumable/engine';
import type { JsonObject } from './types.js';

export interface SchemaValidationSuccess {
  valid: true;
  value: JsonObject;
}

export interface SchemaValidationFailure {
  valid: false;
  message: string;
}

export type SchemaValidationResult = SchemaValidationSuccess | SchemaValidationFailure;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isJsonObject(value: unknown): value is JsonObject {
  return isObject(value);
}

function validateValue(schema: JsonObject, value: unknown): boolean {
  const type = schema['type'];
  if (typeof type === 'string') {
    if (type === 'object' && !isObject(value)) return false;
    if (type === 'array' && !Array.isArray(value)) return false;
    if (type === 'string' && typeof value !== 'string') return false;
    if (type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) return false;
    if (type === 'integer' && (!Number.isInteger(value) || !Number.isFinite(value))) return false;
    if (type === 'boolean' && typeof value !== 'boolean') return false;
    if (type === 'null' && value !== null) return false;
  }
  const allowed = schema['enum'];
  if (Array.isArray(allowed) && !allowed.some((entry) => entry === value)) return false;
  const anyOf = schema['anyOf'];
  if (Array.isArray(anyOf)) {
    return anyOf.some((entry) => isObject(entry) && validateValue(entry as JsonObject, value));
  }
  if (isObject(value)) {
    const required = schema['required'];
    if (Array.isArray(required)) {
      for (const key of required) {
        if (typeof key === 'string' && !Object.prototype.hasOwnProperty.call(value, key)) {
          return false;
        }
      }
    }
    const properties = schema['properties'];
    const propertySchemas = isObject(properties) ? properties : {};
    const additionalProperties = schema['additionalProperties'];
    for (const [key, entry] of Object.entries(value)) {
      const child = Object.hasOwn(propertySchemas, key)
        ? propertySchemas[key]
        : additionalProperties;
      if (isObject(child)) {
        if (!validateValue(child as JsonObject, entry)) return false;
      } else if (child === false) {
        return false;
      }
    }
  }
  if (Array.isArray(value)) {
    const items = schema['items'];
    if (isObject(items)) {
      for (const entry of value) {
        if (!validateValue(items as JsonObject, entry)) return false;
      }
    }
  }
  return true;
}

export function validateToolOutput(
  schema: JsonObject,
  value: unknown,
  maximumBytes: number,
): string | undefined {
  if (!validateValue(schema, value)) {
    return 'The tool output does not match the declared schema.';
  }
  const size = runtimeJsonObjectSize(value);
  if (size === undefined || size > maximumBytes) {
    return 'The tool output exceeds the configured size limit.';
  }
  return undefined;
}

export function validateToolArguments(
  schema: JsonObject,
  arguments_: unknown,
  maximumBytes: number,
): SchemaValidationResult {
  if (!isObject(arguments_)) {
    return { valid: false, message: 'Tool arguments must be an object.' };
  }
  if (!validateValue(schema, arguments_)) {
    return { valid: false, message: 'Tool arguments do not match the declared schema.' };
  }
  const size = runtimeJsonObjectSize(arguments_);
  if (size === undefined || size > maximumBytes) {
    return { valid: false, message: 'Tool arguments exceed the configured size limit.' };
  }
  return { valid: true, value: arguments_ as JsonObject };
}
