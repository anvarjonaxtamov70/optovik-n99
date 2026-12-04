import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAdminShell } from '../../components/admin/AdminShell';
import { Button } from '../../components/ui/Button';
import { Card, Chip, Checkbox, Pill } from '../../components/ui/Controls';
import { Field } from '../../components/ui/Field';
import { Header, goBack } from '../../components/ui/Header';
import { Txt } from '../../components/ui/Txt';
import { useT, type TKey } from '../../i18n';
import { useAccount } from '../../state/account';
import { retryCatalog } from '../../state/catalog';
import { fiscalTestBuild } from '../../lib/orderBackend';
import { candidateCatalog } from '../../lib/candidateData';
import { confirmAsync } from '../../lib/confirm';
import { clearPendingBatch, emptyFiscalForm, fiscalForm, fiscalId, fiscalRequest, loadPendingBatch, parseFiscalForm, pickedProduct, savePendingBatch, type Batch, type FiscalForm, type FiscalRecord, type FiscalRole, type Preview, type Selection, type Summary, type Template } from '../../lib/fiscalAdmin';
import type { Product } from '../../domain/products';
import { colors, gradients, radius } from '../../theme/tokens';

const stateKey:Record<Template['state'],TKey>={draft:'fiscal.draft',approved:'fiscal.approved',retired:'fiscal.retired'};
const tone={draft:'warning',approved:'success',retired:'muted'} as const;
const summaryKeys: [keyof Summary,TKey][]=[['ready','fiscal.ready'],['alreadyMatched','fiscal.matched'],['conflict','fiscal.conflict'],['missing','fiscal.missing'],['archived','fiscal.archived'],['stale','fiscal.stale'],['invalid','fiscal.invalid']];
type Page={items:FiscalRecord[];next:string|null};
type History={template:Template;at:number;actorId:string;action:string};

