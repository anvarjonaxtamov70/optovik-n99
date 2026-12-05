// Pure, public build configuration. Neither a release authorization nor a deploy tool.
export const origin='https://optovik-n99-business-gateway.anvarjonaxtamov.workers.dev';
const ok=v=>{if(!v)throw Error('release-config-refused');};
export function releaseConfig({mode,media,merchant,commit,confirmation}={}){
 ok(/^[a-f0-9]{40}$/.test(commit??'')&&confirmation==='BUILD_ONLY_NOT_PUBLISH');
 ok(['cash','payme'].includes(mode)&&['enabled','disabled'].includes(media));
 if(mode==='cash')ok(merchant===''||merchant===undefined);
 else ok(typeof merchant==='string'&&/^[a-fA-F0-9]{24}$/.test(merchant)&&!/^0{23}[01]$/.test(merchant));
 const publicEnv={EXPO_PUBLIC_N99_ENV:'production',EXPO_PUBLIC_N99_BACKEND:'firestore-production',EXPO_PUBLIC_N99_PRODUCTION_CLIENT:'enabled',EXPO_PUBLIC_N99_PRODUCTION_API_ORIGIN:origin,EXPO_PUBLIC_N99_PRODUCTION_MEDIA:media,EXPO_PUBLIC_N99_PRODUCTION_PAYME:mode==='payme'?'enabled':'disabled'};
 if(mode==='payme')publicEnv.EXPO_PUBLIC_N99_PRODUCTION_PAYME_MERCHANT_ID=merchant;
 return {commit,mode,media,platforms:mode==='cash'?['web','android','ios']:['android','ios'],publicEnv,productionAuthorized:false,published:false};
}
export function releaseBuildEnv(config,parent){
 // Never inherit dotenv, staging/emulator flags, EAS tokens or arbitrary client config.
 const allowed=new Set(['PATH','Path','HOME','USERPROFILE','SYSTEMROOT','SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LOCALAPPDATA','APPDATA','COMSPEC','ComSpec','PATHEXT','LANG','LC_ALL','CI']);
 return {...Object.fromEntries(Object.entries(parent).filter(([k])=>allowed.has(k))),CI:'1',EXPO_NO_DOTENV:'1',EXPO_NO_TELEMETRY:'1',...config.publicEnv};
}
