/** Maximum JSON object/array nesting depth accepted in a definition. */
export const MAX_JSON_DEPTH = 32;

/** Maximum UTF-8 byte size accepted for a serialized workflow definition. */
export const MAX_WORKFLOW_DEFINITION_BYTES = 65_536;

/** Maximum number of nodes allowed in a workflow definition. */
export const MAX_WORKFLOW_NODES = 100;

/** Maximum number of workflow inputs allowed in a definition. */
export const MAX_WORKFLOW_INPUTS = 50;

/** Maximum number of outputs declared by a single node. */
export const MAX_NODE_OUTPUTS = 20;

/** Maximum number of dependencies declared by a single node. */
export const MAX_NODE_DEPENDENCIES = 50;

/** Maximum number of input references declared by a single node. */
export const MAX_NODE_INPUTS = 30;

/** Maximum length of an identifier (node IDs, input names, and output names). */
export const MAX_IDENTIFIER_LENGTH = 64;

/** Maximum length of a top-level workflow description. */
export const MAX_WORKFLOW_DESCRIPTION_LENGTH = 2_000;

/** Default values for a node retry policy. */
export const DEFAULT_RETRY_MAX_ATTEMPTS = 1;
export const DEFAULT_RETRY_BACKOFF_SECONDS = 0;

/** Maximum number of attempts a node may configure. */
export const MAX_RETRY_ATTEMPTS = 10;

/** Maximum backoff between retries, in seconds. */
export const MAX_RETRY_BACKOFF_SECONDS = 3_600;

/** Maximum node timeout, in seconds. */
export const MAX_TIMEOUT_SECONDS = 86_400;
