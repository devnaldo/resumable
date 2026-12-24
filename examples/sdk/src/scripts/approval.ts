import { approvalWorkflow } from '../definitions.js';
import {
  exampleClient,
  print,
  publishAndStart,
  waitForPendingApproval,
  waitForTerminal,
} from './common.js';

const client = exampleClient();
const run = await publishAndStart(client, approvalWorkflow, {
  name: 'SDK approval example',
  input: {},
});
console.log(`started ${run.id}`);
const approval = await waitForPendingApproval(client, run.id);
if (approval === undefined) {
  print({ status: 'no pending approval observed', run: await client.getRun(run.id) });
  process.exitCode = 1;
} else {
  console.log(`approval ${approval.id} is pending for run ${run.id}`);
  console.log(
    `decide with: resumable approval decide ${approval.id} --decision approve --reason "reviewed"`,
  );
  if (process.env['RESUMABLE_AUTO_APPROVE'] === '1') {
    await client.decideApproval(approval.id, {
      decision: 'approve',
      reason: 'Approved by the credential-free example.',
      idempotencyKey: `example-approval-${approval.id}`,
    });
    print(await waitForTerminal(client, run.id));
  }
}
