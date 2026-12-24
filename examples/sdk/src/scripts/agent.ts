import { agentWorkflow } from '../definitions.js';
import { exampleClient, print, publishAndStart, watch } from './common.js';

const client = exampleClient();
const run = await publishAndStart(client, agentWorkflow, {
  name: 'SDK agent example',
  input: { question: 'What is 6 * 7?' },
});
console.log(`started ${run.id}`);
await watch(client, run.id);
const finished = await client.getRun(run.id);
print({ status: finished.status, output: finished.output });
