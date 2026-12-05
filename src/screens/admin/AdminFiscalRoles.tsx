import { useCallback, useEffect, useRef, useState } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAdminShell } from '../../components/admin/AdminShell';
import { Button } from '../../components/ui/Button';
import { Card, Pill, SwitchRow } from '../../components/ui/Controls';
import { Field } from '../../components/ui/Field';
import { Header, goBack } from '../../components/ui/Header';
import { Txt } from '../../components/ui/Txt';
import { useT, type TKey } from '../../i18n';
import { useAccount } from '../../state/account';
import { confirmAsync } from '../../lib/confirm';
import { fiscalTestBuild } from '../../lib/orderBackend';
import { fiscalRequest, type FiscalRole } from '../../lib/fiscalAdmin';
import { colors, gradients, radius } from '../../theme/tokens';

type Target={targetUid:string;admin:boolean;role:FiscalRole|null;revision:number;updatedAt:number};
const off=():FiscalRole=>({editor:false,reviewer:false});
const validRole=(v:unknown):v is FiscalRole=>!!v&&typeof v==='object'&&typeof (v as FiscalRole).editor==='boolean'&&typeof (v as FiscalRole).reviewer==='boolean';
export default function AdminFiscalRoles(){
 const {uid}=useAccount(),{t}=useT(),{sidebar}=useAdminShell();
 if(!fiscalTestBuild||!uid)return <View style={styles.root}><Header title={t('fiscal.rolesTitle')} back={!sidebar} onBack={()=>goBack('/admin')}/><Card style={styles.inset}><Txt>{t('fiscal.disabled')}</Txt></Card></View>;
 return <Workspace key={uid} uid={uid}/>;
}
function Workspace({uid}:{uid:string}){
 const {t}=useT(),{sidebar}=useAdminShell(),insets=useSafeAreaInsets();
 const [manager,setManager]=useState(false),[busy,setBusy]=useState(false),[query,setQuery]=useState('');
 const [target,setTarget]=useState<Target|null>(null),[role,setRole]=useState<FiscalRole>(off);
 const [message,setMessage]=useState<{key:TKey;error:boolean}|null>(null);
 const lock=useRef(false),mounted=useRef(true);
 const perform=useCallback(async(task:()=>Promise<void>)=>{
  if(lock.current)return;lock.current=true;setBusy(true);setMessage(null);
  try{await task();}catch{if(mounted.current){setTarget(null);setMessage({key:'fiscal.roleConflict',error:true});}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 },[]);
 const checkManager=useCallback(async()=>{
  setManager(false);setTarget(null);
  const response=await fiscalRequest<{manager:boolean}>('manager',{},uid);
  if(response.manager!==true)throw Error('Manager required');
  if(mounted.current)setManager(true);
 },[uid]);
 useEffect(()=>{mounted.current=true;void perform(checkManager);return()=>{mounted.current=false;};},[perform,checkManager]);
 const lookup=()=>void perform(async()=>{
  setTarget(null);setRole(off());
  const requested=query.trim();
  if(!requested||requested===uid)return;
  const result=await fiscalRequest<Target>('role-target',{targetUid:requested},uid);
  if(result.targetUid!==requested||typeof result.admin!=='boolean'||!Number.isSafeInteger(result.revision)||result.revision<0||!(result.role===null||validRole(result.role)))throw Error('Invalid target');
  if(mounted.current){setTarget(result);setRole(result.admin?(result.role??off()):off());}
 });
 const changed=!!target&&(target.role===null?(role.editor||role.reviewer):target.role.editor!==role.editor||target.role.reviewer!==role.reviewer);
 const save=()=>void perform(async()=>{
  if(!manager||!target||target.targetUid!==query.trim()||!changed)return;
  const next=target.admin?{...role}:off();
  if(!await confirmAsync(t('fiscal.saveRole'),t('fiscal.confirmRole')+'\n'+target.targetUid,{ok:t('fiscal.saveRole'),cancel:t('common.cancel')}))return;
  const result=await fiscalRequest<{revision:number;role:FiscalRole;changed:boolean}>('role-change',{targetUid:target.targetUid,expectedRevision:target.revision,expectedRole:target.role,role:next},uid);
  if(result.changed!==true||result.revision!==target.revision+1||!validRole(result.role)||result.role.editor!==next.editor||result.role.reviewer!==next.reviewer)throw Error('Invalid acknowledgement');
  if(mounted.current){setTarget(null);setRole(off());setMessage({key:'fiscal.success',error:false});}
 });
 return <View style={styles.root}>
  <Header title={t('fiscal.rolesTitle')} back={!sidebar} onBack={()=>goBack('/admin')}/>
  <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.body,{paddingBottom:insets.bottom+24}]}>
   <LinearGradient colors={gradients.brand} style={styles.hero}>
    <Txt variant="tiny" color={colors.onBrandMuted}>{t('fiscal.test')}</Txt>
    <Txt variant="title" color={colors.white}>{t('fiscal.rolesTitle')}</Txt>
    <Txt color={colors.onBrandMuted}>{t('fiscal.roleNote')}</Txt>
   </LinearGradient>
   {message?<Card style={message.error?styles.error:styles.success}><Txt color={message.error?colors.sale:colors.success}>{t(message.key)}</Txt></Card>:null}
   {!manager?<Card style={styles.gap}><Txt>{t(busy?'fiscal.loading':'fiscal.managerOnly')}</Txt><Button title={t('fiscal.refresh')} loading={busy} onPress={()=>void perform(checkManager)}/></Card>:<>
    <Card style={styles.gap}>
     <Pill text={t('fiscal.manager')} tone="success"/>
     <Field label={t('fiscal.targetUid')} value={query} maxLength={100} autoCapitalize="none" autoCorrect={false} editable={!busy} onChangeText={value=>{setQuery(value);setTarget(null);setRole(off());}}/>
     <Button title={t('fiscal.findAdmin')} loading={busy} disabled={!query.trim()||query.trim()===uid} onPress={lookup}/>
    </Card>
    {target?<Card style={styles.gap}>
     <Txt variant="h2">{t('fiscal.currentRole')}</Txt><Txt selectable>{target.targetUid}</Txt>
     <Pill text={t('fiscal.revision',{n:target.revision})} tone="muted"/>
     <Txt variant="small">{target.role===null?t('fiscal.noRole'):[target.role.editor?t('fiscal.editor'):null,target.role.reviewer?t('fiscal.reviewer'):null].filter(Boolean).join(' · ')||t('fiscal.revokeRole')}</Txt>
     {!target.admin?<Txt color={colors.sale}>{t('fiscal.targetRemoved')}</Txt>:<>
      <SwitchRow title={t('fiscal.editor')} value={role.editor} onChange={v=>{if(!lock.current)setRole(old=>({...old,editor:v}));}}/>
      <SwitchRow title={t('fiscal.reviewer')} value={role.reviewer} onChange={v=>{if(!lock.current)setRole(old=>({...old,reviewer:v}));}}/>
      <Button title={t('fiscal.revokeRole')} variant="ghost" disabled={busy} onPress={()=>setRole(off())}/>
     </>}
     <Button title={t('fiscal.saveRole')} loading={busy} disabled={!changed} onPress={save}/>
    </Card>:null}
   </>}
  </ScrollView>
 </View>;
}
const styles=StyleSheet.create({root:{flex:1,backgroundColor:colors.bg},body:{width:'100%',maxWidth:760,alignSelf:'center',padding:16,gap:14},hero:{borderRadius:radius.xl,padding:22,gap:10},gap:{gap:12},inset:{margin:16},error:{backgroundColor:colors.saleSoft},success:{backgroundColor:colors.successSoft}});
