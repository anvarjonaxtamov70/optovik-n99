import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('production Worker enables fail-closed redirect support without opening public routes or live writes',()=>{
 const c=JSON.parse(readFileSync(new URL('../backend/wrangler.production.jsonc',import.meta.url),'utf8'));
 assert.equal(c.name,'optovik-n99-production');
 assert.equal(c.compatibility_date,'2026-11-27');
 assert.ok(c.compatibility_flags.includes('fetch_redirect_error'));
 assert.ok(!c.compatibility_flags.includes('no_fetch_redirect_error'));
 assert.equal(c.workers_dev,false);assert.equal(c.preview_urls,false);
 assert.equal(c.routes,undefined);assert.equal(c.route,undefined);
 assert.equal(c.vars.FIREBASE_PROJECT_ID,'optovikn99');
 assert.equal(c.vars.N99_DATASET,'production');
 for(const k of ['N99_FIRESTORE_CANDIDATE','N99_PRODUCTION_AUTH','N99_PRODUCTION_HTTP','N99_PRODUCTION_WRITES','N99_PAYME_MODE','N99_SMS_ENABLED','N99_STUDIO_ENABLED','N99_PRODUCTION_PAYME','N99_PAYME_FISCAL','N99_PAYME_RECEIPTS','N99_PRODUCTION_PAYME_EXPIRY','N99_PRODUCTION_MEDIA'])assert.equal(c.vars[k],'disabled',k);
});
