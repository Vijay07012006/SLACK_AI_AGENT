import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDurableQueue, JOB_TYPE } from '../src/services/durable-queue.js';

test('queue rejects unsafe types, metadata and transitions before touching the DB', async () => {
  const queue = createDurableQueue({query: () => {throw Error('Unexpected DB call');}});
  const safe = {id:randomUUID(),type:JOB_TYPE,payload:{seed:10},maxAttempts:2};
  for (const invalid of [
    {type:'slack.send'}, {payload:{seed:1,email:'not-real@example.invalid'}},
    {payload:{seed:'text'}}, {payload:{seed:1001}}, {payload:null},
    {payload:{get seed(){throw Error('Getter invoked');}}}, {id:'external-text'},
    {maxAttempts:6}
  ]) await assert.rejects(queue.enqueue({...safe,...invalid}), {name:/TypeError|RangeError/});
  await assert.rejects(queue.claim('operator-name'),TypeError);
  await assert.rejects(queue.claim(randomUUID(),301),RangeError);
  await assert.rejects(queue.settle({id:safe.id,owner:randomUUID(),token:randomUUID(),outcome:'resend'}),TypeError);
});
