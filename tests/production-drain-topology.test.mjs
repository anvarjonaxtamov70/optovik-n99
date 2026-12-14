import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import publicWorker,{businessDrainGate} from '../backend/production-drain-candidate.mjs';
import privateWorker,{N99DrainJournal} from '../backend/production-drain-private-control.mjs';
import anchorWorker,{N99DrainAnchor} from '../backend/production-drain-anchor-host.mjs';
const load=name=>JSON.parse(readFileSync(new URL('../backend/'+name,import.meta.url),'utf8'));
const production=load('wrangler.production.jsonc');
const business=load('wrangler.drain-review-business.jsonc');
const control=load('wrangler.drain-review-control.jsonc');
const anchor=load('wrangler.drain-review-anchor.jsonc');
test('review configuration is isolated and fail-closed without deployment authorization',()=>{
 const configs=[business,control,anchor];
 assert.equal(new Set(configs.map(c=>c.name)).size,3);
 for(const c of configs){
  assert.match(c.name,/^optovik-n99-drain-review-/);
  assert.notEqual(c.name,production.name);assert.equal(c.workers_dev,false);assert.equal(c.preview_urls,false);
  assert.equal(c.observability.enabled,false);assert.equal(c.vars.N99_DRAIN_BOOTSTRAP,'disabled');
  assert.equal(c.vars.N99_DRAIN_EPOCH,'');
  for(const key of ['route','routes','triggers','services','env','previews','queues'])assert.equal(Object.hasOwn(c,key),false);
  for(const key of Object.keys(c.vars))assert.doesNotMatch(key,/TOKEN|SERVICE_ACCOUNT|SECRET|PASSWORD|PAYME_KEY/);
 }
 for(const [key,value] of Object.entries(production.vars))assert.equal(business.vars[key],value);
 for(const key of ['N99_PRODUCTION_AUTH','N99_PRODUCTION_HTTP','N99_PRODUCTION_WRITES','N99_PAYME_MODE','N99_PRODUCTION_PAYME','N99_PRODUCTION_MEDIA','N99_PRODUCTION_PAYME_EXPIRY'])assert.equal(business.vars[key],'disabled');
 for(const key of Object.keys(business.vars))assert.doesNotMatch(key,/PRIVATE_CONTROL|RECONCILIATION|PUBLIC_KEY|CONTROL_ORIGIN/);
 assert.equal(control.vars.N99_DRAIN_PRIVATE_CONTROL,'disabled');assert.equal(control.vars.N99_DRAIN_RECONCILIATION_ENABLED,'disabled');assert.equal(control.vars.N99_DRAIN_ABORT_RELEASE_ENABLED,'disabled');
 assert.equal(control.vars.N99_DRAIN_REVIEWED_COMMIT,'');assert.equal(control.vars.N99_DRAIN_READER_PUBLIC_KEY,'');assert.equal(control.vars.N99_DRAIN_OWNER_PUBLIC_KEY,'');
});
test('both workers bind exact journal and anchor owners, with no duplicate migrations',()=>{
 assert.deepEqual(business.durable_objects.bindings,[{name:'N99_DRAIN_JOURNAL',class_name:'N99DrainJournal',script_name:control.name}]);
 assert.deepEqual(control.durable_objects.bindings,[{name:'N99_DRAIN_JOURNAL',class_name:'N99DrainJournal'},{name:'N99_DRAIN_ANCHOR',class_name:'N99DrainAnchor',script_name:anchor.name}]);
 assert.deepEqual(anchor.durable_objects.bindings,[{name:'N99_DRAIN_ANCHOR',class_name:'N99DrainAnchor'}]);
 assert.equal(business.migrations,undefined);
 assert.deepEqual(control.migrations,[{tag:'v1',new_sqlite_classes:['N99DrainJournal']}]);
 assert.deepEqual(anchor.migrations,[{tag:'v1',new_sqlite_classes:['N99DrainAnchor']}]);
 assert.equal(typeof N99DrainJournal,'function');assert.equal(typeof N99DrainAnchor,'function');
});
test('public business gate rejects administration before touching any binding',async()=>{
 let calls=0;
 const env=new Proxy({},{get(){calls++;throw Error('unexpected binding');}});
 for(const type of ['provision','hold','inspect','status','release','reconcile','abort-release','audit','unknown'])await assert.rejects(businessDrainGate(env)({type}));
 assert.equal(calls,0);
 const req=new Request('https://internal.test/internal/n99-drain/status');
 assert.equal((await publicWorker.fetch(req,business.vars)).status,404);
 assert.equal((await privateWorker.fetch(req,control.vars)).status,404);
 assert.equal((await anchorWorker.fetch(req,anchor.vars)).status,404);
});
