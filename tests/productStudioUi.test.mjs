import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('studio is web-only with native stub and editor reset after save-next',()=>{
 const screen=read('src/screens/admin/AdminProductEdit.tsx');
 assert.equal((screen.match(/IS_WEB && <ProductStudio key=\{studioVersion\}/g)||[]).length,1);
 assert.match(screen,/setStudioVersion\(v => v \+ 1\)/);
 assert.match(read('src/components/admin/ProductStudio.tsx'),/return null/);
});
test('studio preview requires explicit review and never saves or uploads products',()=>{
 const ui=read('src/components/admin/ProductStudio.web.tsx');
 assert.match(ui,/if\(!source\|\|active.current\|\|!review\|\|attaching\)return/);
 assert.match(ui,/fitmentConfirmed:fit/);
 assert.match(ui,/download="optovik-n99-reklama.png"/);
 assert.doesNotMatch(ui,/saveProduct|uploadToImgbb|candidateRequest|fetch\(/);
 assert.match(ui,/onAttach\(artwork\)/);
 assert.match(ui,/studioAnalysisEnabled/);
});
test('studio uses local worker only on loopback and cleans up work and object URLs',()=>{
 const ui=read('src/components/admin/ProductStudio.web.tsx');
 assert.match(ui,/\['localhost','127\.0\.0\.1','\[::1\]'\]/);
 assert.match(ui,/localModel&&/);
 assert.match(ui,/active.current\?\.abort\(\)/);
 assert.match(ui,/engine.current\?\.dispose\(\)/);
 assert.match(ui,/URL.revokeObjectURL/);
});

test('worker public file is loaded at runtime, not via Metro static new URL transform',()=>{
 const code=read('src/lib/productStudioCutout.web.ts');
 assert.match(code,/new Worker\(workerUrl,/);
 assert.doesNotMatch(code,/new Worker\(new URL/);
});

test('studio has a full-width layout and global language controls',()=>{
 const screen=read('src/screens/admin/AdminProductEdit.tsx');
 assert.ok(screen.indexOf('<ProductStudio key=')<screen.indexOf('<View style={styles.columns}>'));
 assert.match(read('src/components/admin/AdminShell.tsx'),/setLang\(value\)/);
 assert.match(read('src/screens/admin/AdminSettings.tsx'),/setLang\('uz'\)/);
 const ui=read('src/components/admin/ProductStudio.web.tsx');
 assert.match(ui,/Manrope_500Medium/);assert.match(ui,/analysis\.draft\.nomiRu/);assert.match(ui,/fileInput\.current\?\.click/);
});

test('source preview URL is created on file selection and released on reset or unmount, not in a state-setting effect',()=>{
 const ui=read('src/components/admin/ProductStudio.web.tsx');
 assert.match(ui,/sourceUrl\.current=URL\.createObjectURL\(file\)/);
 assert.match(ui,/function clearSource\(\)\{if\(sourceUrl\.current\)URL\.revokeObjectURL\(sourceUrl\.current\)/);
 assert.match(ui,/clearSource\(\);setOpen\(false\)/);
 assert.doesNotMatch(ui,/useEffect\(\(\)=>\{if\(!source\)/);
});

test('studio buttons use consistent border properties when toggling selection',()=>{
 const ui=read('src/components/admin/ProductStudio.web.tsx');
 assert.match(ui,/borderWidth:1,borderStyle:'solid',borderColor:/);
 assert.doesNotMatch(ui,/\.\.\.button,border:/);
});
