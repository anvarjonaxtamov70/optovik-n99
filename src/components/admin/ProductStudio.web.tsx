import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {useT} from '../../i18n';
import {colors} from '../../theme/tokens';
import {STUDIO_SOURCE_LIMITS,studioImageMime,type StudioFormat,type StudioTemplate} from '../../domain/productStudioArtwork';
import {prepareStudioAnalysis,renderStudioArtwork} from '../../lib/productStudioCanvas.web';
import {createStudioCutoutEngine} from '../../lib/productStudioCutout.web';

import {analyzeStudioPhoto,studioAnalysisEnabled} from '../../lib/productStudioAnalysis.web';
import type {StudioAnalysis,ProductStudioProps} from '../../domain/productStudioDraft';
const copy={
 uz:{title:'AI Product Studio',open:'Studiyani ochish',close:'Yopish',intro:'Mahsulot rasmini reklama uchun tayyorlang. Hozircha matnlar qo‘lda tasdiqlanadi.',photo:'Mahsulot rasmini tanlang',name:'Reklamadagi mahsulot nomi',model:'Avtomobil modeli',fit:'Avtomobilga mosligini tekshirdim',review:'Nom va ma’lumotlarni tekshirdim',format:'Rasm formati',style:'Reklama uslubi',cutout:'AI yordamida fonni o‘chirish (sinov)',cutoutNote:'Mahalliy model fayllari kerak. Ishlamasa ushbu tanlovni o‘chirib, oddiy rasm bilan davom eting.',generate:'Reklamaga tayyorlash',working:'Rasm tayyorlanmoqda…',cancel:'Bekor qilish',preview:'Tayyor reklama',download:'PNG yuklab olish',manual:'Natijani tekshiring. Bu reklama avtomatik katalogga saqlanmaydi.',source:'JPG, PNG, WebP · 15 MB gacha',badFile:'Rasm formati yoki hajmi mos emas.',badSize:'Rasm juda katta yoki o‘lchami mos emas.',badText:'Matn juda uzun yoki to‘ldirilmagan. Matnni qisqartiring.',failed:'Rasm tayyorlanmadi. Boshqa rasm tanlang yoki qayta urinib ko‘ring.',maskFailed:'AI fonni ajrata olmadi. Model fayllarini tekshiring yoki fonni o‘chirishni bekor qiling.',cancelled:'Jarayon bekor qilindi.',local:'Mahalliy rejim · AI tahlili hali ulanmagan'},
 ru:{title:'AI Product Studio',open:'Открыть студию',close:'Закрыть',intro:'Подготовьте рекламное фото товара. Пока данные подтверждаются вручную.',photo:'Выберите фото товара',name:'Название товара на рекламе',model:'Модель автомобиля',fit:'Совместимость проверена',review:'Название и данные проверены',format:'Формат изображения',style:'Стиль рекламы',cutout:'Удаление фона с ИИ (тест)',cutoutNote:'Нужны локальные файлы модели. При ошибке отключите опцию и используйте исходное фото.',generate:'Подготовить рекламу',working:'Подготовка изображения…',cancel:'Отмена',preview:'Готовая реклама',download:'Скачать PNG',manual:'Проверьте результат. Реклама не сохраняется в каталог автоматически.',source:'JPG, PNG, WebP · до 15 МБ',badFile:'Недопустимый формат или размер файла.',badSize:'Недопустимые размеры изображения.',badText:'Проверьте данные или сократите текст.',failed:'Не удалось подготовить фото. Выберите другое фото или повторите попытку.',maskFailed:'ИИ не смог отделить фон. Проверьте файлы модели или отключите эту опцию.',cancelled:'Операция отменена.',local:'Локальный режим · анализ ИИ ещё не подключён'}
};
const base:CSSProperties={fontFamily:'Manrope_500Medium, Arial, sans-serif',fontSize:14,lineHeight:1.5,color:colors.ink};
const button:CSSProperties={...base,padding:'12px 16px',borderRadius:12,borderWidth:1,borderStyle:'solid',borderColor:'#bdd6e9',background:'#fff',cursor:'pointer',fontFamily:'Manrope_700Bold, Arial, sans-serif',fontWeight:600,minHeight:44};
const primary:CSSProperties={...button,background:'linear-gradient(180deg,#3A8DD0,#1D68A6)',color:'#fff',borderColor:colors.primary};
const field:CSSProperties={...base,boxSizing:'border-box',width:'100%',border:'1px solid #c7dbe9',borderRadius:10,padding:12,background:'#fff'};
const row:CSSProperties={display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'};
const stack:CSSProperties={display:'grid',gap:8};
function message(e:unknown,c:typeof copy.uz){
 const code=e instanceof Error?e.message:'';
 if(code==='studio-cancelled')return c.cancelled;
 if(code==='studio-source-type'||code==='studio-source-size')return c.badFile;
 if(code==='studio-source-dimensions')return c.badSize;
 if(['studio-review-required','studio-product-name-required','studio-model-required','studio-artwork-text-too-long'].includes(code))return c.badText;
 if(/studio-(mask|model|cutout|browser)/.test(code))return c.maskFailed;
 return c.failed;
}
export function ProductStudio({nomi,model,images,imageLimit,blocked,onAttach}:ProductStudioProps){
 const {lang}=useT(),c=copy[lang];
 const labels=lang==='uz'?{title:'AI reklama studiyasi',choose:'Rasm tanlash',empty:'Rasm tanlanmagan',original:'Asl rasm',result:'Natija',step1:'1. Rasm va tahlil',step2:'2. Matn va dizayn',step3:'3. Tayyor reklama',pending:'Rasm tayyorlanganda shu yerda chiqadi',premium:'Premium',classic:'Klassik',cinematic:'Kinematik',provider:'Gemini · sinov muhiti',nameUz:'Nomi (UZ)',nameRu:'Nomi (RU)',brand:'Brend',article:'Artikul',fit:'Moslik tavsiyasi',descUz:'Tavsif (UZ)',descRu:'Tavsif (RU)',noName:'Bu tilda nom yo‘q. Qo‘lda yozing.',blocked:'Katalogga yuklash hozir mavjud emas. PNG faylni saqlashingiz mumkin.',plain:'Asl fon saqlanadi',cutout:'Fon olib tashlanadi',analysis:'AI tahlil',manual:'Qo‘lda tahrirlash'}:{title:'Студия рекламы с ИИ',choose:'Выбрать фото',empty:'Фото не выбрано',original:'Исходное фото',result:'Результат',step1:'1. Фото и анализ',step2:'2. Текст и дизайн',step3:'3. Готовая реклама',pending:'Здесь появится готовое изображение',premium:'Премиум',classic:'Классика',cinematic:'Кинематографический',provider:'Gemini · тестовая среда',nameUz:'Название (UZ)',nameRu:'Название (RU)',brand:'Бренд',article:'Артикул',fit:'Предполагаемая совместимость',descUz:'Описание (UZ)',descRu:'Описание (RU)',noName:'Нет названия на этом языке. Введите вручную.',blocked:'Загрузка в каталог пока недоступна. Можно скачать PNG.',plain:'Исходный фон сохраняется',cutout:'Фон будет удалён',analysis:'Анализ ИИ',manual:'Ручное редактирование'};
 const words=lang==='uz'?{analyze:'AI bilan tahlil qilish',consent:'Rasm Gemini xizmatiga yuboriladi. Faqat shaxsiy ma’lumotsiz mahsulot rasmini tanlang.',draft:'AI tavsiyasi — tekshirilmagan',apply:'Nom va modelni reklama formasiga olish',quota:'Qolgan sinov limiti',attach:'Katalog formasiga biriktirish',attached:'Rasm formaga biriktirildi. Mahsulotni saqlashni unutmang.',attachFailed:'Biriktirib bo‘lmadi. Rasm limiti yoki yuklash sozlamalarini tekshiring.',analysisFailed:'AI tahlili ishlamadi. Qo‘lda davom etishingiz mumkin.',limited:'AI so‘rov limiti yoki vaqtinchalik cheklov.'}:{analyze:'Анализировать с ИИ',consent:'Фото отправляется в Gemini. Используйте только товарные фото без личных данных.',draft:'Предложение ИИ — не проверено',apply:'Перенести название и модель в рекламу',quota:'Остаток тестового лимита',attach:'Добавить в форму товара',attached:'Фото добавлено в форму. Сохраните товар.',attachFailed:'Не удалось добавить фото. Проверьте лимит и настройки загрузки.',analysisFailed:'Анализ не удался. Продолжите вручную.',limited:'Лимит ИИ или временное ограничение.'};
 const [open,setOpen]=useState(false),[source,setSource]=useState<File|null>(null);
 const [name,setName]=useState(''),[car,setCar]=useState(''),[fit,setFit]=useState(false),[review,setReview]=useState(false);
 const [template,setTemplate]=useState<StudioTemplate>('premium'),[format,setFormat]=useState<StudioFormat>('square');
 const [cutout,setCutout]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[preview,setPreview]=useState('');
 const [sourcePreview,setSourcePreview]=useState('');
 const fileInput=useRef<HTMLInputElement>(null);
 const [analysis,setAnalysis]=useState<StudioAnalysis|null>(null),[artwork,setArtwork]=useState<Blob|null>(null),[attaching,setAttaching]=useState(false),[attachedUrl,setAttachedUrl]=useState('');
 const active=useRef<AbortController|null>(null),engine=useRef<ReturnType<typeof createStudioCutoutEngine>|null>(null),url=useRef(''),sourceUrl=useRef('');
 useEffect(()=>()=>{active.current?.abort();active.current=null;engine.current?.dispose();engine.current=null;if(url.current)URL.revokeObjectURL(url.current);url.current='';if(sourceUrl.current)URL.revokeObjectURL(sourceUrl.current);sourceUrl.current='';},[]);
 function clearSource(){if(sourceUrl.current)URL.revokeObjectURL(sourceUrl.current);sourceUrl.current='';setSourcePreview('');setSource(null);}
 function clearPreview(){if(url.current)URL.revokeObjectURL(url.current);url.current='';setPreview('');setArtwork(null);setAttachedUrl('');}
 function resetReview(){setReview(false);setFit(false);clearPreview();setError('');}
 function show(){setName(nomi);setCar(model);resetReview();setOpen(true);}
 function hide(){if(active.current||attaching)return;clearPreview();setAnalysis(null);engine.current?.dispose();engine.current=null;clearSource();setOpen(false);setError('');}
 async function choose(file:File|null){
  if(active.current||attaching)return;
  resetReview();setAnalysis(null);clearSource();
  if(!file)return;
  const controller=new AbortController();active.current=controller;setBusy(true);
  try{
   if(file.size<1||file.size>STUDIO_SOURCE_LIMITS.bytes)throw Error('studio-source-size');
   const mime=studioImageMime(new Uint8Array(await file.slice(0,12).arrayBuffer()));
   if(!mime||(file.type&&file.type!==mime))throw Error('studio-source-type');
   if(active.current===controller&&!controller.signal.aborted){sourceUrl.current=URL.createObjectURL(file);setSourcePreview(sourceUrl.current);setSource(file);}
  }catch(e){if(active.current===controller)setError(message(e,c));}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 async function generate(){
  if(!source||active.current||!review||attaching)return;
  clearPreview();setError('');
  const controller=new AbortController();active.current=controller;setBusy(true);
  try{
   let photo:Blob=source;
   if(cutout){engine.current??=createStudioCutoutEngine();photo=await engine.current.removeBackground(source,controller.signal);}
   const blob=await renderStudioArtwork(photo,{approved:review,nomi:name,model:car,fitmentConfirmed:fit,template,format},{signal:controller.signal,transparentCutout:cutout});
   if(active.current!==controller||controller.signal.aborted)return;
   url.current=URL.createObjectURL(blob);setPreview(url.current);setArtwork(blob);
  }catch(e){if(active.current===controller)setError(message(e,c));}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 async function analyze(){
  if(!source||active.current||!studioAnalysisEnabled||attaching)return;
  resetReview();setAnalysis(null);
  const controller=new AbortController();active.current=controller;setBusy(true);
  try{
   const png=await prepareStudioAnalysis(source,controller.signal);
   const result=await analyzeStudioPhoto(png,controller.signal);
   if(active.current===controller&&!controller.signal.aborted){setAnalysis(result);const suggested=lang==='ru'?result.draft.nomiRu:result.draft.nomi;if(suggested)setName(suggested);if(result.draft.modelSuggestion)setCar(result.draft.modelSuggestion);}
  }catch(e){if(active.current===controller){const code=e instanceof Error?e.message:'';setError(code==='studio-cancelled'?c.cancelled:/limit|cooldown|quota/.test(code)?words.limited:words.analysisFailed);}}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 async function attach(){
  if(!artwork||!preview||blocked||attaching||busy||images.length>=imageLimit||attachedUrl)return;
  setAttaching(true);setError('');
  try{setAttachedUrl(await onAttach(artwork));}catch{setError(words.attachFailed);}
  finally{setAttaching(false);}
 }
 const localModel=typeof window!=='undefined'&&['localhost','127.0.0.1','[::1]'].includes(window.location.hostname);
 return <section aria-label={labels.title} style={{...base,background:'#fff',border:'1px solid '+colors.line,borderRadius:20,padding:20,display:'grid',gap:18,minWidth:0,boxShadow:'0 5px 20px rgba(15,35,56,.05)'}}>
  <div style={{...row,justifyContent:'space-between'}}>
   <div style={{...row,gap:12}}><span aria-hidden="true" style={{display:'grid',placeItems:'center',width:44,height:44,borderRadius:14,background:colors.tint,color:colors.primary,fontSize:26}}>✦</span><div style={{display:'grid',gap:3}}><strong style={{fontSize:20,fontFamily:'Manrope_700Bold, Arial, sans-serif'}}>{labels.title}</strong><span style={{fontSize:12,color:colors.muted}}>{studioAnalysisEnabled?labels.provider:c.local}</span></div></div>
   <button type="button" style={open?button:primary} disabled={busy||attaching} onClick={open?hide:show}>{open?c.close:c.open}</button>
  </div>
  {open&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%, 290px),1fr))',gap:20,alignItems:'start'}}>
   <div style={{display:'grid',gap:16,minWidth:0}}>
    <strong>{labels.step1}</strong>
    <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={busy||attaching} onChange={e=>{const file=e.currentTarget.files?.[0]??null;e.currentTarget.value='';void choose(file);}}/>
    <button type="button" onClick={()=>fileInput.current?.click()} disabled={busy||attaching} style={{...button,borderStyle:'dashed',borderColor:colors.primary,background:colors.surfaceAlt,padding:14,display:'grid',justifyItems:'center',gap:8}}>
     {sourcePreview?<img src={sourcePreview} alt={labels.original} style={{maxWidth:'100%',height:112,objectFit:'contain',borderRadius:8}}/>:<span style={{fontSize:30,color:colors.primary}}>＋</span>}
     <span>{labels.choose}</span><small style={{fontWeight:400,overflowWrap:'anywhere'}}>{source?source.name:c.source}</small>
    </button>
    {studioAnalysisEnabled&&<><small style={{color:colors.muted}}>{words.consent}</small><button type="button" style={primary} disabled={busy||attaching||!source} onClick={()=>void analyze()}>{words.analyze}</button></>}
    {analysis&&<div style={{...stack,background:colors.surfaceAlt,padding:12,borderRadius:12}}><strong>{words.draft}</strong>{[[labels.nameUz,analysis.draft.nomi],[labels.nameRu,analysis.draft.nomiRu],[labels.brand,analysis.draft.brend],[labels.article,analysis.draft.artikul],[labels.fit,analysis.draft.modelSuggestion],[labels.descUz,analysis.draft.tavsifUz],[labels.descRu,analysis.draft.tavsifRu]].filter(([,v])=>Boolean(v)).map(([label,v])=><div key={label}><small style={{color:colors.muted}}>{label}</small><div>{v}</div></div>)}<small>{words.quota}: {analysis.quota.remainingAdmin} / {analysis.quota.remainingGlobal}</small>{lang==='ru'&&!analysis.draft.nomiRu&&<small>{labels.noName}</small>}<button type="button" style={button} disabled={busy||attaching} onClick={()=>{const v=lang==='ru'?analysis.draft.nomiRu:analysis.draft.nomi;if(v)setName(v);else setName('');if(analysis.draft.modelSuggestion)setCar(analysis.draft.modelSuggestion);resetReview();}}>{words.apply}</button></div>}
    <strong>{labels.step2}</strong>
    <label style={stack}>{c.name}<input style={field} value={name} maxLength={160} disabled={busy||attaching} onChange={e=>{setName(e.target.value);resetReview();}}/></label>
    <label style={stack}>{c.model}<input style={field} value={car} maxLength={300} disabled={busy||attaching} onChange={e=>{setCar(e.target.value);resetReview();}}/></label>
    <label style={row}><input type="checkbox" checked={fit} disabled={busy||attaching||!car.trim()} onChange={e=>{setFit(e.target.checked);setReview(false);clearPreview();}}/>{c.fit}</label>
    <strong>{c.style}</strong>
    <div style={row}>{(['premium','classic','cinematic'] as const).map(v=><button key={v} type="button" aria-pressed={template===v} disabled={busy||attaching} style={template===v?primary:button} onClick={()=>{setTemplate(v);clearPreview();}}>{labels[v]}</button>)}</div>
    <div style={row}>{(['square','portrait'] as const).map(v=><button key={v} type="button" aria-pressed={format===v} disabled={busy||attaching} style={format===v?primary:button} onClick={()=>{setFormat(v);clearPreview();}}>{v==='square'?'1080 × 1080':'1080 × 1350'}</button>)}</div>
    {localModel&&<><label style={row}><input type="checkbox" checked={cutout} disabled={busy||attaching} onChange={e=>{setCutout(e.target.checked);clearPreview();}}/>{c.cutout}</label><small style={{color:colors.muted}}>{c.cutoutNote}</small></>}
    <label style={row}><input type="checkbox" checked={review} disabled={busy||attaching} onChange={e=>{setReview(e.target.checked);clearPreview();}}/>{c.review}</label>
    <button type="button" style={{...primary,opacity:busy||attaching||!source||!review||!name.trim()?0.6:1}} disabled={busy||attaching||!source||!review||!name.trim()} onClick={()=>void generate()}>{busy?c.working:c.generate}</button>
    {busy&&<button type="button" style={button} onClick={()=>active.current?.abort()}>{c.cancel}</button>}
    {error&&<div role="alert" style={{color:'#a52c2c'}}>{error}</div>}
   </div>
   <div style={{display:'grid',gap:12,minWidth:0}}>
    <strong>{labels.step3}</strong>
    <div style={{background:colors.surfaceAlt,border:'1px solid '+colors.line,borderRadius:16,minHeight:240,padding:12,display:'grid',placeItems:'center'}}>
     {preview?<img src={preview} alt={c.preview} style={{width:'100%',maxHeight:560,objectFit:'contain',borderRadius:10}}/>:<span style={{textAlign:'center',color:colors.muted}}>{labels.pending}</span>}
    </div>
    <small style={{color:colors.muted}}>{cutout?labels.cutout:labels.plain} · {format==='square'?'1080 × 1080':'1080 × 1350'}</small>
    {preview&&<div style={stack}><small>{c.manual}</small><a style={{...button,textAlign:'center',textDecoration:'none'}} href={preview} download="optovik-n99-reklama.png">{c.download}</a>{blocked&&<small>{labels.blocked}</small>}{attachedUrl?<small role="status">{images.includes(attachedUrl)?words.attached:words.attachFailed}</small>:<button type="button" style={{...primary,opacity:blocked?0.55:1}} disabled={blocked||busy||attaching||images.length>=imageLimit} onClick={()=>void attach()}>{attaching?c.working:words.attach}</button>}</div>}
   </div>
  </div>}
 </section>;
}
