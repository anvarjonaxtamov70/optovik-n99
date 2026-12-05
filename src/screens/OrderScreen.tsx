import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Linking, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatDate, OrderTimeline, StatusPill } from '../components/shop/OrderBits';
import { ProductImage } from '../components/shop/ProductImage';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Controls';
import { EmptyState } from '../components/ui/EmptyState';
import { goBack, Header } from '../components/ui/Header';
import { Icon, type IconName } from '../components/ui/Icon';
import { PressableScale } from '../components/ui/PressableScale';
import { Skeleton } from '../components/ui/Skeleton';
import { Txt } from '../components/ui/Txt';
import { distanceKm, formatKm, isValidLatLng, mapUrl, type LatLng } from '../domain/geo';
import { canCustomerCancel, orderNumber, recomputeTotals, type Order } from '../domain/order';
import { displayPhone } from '../domain/phone';
import { useT, type TKey } from '../i18n';
import { parsePaymeCheckout, parsePaymeStatus, type PaymeStatus } from '../domain/paymeClient';
import { candidateRequest, paymeClientBuild, productionPaymeBuild, productionPaymeMerchant, usesFirestoreCandidate } from '../lib/orderBackend';
import { notifyCandidateRefresh } from '../lib/candidateRefresh';
import { confirmAsync } from '../lib/confirm';
import { haptic } from '../lib/haptics';
import { callPhone, openPoint } from '../lib/links';
import { openProduct } from '../lib/nav';
import { useUid } from '../state/account';
import { cart } from '../state/cart';
import { catalogStore, useSettings } from '../state/catalog';
import { cancelMyOrder, useOrder } from '../state/orders';
import { showToast } from '../state/toast';
import { colors, layout, radius } from '../theme/tokens';

export default function OrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const uid = useUid();
  const { order, loading } = useOrder(uid, id);
  const { t } = useT();
  if (!order) {
    return (
      <View style={styles.root}>
        <Header title={t('orders.title')} />
        {loading ? <View style={styles.body}><Skeleton height={220} radius={radius.lg} /><Skeleton height={160} radius={radius.lg} /></View>
          : <EmptyState icon="receipt-outline" title={t('orders.notFound')} text={t('orders.notFoundText')}
              action={{ label: t('orders.title'), onPress: () => goBack('/orders') }} />}
      </View>
    );
  }
  return <OrderView order={order} />;
}