export default function AdminFiscal(){
 const {uid}=useAccount();const {t}=useT();const {sidebar}=useAdminShell();
 if(!fiscalTestBuild||!uid)return <View style={s.root}><Header title={t('fiscal.title')} back={!sidebar} onBack={()=>goBack('/admin')}/><Card style={s.unavailable}><Txt>{t('fiscal.disabled')}</Txt></Card></View>;
 return <Workspace key={uid} uid={uid}/>;
}
function Workspace({uid}:{uid:string}){
 const {t,lang,setLang}=useT();const {sidebar}=useAdminShell();const {width}=useWindowDimensions();const insets=useSafeAreaInsets();
 const wide=width-(sidebar?248:0)>=860;
 const [role,setRole]=useState<FiscalRole|null>(null),[records,setRecords]=useState<FiscalRecord[]>([]),[cursor,setCursor]=useState<string|null>(null);
 const [active,setActive]=useState<Template|null>(null),[editing,setEditing]=useState(false),[form,setForm]=useState<FiscalForm>(emptyFiscalForm);
 const [query,setQuery]=useState(''),[filter,setFilter]=useState<'all'|Template['state']>('all'),[approval,setApproval]=useState('');
 const [products,setProducts]=useState<Product[]>([]),[productQuery,setProductQuery]=useState(''),[picked,setPicked]=useState<string[]>([]);
 const [preview,setPreview]=useState<{selection:Selection;result:Preview}|null>(null);
 const [pending,setPending]=useState<Batch|null>(null),[history,setHistory]=useState<History|null>(null),[historyRev,setHistoryRev]=useState('');
 const [busy,setBusy]=useState(false),[message,setMessage]=useState<{key:TKey;error:boolean}|null>(null);
 const lock=useRef(false);const mounted=useRef(true);
 const perform=useCallback(async(task:()=>Promise<void>)=>{
  if(lock.current)return;lock.current=true;setBusy(true);setMessage(null);
  try{await task();}catch{if(mounted.current)setMessage({key:'fiscal.error',error:true});}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 },[]);
 const readPage=useCallback(async(next:string|null)=>{
  const page=await fiscalRequest<Page>('list',{limit:20,cursor:next},uid);
  if(!Array.isArray(page.items)||page.items.length>20||!(page.next===null||typeof page.next==='string')||page.items.some(x=>!x?.template?.id||!stateKey[x.template.state]))throw Error('Invalid list');
  setRecords(old=>next?[...old.filter(x=>!page.items.some(p=>p.template.id===x.template.id)),...page.items]:page.items);
  setCursor(page.next);
 },[uid]);
 const reload=useCallback(async()=>{
  const stored=await loadPendingBatch(uid);setPending(stored);
  const current=await fiscalRequest<FiscalRole>('role',{},uid);
  if(typeof current.editor!=='boolean'||typeof current.reviewer!=='boolean'||(!current.editor&&!current.reviewer))throw Error('Invalid role');
  await readPage(null);setRole(current);
 },[uid,readPage]);
 useEffect(()=>{mounted.current=true;void perform(reload);return()=>{mounted.current=false;};},[perform,reload]);
 const resetSelection=()=>{setPicked([]);setPreview(null);setProducts([]);setProductQuery('');setHistory(null);setHistoryRev('');setApproval('');};
 const select=(template:Template)=>{if(busy||pending)return;setActive(template);setEditing(false);setForm(fiscalForm(template));resetSelection();};
 const newTemplate=()=>{setActive(null);setEditing(true);setForm(emptyFiscalForm());resetSelection();};
 const updateForm=(key:keyof FiscalForm,value:string)=>setForm(old=>({...old,[key]:value}));
 const mutate=async(body:unknown)=>{
  const result=await fiscalRequest<FiscalRecord>('mutate',body,uid);
  if(!result?.template?.id||!stateKey[result.template.state])throw Error('Invalid template acknowledgement');
  setActive(result.template);setEditing(false);setForm(fiscalForm(result.template));resetSelection();
  await readPage(null);setMessage({key:'fiscal.success',error:false});
 };
 const save=()=>void perform(async()=>{
  const data=parseFiscalForm(form);if(!data){setMessage({key:'fiscal.formInvalid',error:true});return;}
  await mutate(active?{action:'revise',id:active.id,expectedRevision:active.revision,data}:{action:'create',id:fiscalId(),expectedRevision:null,data});
 });
 const approve=()=>{if(!active||!approval.trim())return;void perform(()=>mutate({action:'approve',id:active.id,expectedRevision:active.revision,approvalRef:approval.trim()}));};
 const retire=()=>{if(!active)return;void perform(async()=>{
  if(await confirmAsync(t('fiscal.retire'),t('fiscal.retireConfirm'),{ok:t('fiscal.retire'),cancel:t('common.cancel'),destructive:true}))await mutate({action:'retire',id:active.id,expectedRevision:active.revision});
 });};
 const loadProducts=()=>void perform(async()=>{setPreview(null);setPicked([]);setProducts(await candidateCatalog(uid));});
 const filtered=useMemo(()=>records.filter(({template:x})=>(filter==='all'||x.state===filter)&&[x.label,x.fiscal.mxik].some(v=>v.toLowerCase().includes(query.trim().toLowerCase()))),[records,filter,query]);
 const visibleProducts=useMemo(()=>products.filter(p=>[p.nomi,p.artikul??''].some(v=>v.toLowerCase().includes(productQuery.trim().toLowerCase()))),[products,productQuery]);
 const toggle=(id:string)=>{if(busy||pending)return;setPreview(null);setPicked(prev=>prev.includes(id)?prev.filter(x=>x!==id):prev.length<20?[...prev,id]:prev);};
 const check=()=>void perform(async()=>{
  if(!active||active.state!=='approved'||!picked.length)return;
  const selection:Selection={templateId:active.id,expectedTemplateRevision:active.revision,products:picked.map(id=>{const p=products.find(x=>x.id===id);if(!p)throw Error('Missing product');return pickedProduct(p);})};
  const result=await fiscalRequest<Preview>('preview',selection,uid);
  if(typeof result.safe!=='boolean'||result.templateRevision!==active.revision||result.summary?.requested!==picked.length||summaryKeys.some(([k])=>!Number.isSafeInteger(result.summary[k])||result.summary[k]<0))throw Error('Invalid preview');
  setPreview({selection,result});
 });
 const submitBatch=async(batch:Batch)=>{
  try{
   const result=await fiscalRequest<{safe:boolean;replayed:boolean;applied:unknown[]}>('apply',batch,uid);
   if(result.safe!==true||typeof result.replayed!=='boolean'||!Array.isArray(result.applied)||result.applied.length>batch.products.length)throw Error('Invalid apply acknowledgement');
   await clearPendingBatch(uid);setPending(null);setPreview(null);setPicked([]);setProducts([]);retryCatalog();
   setMessage({key:result.replayed?'fiscal.retrySafe':'fiscal.success',error:false});
  }catch(e){
   const reason=(e as {candidateError?:string})?.candidateError;
   // Explicit rejection means no batch was committed by this request.
   // Unknown or permission errors keep the exact request for reconciliation.
   if(reason==='fiscal-assignment-conflict'||reason==='fiscal-template-conflict'||reason==='invalid-fiscal-product'){
    await clearPendingBatch(uid);setPending(null);setPreview(null);setPicked([]);setProducts([]);setMessage({key:'fiscal.blocked',error:true});
   }else setMessage({key:'fiscal.pending',error:true});
  }
 };
 const apply=()=>void perform(async()=>{
  if(!preview?.result.safe||pending)return;
  if(!await confirmAsync(t('fiscal.apply'),t('fiscal.applyConfirm'),{ok:t('fiscal.apply'),cancel:t('common.cancel')}))return;
  const batch={...preview.selection,batchId:fiscalId()};
  await savePendingBatch(uid,batch);setPending(batch);await submitBatch(batch);
 });
 const readHistory=()=>void perform(async()=>{
  if(!active||!/^\d+$/.test(historyRev)||!Number.isSafeInteger(Number(historyRev))||Number(historyRev)<1)return;
  const result=await fiscalRequest<{history:History|null}>('history',{id:active.id,revision:Number(historyRev)},uid);
  setHistory(result.history);if(!result.history)setMessage({key:'fiscal.missing',error:true});
 });
 const disabled=busy||!!pending;
 return <View style={s.root}>
  <Header title={t('fiscal.title')} back={!sidebar} onBack={()=>goBack('/admin')}/>
  <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.body,wide&&s.wide,{paddingBottom:insets.bottom+30}]}>
   <LinearGradient colors={gradients.brand} style={s.hero}>
    <Txt variant="tiny" color={colors.onBrandMuted}>{t('fiscal.test')}</Txt>
    <Txt variant="title" color={colors.white}>{t('fiscal.title')}</Txt>
    <Txt color={colors.onBrandMuted}>{t('fiscal.subtitle')}</Txt>
    <View style={s.wrap}>{(['uz','ru'] as const).map(value=><Chip key={value} label={t(value==='uz'?'lang.uz':'lang.ru')} selected={lang===value} onPress={()=>setLang(value)}/>)}</View>
   </LinearGradient>
   {message?<Card style={message.error?s.error:s.success}><Txt color={message.error?colors.sale:colors.success}>{t(message.key)}</Txt></Card>:null}
   {pending?<Card style={s.gap}><Pill text={t('fiscal.pending')} tone="warning"/><Txt variant="small" selectable>{t('fiscal.batchId')}: {pending.batchId}</Txt><Button title={t('fiscal.retryBatch')} loading={busy} disabled={!role?.editor} onPress={()=>void perform(()=>submitBatch(pending))}/></Card>:null}
   {!role?<Card style={s.gap}><Txt>{t(busy?'fiscal.loading':'fiscal.access')}</Txt><Button title={t('fiscal.refresh')} loading={busy} onPress={()=>void perform(reload)}/></Card>:<>
    <View style={s.wrap}>{role.editor?<Pill text={t('fiscal.editor')}/>:null}{role.reviewer?<Pill text={t('fiscal.reviewer')} tone="success"/>:null}</View>
    <View style={[s.columns,wide&&s.columnsWide]}>
     <View style={[s.column,wide&&s.left]}>
      <Card style={s.gap}>
       <Txt variant="h2">{t('fiscal.list')}</Txt>
       <Txt variant="small">{t('fiscal.shown',{n:records.length})}</Txt>
       <Field label={t('fiscal.search')} icon="search-outline" value={query} onChangeText={setQuery}/>
       <View style={s.wrap}>{(['all','draft','approved','retired'] as const).map(value=><Chip key={value} label={value==='all'?t('fiscal.list'):t(stateKey[value])} selected={filter===value} onPress={()=>setFilter(value)}/>)}</View>
       {role.editor?<Button title={t('fiscal.new')} icon="add-outline" disabled={disabled} onPress={newTemplate}/>:null}
       <Button title={t('fiscal.refresh')} variant="secondary" disabled={disabled} onPress={()=>void perform(async()=>{setActive(null);setEditing(false);resetSelection();await reload();})}/>
      </Card>
      {filtered.length?filtered.map(({template:x})=><Card key={x.id} style={[s.gap,active?.id===x.id?s.selected:null]}>
       <View style={s.wrap}><Pill text={t(stateKey[x.state])} tone={tone[x.state]}/><Pill text={t('fiscal.revision',{n:x.revision})} tone="muted"/></View>
       <Txt variant="h3">{x.label}</Txt><Txt variant="small" selectable>{x.fiscal.mxik}</Txt>
       <Button title={x.label} accessibilityLabel={x.label} variant="secondary" disabled={disabled} onPress={()=>select(x)}/>
      </Card>):<Card><Txt variant="small">{t('fiscal.empty')}</Txt></Card>}
      {cursor!==null?<Button title={t('fiscal.more')} variant="secondary" disabled={disabled} onPress={()=>void perform(()=>readPage(cursor))}/>:null}
     </View>
     <View style={s.column}>
      {editing?<Card style={s.gap}>
       <Txt variant="h2">{t(active?'fiscal.revise':'fiscal.new')}</Txt>
       <Txt variant="small">{t('fiscal.reviewNote')}</Txt>
       {([['label','fiscal.label',160],['sourceRef','fiscal.source',300],['mxik','fiscal.mxik',17],['packageCode','fiscal.package',10],['vat','fiscal.vat',2],['units','fiscal.units',16]] as const).map(([key,label,max])=><Field key={key} label={t(label)} value={form[key]} maxLength={max} editable={!disabled} keyboardType={key==='label'||key==='sourceRef'?'default':'number-pad'} onChangeText={value=>updateForm(key,value)}/>)}
       <Button title={t('fiscal.save')} loading={busy} disabled={disabled||!parseFiscalForm(form)} onPress={save}/>
       <Button title={t('common.cancel')} variant="ghost" disabled={disabled} onPress={()=>setEditing(false)}/>
      </Card>:active?<Card style={s.gap}>
       <View style={s.wrap}><Pill text={t(stateKey[active.state])} tone={tone[active.state]}/><Pill text={t('fiscal.revision',{n:active.revision})} tone="muted"/></View>
       <Txt variant="h2">{active.label}</Txt>
       {([['fiscal.mxik',active.fiscal.mxik],['fiscal.package',active.fiscal.packageCode],['fiscal.vat',String(active.fiscal.vatPercent)],['fiscal.units',active.fiscal.units===undefined?'—':String(active.fiscal.units)],['fiscal.source',active.sourceRef]] as [TKey,string][]).map(([key,value])=><View key={key} style={s.metric}><Txt variant="label">{t(key)}</Txt><Txt variant="bodyStrong" selectable>{value}</Txt></View>)}
       {active.approval?<Txt variant="small">{t('fiscal.approval')}: {active.approval.approvalRef}</Txt>:null}
       {role.editor&&active.state!=='retired'?<><Button title={t('fiscal.revise')} variant="secondary" disabled={disabled} onPress={()=>{setEditing(true);setPreview(null);}}/><Button title={t('fiscal.retire')} variant="ghost" disabled={disabled} onPress={retire}/></>:null}
       {role.reviewer&&active.state==='draft'?(active.authorId===uid?<Txt variant="small">{t('fiscal.self')}</Txt>:<><Field label={t('fiscal.approval')} value={approval} maxLength={160} editable={!disabled} onChangeText={setApproval}/><Button title={t('fiscal.approve')} disabled={disabled||!approval.trim()} onPress={approve}/></>):null}
      </Card>:<Card><Txt>{t('fiscal.pick')}</Txt></Card>}
      {active&&!editing?<Card style={s.gap}><Txt variant="h3">{t('fiscal.history')}</Txt><Field label={t('fiscal.historyVersion')} value={historyRev} onChangeText={setHistoryRev} keyboardType="number-pad"/><Button title={t('fiscal.historyLoad')} variant="secondary" disabled={disabled||!historyRev} onPress={readHistory}/>{history?<View style={s.gap}><Pill text={t(stateKey[history.template.state])}/><Txt variant="small">{t('fiscal.revision',{n:history.template.revision})}</Txt><Txt>{history.template.label}</Txt><Txt variant="small" selectable>{history.template.fiscal.mxik} · {history.template.fiscal.packageCode} · {history.template.fiscal.vatPercent}%</Txt></View>:null}</Card>:null}
      {active?.state==='approved'&&!editing&&role.editor?<Card style={s.gap}>
       <Txt variant="h2">{t('fiscal.assign')}</Txt>
       <Button title={t('fiscal.refresh')+' · '+t('fiscal.products')} variant="secondary" disabled={disabled} onPress={loadProducts}/>
       <Field label={t('fiscal.productSearch')} value={productQuery} onChangeText={setProductQuery}/>
       <Txt variant="smallStrong">{t('fiscal.selected',{n:picked.length})}</Txt>
       {visibleProducts.length?visibleProducts.map(p=><View key={p.id} style={s.product}><Checkbox label={p.nomi} checked={picked.includes(p.id)} onPress={()=>toggle(p.id)}/><View style={s.flex}><Txt variant="bodyStrong">{p.nomi}</Txt><Txt variant="small">{p.artikul??p.kategoriya}</Txt></View></View>):<Txt variant="small">{t('fiscal.noneProducts')}</Txt>}
       <Button title={t('fiscal.preview')} variant="secondary" disabled={disabled||!picked.length} onPress={check}/>
       {preview?<View style={s.gap}><Pill text={t(preview.result.safe?'fiscal.ready':'fiscal.blocked')} tone={preview.result.safe?'success':'sale'}/><View style={s.wrap}>{summaryKeys.map(([key,label])=><Pill key={key} text={t(label)+': '+preview.result.summary[key]} tone={key==='ready'||key==='alreadyMatched'?'success':'muted'}/>)}</View><Button title={t('fiscal.apply')} disabled={disabled||!preview.result.safe} onPress={apply}/></View>:null}
      </Card>:null}
     </View>
    </View>
   </>}
  </ScrollView>
 </View>;
}
const s=StyleSheet.create({
 root:{flex:1,backgroundColor:colors.bg},body:{width:'100%',maxWidth:760,alignSelf:'center',padding:16,gap:14},wide:{maxWidth:1240,padding:24,gap:18},
 hero:{borderRadius:radius.xl,padding:22,gap:10},columns:{gap:14},columnsWide:{flexDirection:'row',alignItems:'flex-start',gap:18},column:{flex:1,minWidth:0,gap:12},left:{flex:0.75},
 gap:{gap:12},wrap:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',gap:8},selected:{borderWidth:1,borderColor:colors.primary},
 metric:{backgroundColor:colors.surfaceAlt,padding:12,borderRadius:radius.md,gap:4},product:{flexDirection:'row',alignItems:'center',gap:12,paddingVertical:9,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:colors.line},flex:{flex:1,minWidth:0},
 error:{backgroundColor:colors.saleSoft},success:{backgroundColor:colors.successSoft},unavailable:{margin:16}
});
