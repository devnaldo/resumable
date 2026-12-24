import { githubPrRiskWorkflow } from '../definitions.js';
import { exampleClient, print, publishAndStart, waitForPendingApproval } from './common.js';

const client = exampleClient();
const run = await publishAndStart(client, githubPrRiskWorkflow, {
  name: 'SDK GitHub PR risk example',
  input: { repository: 'resumable/demo', pullNumber: 42, useFixture: true },
});
console.log(`started ${run.id}`);
const approval = await waitForPendingApproval(client, run.id);
const tasks = await client.listTasks(run.id);
const analyze = tasks.find((task) => task.nodeId === 'analyze');
print({
  status: approval === undefined ? 'no pending approval' : 'awaiting human approval',
  runId: run.id,
  approvalId: approval?.id,
  risk: analyze?.outputs,
});
if (approval === undefined) process.exitCode = 1;
else {
  console.log(
    `decide with: resumable approval decide ${approval.id} --decision approve --reason "reviewed"`,
  );
}
