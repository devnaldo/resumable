import { basicWorkflow } from '../definitions.js';
import { exampleClient, print, publishAndStart, watch } from './common.js';

const client = exampleClient();
const run = await publishAndStart(client, basicWorkflow, {
  name: 'SDK basic example',
  input: {},
});
console.log(`started ${run.id}`);
await watch(client, run.id);
const finished = await client.getRun(run.id);
print({ status: finished.status, output: finished.output });
