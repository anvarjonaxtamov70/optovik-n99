import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/firestore-worker.mjs';
const env={FIREBASE_PROJECT_ID:'optovik-n99-staging',N99_FIRESTORE_CANDIDATE:'enabled',N99_DATASET:'synthetic-only',N99_PAYME_MODE:'disabled',N99_STUDIO_ENABLED:'disabled'};
const url='https://example.invalid';
test('combined worker preserves isolated Studio and Payme routes without secrets or external calls',async()=>{
 const payme=await worker.fetch(new Request(url+'/v1/payme/merchant',{method:'POST'}),env);
 assert.equal(payme.status,404);
 const studio=await worker.fetch(new Request(url+'/v1/admin/studio/analyze',{method:'POST'}),env);
 assert.equal(studio.status,503);assert.deepEqual(await studio.json(),{error:'studio-disabled'});
 const preflight=await worker.fetch(new Request(url+'/v1/admin/studio/analyze',{method:'OPTIONS'}),env);
 assert.equal(preflight.status,204);
 await worker.scheduled({},env);
});