export function OrderView({ order: o, admin }: { order: Order; admin?: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  const { t, money, lang } = useT();
  const settings = useSettings();
  const [busy, setBusy] = useState(false);
  const totals = recomputeTotals(o);
  const { width } = useWindowDimensions();
  // Admin noutbukda: chapda holat va boshqaruv, o'ngda tarkib va ma'lumotlar.
  const wide = !!admin && width >= layout.wide;
  const openItem = (id: string) => (admin ? router.push({ pathname: '/admin/product', params: { id } }) : openProduct(id));
  const point = isValidLatLng(o.yetkazish) ? { lat: o.yetkazish.lat as number, lng: o.yetkazish.lng as number } : null;

  const cancel = async () => {
    const ok = await confirmAsync(t('orders.cancel'), t('orders.cancelConfirm'), { ok: t('common.yes'), cancel: t('common.no'), destructive: true });
    if (!ok) return;
    setBusy(true);
    try { await cancelMyOrder(o); haptic.success(); showToast(t('orders.cancelled'), { kind: 'success' }); } catch { showToast(t('common.error'), { kind: 'error' }); } finally { setBusy(false); }
  };
  const repeat = () => {
    const byId = catalogStore.get().byId;
    let added = 0;
    for (const it of o.items) {
      const p = byId.get(it.id);
      if (p && p.qoldiq > 0) { cart.set(p, Math.min(it.soni, p.qoldiq)); added++; }
    }
    if (added) { haptic.success(); showToast(t('orders.repeated'), { kind: 'success', action: { label: t('product.goToCart'), onPress: () => router.navigate('/cart') } }); }
    else showToast(t('orders.repeatNone'), { kind: 'error' });
  };

  const status = (
    <View>
      <Card style={styles.gap}>
        <View style={styles.row}>
          <Txt variant="h3" style={styles.flex}>{t('orders.status')}</Txt>
          <StatusPill status={o.holat} kind={o.yetkazish.turi} />
        </View>
        <OrderTimeline order={o} />
      </Card>
    </View>
  );
  const paymentCard = o.tolov==='payme' ? <PaymePaymentCard key={o.id} order={o} admin={!!admin}/> : null;
  const contents = (
    <View>
      <Card style={styles.gap}>
        <Txt variant="h3">{t('orders.contents')}</Txt>
        {o.items.map((it) => {
          const p = catalogStore.get().byId.get(it.id);
          return (
            <PressableScale key={it.id} onPress={() => p && openItem(it.id)} disabled={!p} style={styles.item} accessibilityLabel={it.nomi}>
              <ProductImage uri={p?.rasmlar[0]} kategoriya={it.id.split('/')[0]} seed={it.id} style={styles.thumb} iconScale={0.45} />
              <View style={styles.flex}>
                <Txt variant="smallStrong" numberOfLines={2}>{it.nomi}</Txt>
                <Txt variant="tiny">{it.soni} × {money(it.narxi)}</Txt>
              </View>
              <Txt variant="bodyStrong">{money(it.soni * it.narxi)}</Txt>
            </PressableScale>
          );
        })}
        <View style={styles.hr} />
        <Line label={t('cart.goods', { n: totals.soni })} value={money(totals.summa)} />
        <Line label={t('checkout.deliveryFee')} value={o.yetkazish.turi === 'olib' || !o.yetkazishNarxi ? (o.yetkazish.turi === 'olib' ? t('checkout.free') : t('checkout.byAgreement')) : money(o.yetkazishNarxi)} />
        <Line label={t('cart.total')} value={money(totals.jami)} strong />
      </Card>
    </View>
  );
  const details = (
    <View>
      <Card style={styles.gap}>
        <Info icon={o.yetkazish.turi === 'kuryer' ? 'bicycle-outline' : 'storefront-outline'} title={t('orders.delivery')}
          text={o.yetkazish.turi === 'kuryer' ? `${t('checkout.courier')}: ${o.yetkazish.manzil ?? ''}${o.yetkazish.moljal ? ` (${o.yetkazish.moljal})` : ''}` : `${t('checkout.pickup')}: ${settings.address}`} />
        {o.yetkazish.turi === 'kuryer' && point ? <DeliveryPoint point={point} admin={!!admin} /> : null}
        <Info icon="cash-outline" title={t('orders.payment')} text={o.tolov==='payme'?'Payme':t('checkout.cash')} />
        <Info icon="person-outline" title={t('checkout.contact')} text={`${o.mijoz.ism}, ${displayPhone(o.mijoz.telefon)}`} />
        {o.izoh ? <Info icon="chatbubble-ellipses-outline" title={t('checkout.comment')} text={o.izoh} /> : null}
      </Card>
    </View>
  );

  return (
    <View style={styles.root}>
      <Header title={t('orders.item', { num: orderNumber(o.raqam) })} subtitle={formatDate(o.createdAt, lang)} />
      <ScrollView contentContainerStyle={[styles.body, wide && styles.bodyWide, { paddingBottom: insets.bottom + 32 }]}>
        {wide ? (
          <View style={styles.columns}>
            <View style={styles.column}>{status}{paymentCard}{admin}</View>
            <View style={styles.column}>{contents}{details}</View>
          </View>
        ) : <>{status}{paymentCard}{admin}{contents}{details}</>}

        {!admin ? (
          <View style={styles.actions}>
            <Button title={t('orders.repeat')} icon="repeat" variant="secondary" onPress={repeat} />
            {settings.phone ? <Button title={t('orders.callShop')} icon="call-outline" variant="outline" onPress={() => callPhone(settings.phone)} /> : null}
            {canCustomerCancel(o) ? <Button title={t('orders.cancel')} variant="ghost" loading={busy} onPress={() => void cancel()} /> : null}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

/**
 * Xaritadagi nuqta: Yandex/Google'da ochish (kuryer yo'lni shu yerdan oladi). Adminda — havolani nusxalash
 * (kuryerga Telegram orqali yuborish uchun) va do'kondan masofa.
 */
function DeliveryPoint({ point, admin }: { point: LatLng; admin: boolean }) {
  const { t } = useT();
  const settings = useSettings();
  const km = settings.lat != null && settings.lng != null ? distanceKm({ lat: settings.lat, lng: settings.lng }, point) : null;
  const copy = () => void Clipboard.setStringAsync(mapUrl(point)).then(() => { haptic.success(); showToast(t('common.copied'), { kind: 'success' }); });
  return (
    <View style={styles.point}>
      {km != null ? <Txt variant="small" style={styles.pointKm}>{t('address.fromShop', { km: formatKm(km) })}</Txt> : null}
      <View style={styles.pointRow}>
        <Button title={t('address.yandex')} icon="navigate-outline" variant="secondary" size="sm" full={false} style={styles.flex} onPress={() => openPoint(point, 'yandex')} />
        <Button title={t('address.google')} icon="map-outline" variant="outline" size="sm" full={false} style={styles.flex} onPress={() => openPoint(point, 'google')} />
      </View>
      {admin ? <Button title={t('address.copyLink')} icon="copy-outline" variant="ghost" size="sm" onPress={copy} /> : null}
    </View>
  );
}


function PaymePaymentCard({order,admin}:{order:Order;admin:boolean}){
 const {t,money}=useT();
 const actor=useUid();
 const [busy,setBusy]=useState(false);
 const status=order.paymentStatus;
 const [verified,setVerified]=useState<PaymeStatus|null>(null);
 const fiscal=verified?.id===order.id&&verified.paymentStatus===status?verified.fiscal:undefined;
 const canCheck=!admin&&actor===order.uid&&(usesFirestoreCandidate||productionPaymeBuild);
 const open=async()=>{
  if(busy||!canCheck||!paymeClientBuild||status!=='pending')return;
  setBusy(true);
  try{
   const raw=await candidateRequest<unknown>('/v1/payme/checkout',{id:order.id},order.uid);
   const url=parsePaymeCheckout(raw,order.id,order.jami,productionPaymeMerchant);
   await Linking.openURL(url);
  }catch{showToast(t('payme.error'),{kind:'error'});}
  finally{setBusy(false);}
 };
 const check=async()=>{
  if(busy||!canCheck)return;
  setBusy(true);
  try{
   const raw=await candidateRequest<unknown>('/v1/payme/status',{id:order.id},order.uid);
   const result=parsePaymeStatus(raw,order.id,order.jami);
   setVerified(result);
   showToast(t(('payme.'+result.paymentStatus) as TKey),{kind:result.paymentStatus==='paid'?'success':undefined});
   notifyCandidateRefresh({actor:order.uid,uid:order.uid,id:order.id,inventoryMayChange:true});
  }catch{showToast(t('payme.error'),{kind:'error'});}
  finally{setBusy(false);}
 };
 return <Card style={styles.gap}>
  <View style={styles.row}><Txt variant="h3" style={styles.flex}>{t('payme.title')}</Txt><Txt variant="bodyStrong">{money(order.jami)}</Txt></View>
  <Txt variant="bodyStrong" color={status==='paid'?colors.success:colors.muted}>{status?t(('payme.'+status) as TKey):t('payme.error')}</Txt>
  <Txt variant="small">{t('payme.note')}</Txt>
  {fiscal?<Txt variant="small">{t('payme.receipt')}: {t(('payme.receipt.'+fiscal.perform) as TKey)}</Txt>:null}
  {fiscal?.cancel?<Txt variant="small">{t('payme.refundReceipt')}: {t(('payme.receipt.'+fiscal.cancel) as TKey)}</Txt>:null}
  {canCheck&&paymeClientBuild&&status==='pending'?<Button title={t(productionPaymeBuild?'payme.openLive':'payme.open')} disabled={busy} onPress={()=>void open()}/>:null}
  {canCheck?<Button title={t('payme.check')} variant="secondary" loading={busy} disabled={busy} onPress={()=>void check()}/>:null}
 </Card>;
}

function Info({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <View style={styles.info}>
      <View style={styles.infoIcon}><Icon name={icon} size={18} color={colors.primary} /></View>
      <View style={styles.flex}>
        <Txt variant="label">{title}</Txt>
        <Txt variant="body" color={colors.ink}>{text}</Txt>
      </View>
    </View>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Txt variant={strong ? 'h3' : 'body'} style={styles.flex}>{label}</Txt>
      <Txt variant={strong ? 'h3' : 'bodyStrong'}>{value}</Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  body: { padding: 16, gap: 12, width: '100%', maxWidth: 760, alignSelf: 'center' },
  bodyWide: { maxWidth: layout.wideMaxWidth, padding: 24 },
  columns: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  column: { flex: 1, minWidth: 0, gap: 12 },
  gap: { gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumb: { width: 52, height: 52, borderRadius: radius.sm },
  hr: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  info: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  infoIcon: { width: 36, height: 36, borderRadius: 11, backgroundColor: colors.tint, alignItems: 'center', justifyContent: 'center' },
  actions: { gap: 10, marginTop: 4 },
  point: { gap: 8, marginLeft: 48 },
  pointKm: { marginTop: -6 },
  pointRow: { flexDirection: 'row', gap: 8 },
});
