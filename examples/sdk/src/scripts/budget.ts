import { budgetWorkflow } from '../definitions.js';
import { exampleClient, print, publishAndStart, watch } from './common.js';

const client = exampleClient();
const run = await publishAndStart(client, budgetWorkflow, {
  name: 'SDK budget example',
  input: {},
  budget: { tokenLimit: 1, modelCallLimit: 1 },
});
console.log(`started ${run.id} with a one-token budget`);
await watch(client, run.id);
const finished = await client.getRun(run.id);
print({
  status: finished.status,
  error: finished.error,
  budget: await client.getBudget(run.id),
  history: await client.getHistory(run.id, { limit: 20 }),
});
if (finished.status !== 'failed') {
  console.error('Expected the budget example to fail before a provider call.');
  process.exitCode = 1;
}
