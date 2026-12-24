import { replayWorkflow } from '../definitions.js';
import { exampleClient, print, publishAndStart, waitForTerminal } from './common.js';

const client = exampleClient();
const run = await publishAndStart(client, replayWorkflow, {
  name: 'SDK replay example',
  input: {},
});
const finished = await waitForTerminal(client, run.id);
if (finished.status !== 'succeeded') throw new Error(`Run finished ${finished.status}.`);
const replay = await client.createReplay(run.id);
const detail = await client.getReplay(replay.id);
print({
  sourceRunId: run.id,
  replayId: replay.id,
  status: replay.status,
  digest: replay.digest,
  transcript: detail.transcript,
});
