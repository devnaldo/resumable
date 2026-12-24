import { llmWorkflow } from '../definitions.js';
import { exampleClient, print, publishAndStart, watch } from './common.js';

const client = exampleClient();
const run = await publishAndStart(client, llmWorkflow, {
  name: 'SDK LLM example',
  input: { topic: 'durable AI execution' },
});
console.log(`started ${run.id}`);
await watch(client, run.id);
const finished = await client.getRun(run.id);
print({ status: finished.status, output: finished.output, budget: await client.getBudget(run.id) });
