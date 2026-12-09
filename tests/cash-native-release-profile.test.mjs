import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {releaseConfig} from '../scripts/production-release-config.mjs';
const read=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
test('reviewed cash Android profile matches build-only production configuration',()=>{
 const eas=read('eas.json'), app=read('app.json').expo;
 const p=eas.build['cash-preview'];
 const cfg=releaseConfig({mode:'cash',media:'disabled',commit:'a'.repeat(40),confirmation:'BUILD_ONLY_NOT_PUBLISH'});
 assert.equal(eas.cli.appVersionSource,'local');
 assert.equal(p.distribution,'internal');assert.equal(p.channel,'cash-release');assert.equal(p.environment,'production');assert.equal(p.android.buildType,'apk');
 assert.deepEqual(p.env,{EXPO_NO_DOTENV:'1',...cfg.publicEnv});
 assert.equal(app.android.package,'uz.optovikn99.app');assert.ok(Number.isInteger(app.android.versionCode)&&app.android.versionCode>=3);
 assert.deepEqual(app.runtimeVersion,{policy:'appVersion'});
 assert.notEqual(app.version,'1.0.0','the updated native runtime must be separate from the cash deployment');
 assert.equal(app.updates.url,'https://u.expo.dev/'+app.extra.eas.projectId);
});
