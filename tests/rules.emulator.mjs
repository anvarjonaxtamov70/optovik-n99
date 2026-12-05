// Realtime Database xavfsizlik qoidalarini emulyatorda tekshiradi. Production bazaga TEGMAYDI.
//   npx firebase-tools emulators:exec --only database --project demo-n99 "node --test tests/rules.emulator.mjs"
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!host) throw new Error('FIREBASE_DATABASE_EMULATOR_HOST yo‘q — testni emulators:exec ichida ishga tushiring');
const NS = 'demo-n99-default-rtdb';
const base = `http://${host}`;
const TS = { '.sv': 'timestamp' };

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(uid, provider = 'anonymous', email) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: 'https://securetoken.google.com/demo-n99', aud: 'demo-n99', sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
    ...(email ? { email, email_verified: true } : {}), firebase: { sign_in_provider: provider, identities: {} },
  })}.`;
}
const ALICE = token('alice');
const BOB = token('bob');
const CAROL = token('carol');
const OWNER = token('owner', 'password', 'owner@n99.uz');

async function req(path, { method = 'GET', body, auth, admin } = {}) {
  const qs = new URLSearchParams({ ns: NS, ...(auth ? { auth } : {}) });
  const res = await fetch(`${base}/${path}.json?${qs}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: 'Bearer owner' } : {}) },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const ok = (r, msg) => assert.equal(r.status, 200, `${msg}: ${JSON.stringify(r.body)}`);
const denied = (r, msg) => assert.ok(r.status === 401 || r.status === 403, `${msg}: kutilgan rad, keldi ${r.status} ${JSON.stringify(r.body)}`);

const catalog = {
  dvigatel: {
    oil: { nomi: 'Moy filtri', narxi: 45000, eskiNarx: 52000, qoldiq: 3, revision: 1 },
    belt: { nomi: 'GRM tasmasi', narxi: 180000, qoldiq: 1 },
  },
};

function orderWrite(uid, oid, overrides = {}) {
  const items = overrides.items ?? { dvigatel: { oil: { nomi: 'Moy filtri', narxi: 45000, soni: 2, eskiNarx: 52000 } } };
  const summa = overrides.summa ?? 90000;
  const fee = overrides.yetkazishNarxi ?? 0;
  const order = {
    raqam: 123456, createdAt: TS, updatedAt: TS, holat: 'yangi', tarix: { yangi: TS },
    mijoz: { ism: 'Ali', telefon: '+998901234567' }, yetkazish: { turi: 'olib' }, tolov: 'naqd',
    items, summa, yetkazishNarxi: fee, jami: summa + fee, soni: 2, til: 'uz', platforma: 'ios', ...overrides.order,
  };
  const index = { uid, raqam: 123456, createdAt: TS, holat: 'yangi', jami: summa + fee, ism: 'Ali', telefon: '+998901234567', soni: 2, turi: 'olib', ...overrides.index };
  const out = { [`orders/${uid}/${oid}`]: order, [`orderIndex/${oid}`]: index, [`customers/${uid}/lastOrderAt`]: TS };
  if (overrides.noLast) delete out[`customers/${uid}/lastOrderAt`];
  return out;
}
const place = (auth, uid, oid, o) => req('', { method: 'PATCH', auth, body: orderWrite(uid, oid, o) });

test.before(async () => {
  const rules = readFileSync(new URL('../database.rules.json', import.meta.url), 'utf8');
  const r = await fetch(`${base}/.settings/rules.json?ns=${NS}`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: rules });
  assert.equal(r.status, 200, await r.text());
  ok(await req('', { method: 'PUT', admin: true, body: {
    tovarlar: catalog, admins: { owner: true }, settings: { shop: { courierFee: 20000, courierEnabled: true } },
  } }), 'seed');
});

test('ommaviy o‘qish: katalog, banner, sozlama ochiq; qolgani yopiq', async () => {
  ok(await req('tovarlar'), 'tovarlar');
  ok(await req('bannerlar'), 'bannerlar');
  ok(await req('settings/shop'), 'settings');
  denied(await req('orders'), 'orders');
  denied(await req('orderIndex'), 'orderIndex');
  denied(await req('customers'), 'customers');
  denied(await req('admins/owner'), 'admins');
  denied(await req('tovarlar/dvigatel/oil/narxi', { method: 'PUT', auth: ALICE, body: 1 }), 'mijoz narxni o‘zgartira olmaydi');
});

test('buyurtma: noto‘g‘ri narx, ortiqcha miqdor, soxta tovar, zaxira, indeks va vaqt rad etiladi', async () => {
  denied(await place(ALICE, 'alice', 'bad1', { items: { dvigatel: { oil: { nomi: 'Moy filtri', narxi: 1000, soni: 2, eskiNarx: 52000 } } }, summa: 2000 }), 'narx');
  denied(await place(ALICE, 'alice', 'bad2', { items: { dvigatel: { oil: { nomi: 'Moy filtri', narxi: 45000, soni: 4, eskiNarx: 52000 } } }, summa: 180000 }), 'qoldiqdan ko‘p');
  denied(await place(ALICE, 'alice', 'bad3', { items: { dvigatel: { fake: { nomi: 'X', narxi: 45000, soni: 1 } } }, summa: 45000 }), 'mavjud bo‘lmagan tovar');
  denied(await place(ALICE, 'alice', 'bad4', { order: { zaxira: true } }), 'mijoz zaxira belgisini qo‘ya olmaydi');
  denied(await place(ALICE, 'alice', 'bad5', { index: { jami: 1 } }), 'indeks summasi mos emas');
  denied(await place(ALICE, 'alice', 'bad6', { noLast: true }), 'lastOrderAt yo‘q');
  denied(await place(ALICE, 'alice', 'bad7', { order: { createdAt: 1 }, index: { createdAt: 1 } }), 'vaqt server vaqti emas');
  denied(await place(ALICE, 'alice', 'bad8', { yetkazishNarxi: 5000 }), 'yetkazish narxi sozlamaga mos emas');
  denied(await place(ALICE, 'alice', 'bad9', { order: { tolov: 'karta' } }), 'faqat naqd');
  denied(await place(ALICE, 'alice', 'bad10', { order: { yetkazish: { turi: 'kuryer' } }, index: { turi: 'kuryer' } }), 'kuryerga manzil shart');
  denied(await place(BOB, 'alice', 'bad11'), 'boshqa mijoz nomidan');
  denied(await place(undefined, 'alice', 'bad12'), 'kirmagan foydalanuvchi');
});

test('buyurtma: to‘g‘ri buyurtma o‘tadi, 30 soniya ichida ikkinchisi rad etiladi', async () => {
  ok(await place(ALICE, 'alice', 'o1'), 'to‘g‘ri buyurtma');
  denied(await place(ALICE, 'alice', 'o2'), 'tezkor ikkinchi buyurtma');
  ok(await place(BOB, 'bob', 'b1', { items: { dvigatel: { belt: { nomi: 'GRM tasmasi', narxi: 180000, soni: 1 } } }, summa: 180000, order: { yetkazish: { turi: 'kuryer', manzil: 'Samarqand, Registon 1' }, soni: 1 }, index: { turi: 'kuryer', soni: 1 }, yetkazishNarxi: 20000 }), 'kuryer bilan');
  const mine = await req('orders/alice', { auth: ALICE });
  ok(mine, 'o‘z buyurtmalari');
  assert.equal(typeof mine.body.o1.createdAt, 'number');
  denied(await req('orders/alice', { auth: BOB }), 'begona buyurtmalar');
  denied(await req('orders/alice/o1', { method: 'PUT', auth: ALICE, body: null }), 'mijoz o‘chira olmaydi');
});

test('buyurtma: xaritadagi nuqta (lat/lng) saqlanadi, noto‘g‘ri yoki yarim nuqta rad etiladi', async () => {
  const kuryer = (yetkazish) => ({ items: { dvigatel: { belt: { nomi: 'GRM tasmasi', narxi: 180000, soni: 1 } } }, summa: 180000, yetkazishNarxi: 20000,
    order: { yetkazish: { turi: 'kuryer', manzil: 'Registon ko‘chasi, 12', ...yetkazish }, soni: 1 }, index: { turi: 'kuryer', soni: 1 } });
  denied(await place(CAROL, 'carol', 'g1', kuryer({ lat: 120, lng: 66.95 })), 'kenglik 90 dan katta');
  denied(await place(CAROL, 'carol', 'g2', kuryer({ lat: 39.65 })), 'faqat kenglik (uzunliksiz)');
  denied(await place(CAROL, 'carol', 'g3', kuryer({ lat: '39.65', lng: '66.95' })), 'matn ko‘rinishidagi koordinata');
  ok(await place(CAROL, 'carol', 'g4', kuryer({ lat: 39.654321, lng: 66.959712 })), 'to‘g‘ri nuqta');
  const saved = (await req('orders/carol/g4/yetkazish', { admin: true })).body;
  assert.deepEqual(saved, { turi: 'kuryer', manzil: 'Registon ko‘chasi, 12', lat: 39.654321, lng: 66.959712 });
});

test('mijoz faqat "yangi" buyurtmani bekor qila oladi, boshqa narsani o‘zgartira olmaydi', async () => {
  denied(await req('orders/alice/o1/holat', { method: 'PUT', auth: ALICE, body: 'yetkazildi' }), 'yetkazildi qila olmaydi');
  denied(await req('orders/alice/o1/items/dvigatel/oil/soni', { method: 'PUT', auth: ALICE, body: 1 }), 'tarkibni o‘zgartira olmaydi');
  denied(await req('orders/alice/o1/summa', { method: 'PUT', auth: ALICE, body: 1 }), 'summani o‘zgartira olmaydi');
  denied(await req('', { method: 'PATCH', auth: BOB, body: { 'orders/alice/o1/holat': 'bekor', 'orderIndex/o1/holat': 'bekor' } }), 'begona bekor qila olmaydi');
  ok(await req('', { method: 'PATCH', auth: ALICE, body: {
    'orders/alice/o1/holat': 'bekor', 'orders/alice/o1/tarix/bekor': TS, 'orders/alice/o1/updatedAt': TS, 'orderIndex/o1/holat': 'bekor',
  } }), 'bekor qilish');
  denied(await req('orders/alice/o1/holat', { method: 'PUT', auth: ALICE, body: 'yangi' }), 'qayta tiklay olmaydi');
});

test('admin: indeksni o‘qiydi, tasdiqlab qoldiqni atomar ayiradi, manfiy qoldiq rad etiladi', async () => {
  denied(await req('orderIndex', { auth: ALICE }), 'mijoz indeksni o‘qiy olmaydi');
  const idx = await req('orderIndex', { auth: OWNER });
  ok(idx, 'admin indeks');
  assert.ok(idx.body.b1);
  ok(await req('', { method: 'PATCH', auth: OWNER, body: {
    'orders/bob/b1/holat': 'tasdiqlandi', 'orders/bob/b1/tarix/tasdiqlandi': TS, 'orders/bob/b1/updatedAt': TS, 'orders/bob/b1/zaxira': true,
    'orderIndex/b1/holat': 'tasdiqlandi', 'tovarlar/dvigatel/belt/qoldiq': { '.sv': { increment: -1 } }, 'tovarlar/dvigatel/belt/revision': { '.sv': { increment: 1 } },
  } }), 'tasdiqlash + qoldiq');
  assert.equal((await req('tovarlar/dvigatel/belt/qoldiq')).body, 0);
  denied(await req('', { method: 'PATCH', auth: OWNER, body: { 'tovarlar/dvigatel/belt/qoldiq': { '.sv': { increment: -1 } } } }), 'manfiy qoldiq');
  denied(await req('orders/bob/b1/holat', { method: 'PUT', auth: OWNER, body: 'yoqolgan' }), 'noma’lum holat');
});

test('admin: tovar, banner va sozlamalar tekshiriladi; mijoz yoza olmaydi', async () => {
  ok(await req('tovarlar/filtrlar/air', { method: 'PUT', auth: OWNER, body: { nomi: 'Havo filtri', narxi: 35000, qoldiq: 5, revision: 1, rasmlar: ['https://cdn.example/a.jpg'] } }), 'yangi tovar');
  denied(await req('tovarlar/filtrlar/air2', { method: 'PUT', auth: OWNER, body: { nomi: 'X', narxi: 10.5, qoldiq: 1 } }), 'kasr narx');
  denied(await req('tovarlar/filtrlar/air3', { method: 'PUT', auth: OWNER, body: { nomi: 'X', narxi: 10, qoldiq: 1, rasm: 'http://x' } }), 'http rasm');
  denied(await req('tovarlar/filtrlar/air4', { method: 'PUT', auth: OWNER, body: { nomi: 'X', narxi: 10, qoldiq: 1, hack: 1 } }), 'begona maydon');
  denied(await req('tovarlar/filtrlar/air/revision', { method: 'PUT', auth: OWNER, body: 5 }), 'revision faqat +1');
  denied(await req('tovarlar/filtrlar/x', { method: 'PUT', auth: ALICE, body: { nomi: 'X', narxi: 1, qoldiq: 1 } }), 'mijoz tovar qo‘sha olmaydi');
  ok(await req('bannerlar/b1', { method: 'PUT', auth: OWNER, body: { title: { uz: 'Aksiya', ru: 'Акция' }, link: 'sale', theme: 'brand', order: 0, active: true } }), 'banner');
  denied(await req('bannerlar/b2', { method: 'PUT', auth: OWNER, body: { title: { uz: 'X' }, link: 'javascript:alert(1)' } }), 'xavfli havola');
  denied(await req('bannerlar/b3', { method: 'PUT', auth: ALICE, body: { title: { uz: 'X' }, link: 'sale' } }), 'mijoz banner qo‘sha olmaydi');
  ok(await req('settings/shop/courierFee', { method: 'PUT', auth: OWNER, body: 25000 }), 'sozlama');
  denied(await req('settings/shop/secret', { method: 'PUT', auth: OWNER, body: 'x' }), 'begona sozlama');
  ok(await req('settings/shop', { method: 'PATCH', auth: OWNER, body: {
    legalName: '«OPTAVIK N99» mas’uliyati cheklangan jamiyati', inn: '311895653', legalAddress: 'Samarqand viloyati, Samarqand tumani', director: 'Nosirov A. Sh.',
    bankName: 'AT «Xalq banki»', bankAccount: '20208000207198275001', bankMfo: '01125', email: 'info@n99.uz', mxik: '08708001374000000', packageCode: '1417724', vatPercent: 0,
  } }), 'rekvizitlar');
  ok(await req('settings/shop', { method: 'PATCH', auth: OWNER, body: { email: '', bankAccount: '', mxik: '' } }), 'bo‘sh rekvizit — ruxsat');
  denied(await req('settings/shop/bankAccount', { method: 'PUT', auth: OWNER, body: '2020800020719827500' }), 'hisob raqami 19 raqam');
  denied(await req('settings/shop/bankMfo', { method: 'PUT', auth: OWNER, body: '1125a' }), 'MFO harf bilan');
  denied(await req('settings/shop/mxik', { method: 'PUT', auth: OWNER, body: '0870800137400000' }), 'MXIK 16 raqam');
  denied(await req('settings/shop/inn', { method: 'PUT', auth: OWNER, body: '31189565' }), 'STIR 8 raqam');
  denied(await req('settings/shop/email', { method: 'PUT', auth: OWNER, body: 'info@' }), 'email noto‘g‘ri');
  denied(await req('settings/shop/vatPercent', { method: 'PUT', auth: OWNER, body: 12.5 }), 'QQS kasr');
  denied(await req('settings/shop/bankAccount', { method: 'PUT', auth: ALICE, body: '20208000207198275001' }), 'mijoz rekvizit yoza olmaydi');
  denied(await req('settings/shop/courierFee', { method: 'PUT', auth: ALICE, body: 0 }), 'mijoz sozlama yoza olmaydi');
  denied(await req('admins/alice', { method: 'PUT', auth: ALICE, body: true }), 'o‘zini admin qila olmaydi');
});

test('rasm kaliti: faqat admin o‘qiydi va yozadi, ochiq sozlamalarga yozib bo‘lmaydi', async () => {
  const KEY = 'abcdef0123456789abcdef0123456789';
  ok(await req('settings/private/imgbbApiKey', { method: 'PUT', auth: OWNER, body: KEY }), 'admin kalit yozadi');
  const mine = await req('settings/private', { auth: OWNER });
  ok(mine, 'admin kalitni o‘qiydi');
  assert.equal(mine.body.imgbbApiKey, KEY);
  denied(await req('settings/private'), 'kirmagan o‘qiy olmaydi');
  denied(await req('settings/private', { auth: ALICE }), 'mijoz o‘qiy olmaydi');
  denied(await req('settings/private/imgbbApiKey', { method: 'PUT', auth: ALICE, body: KEY }), 'mijoz yoza olmaydi');
  denied(await req('settings/private/imgbbApiKey', { method: 'PUT', auth: OWNER, body: 'bad key!' }), 'noto‘g‘ri format');
  denied(await req('settings/private/other', { method: 'PUT', auth: OWNER, body: 'x' }), 'begona maydon');
  denied(await req('settings/shop/imgbbApiKey', { method: 'PUT', auth: OWNER, body: KEY }), 'kalit ochiq joyga yozilmaydi');
  denied(await req('settings/shop/cloudinaryCloud', { method: 'PUT', auth: OWNER, body: 'demo' }), 'cloudinary ham olib tashlangan');
  // Eski ma’lumotdagi ochiq kalitni ko‘chirish: bitta atomar yozuvda yashirin joyga va ochiqdan o‘chirish.
  ok(await req('settings/shop/imgbbApiKey', { method: 'PUT', admin: true, body: KEY }), 'eski holat (seed)');
  ok(await req('', { method: 'PATCH', auth: OWNER, body: { 'settings/private/imgbbApiKey': KEY, 'settings/shop/imgbbApiKey': null } }), 'ko‘chirish');
  assert.equal((await req('settings/shop/imgbbApiKey')).body, null);
});

test('admin: ro‘yxatdan narx va qoldiqni tez o‘zgartirish revision bilan', async () => {
  ok(await req('tovarlar/filtrlar/q1', { method: 'PUT', auth: OWNER, body: { nomi: 'Salon filtri', narxi: 30000, eskiNarx: 40000, qoldiq: 2, revision: 1 } }), 'tovar');
  ok(await req('tovarlar/filtrlar/q1', { method: 'PATCH', auth: OWNER, body: { qoldiq: 3, revision: 2, updatedAt: TS } }), 'qoldiq +1');
  ok(await req('tovarlar/filtrlar/q1', { method: 'PATCH', auth: OWNER, body: { narxi: 45000, eskiNarx: null, revision: 3, updatedAt: TS } }), 'narx eski narxdan oshdi — aksiya o‘chadi');
  denied(await req('tovarlar/filtrlar/q1', { method: 'PATCH', auth: OWNER, body: { qoldiq: 9, revision: 3, updatedAt: TS } }), 'eskirgan revision');
  denied(await req('tovarlar/filtrlar/q1', { method: 'PATCH', auth: ALICE, body: { qoldiq: 9, revision: 4, updatedAt: TS } }), 'mijoz o‘zgartira olmaydi');
});

test('profil: faqat egasi, to‘g‘ri telefon bilan', async () => {
  ok(await req('customers/alice/profile', { method: 'PUT', auth: ALICE, body: { name: 'Ali', phone: '+998901234567', address: '', landmark: '', updatedAt: 1 } }), 'profil');
  ok(await req('customers/alice/profile', { method: 'PUT', auth: ALICE, body: { name: 'Ali', phone: '+998901234567', address: 'Registon 12', apartment: '5-xonadon', landmark: '', lat: 39.65, lng: 66.95, updatedAt: 1 } }), 'profil: xonadon va xaritadagi nuqta');
  denied(await req('customers/alice/profile', { method: 'PUT', auth: ALICE, body: { name: 'Ali', phone: '+998901234567', lat: 91, lng: 66.95 } }), 'profil: noto‘g‘ri kenglik');
  denied(await req('customers/alice/profile', { method: 'PUT', auth: ALICE, body: { name: 'Ali', phone: '12345' } }), 'telefon');
  denied(await req('customers/alice/profile', { method: 'PUT', auth: BOB, body: { name: 'Ali', phone: '+998901234567' } }), 'begona profil');
  ok(await req('customers/alice', { auth: OWNER }), 'admin mijozni ko‘radi');
  denied(await req('customers/alice', { auth: BOB }), 'begona mijoz');
});

test('order lifecycle: split writes, backwards and skipped transitions are denied', async () => {
  denied(await req('orders/carol/g4/holat', { method: 'PUT', auth: CAROL, body: 'bekor' }), 'split customer cancellation');
  denied(await req('orderIndex/g4/holat', { method: 'PUT', auth: CAROL, body: 'bekor' }), 'split index cancellation');
  const move = (status) => req('', { method: 'PATCH', auth: OWNER, body: {
    'orders/bob/b1/holat': status,
    ['orders/bob/b1/tarix/' + status]: TS,
    'orders/bob/b1/updatedAt': TS,
    'orderIndex/b1/holat': status,
  } });
  denied(await move('yangi'), 'backwards');
  denied(await move('tayyor'), 'wrong delivery flow');
  denied(await move('yetkazildi'), 'skipped status');
  ok(await move('yolda'), 'valid courier transition');
  ok(await move('yetkazildi'), 'valid completion');
  denied(await move('bekor'), 'completed order cannot be cancelled');
});

test('reservation: stale stock revision and independent flag changes are rejected', async () => {
  denied(await req('orders/bob/b1/zaxira', { method: 'PUT', auth: OWNER, body: false }), 'reservation flag cannot change independently');
  const before = (await req('tovarlar/filtrlar/q1')).body;
  ok(await req('tovarlar/filtrlar/q1', { method: 'PATCH', auth: OWNER, body: { qoldiq: 2, revision: before.revision + 1 } }), 'first stock writer');
  denied(await req('tovarlar/filtrlar/q1', { method: 'PATCH', auth: OWNER, body: { qoldiq: 1, revision: before.revision + 1 } }), 'stale stock writer');
  assert.equal((await req('tovarlar/filtrlar/q1/qoldiq')).body, 2);
});

test('delivery: configured fees, enabled modes and index metadata are enforced', async () => {
  const uid = 'delivery-test';
  const auth = token(uid);
  const courier = { order: { yetkazish: { turi: 'kuryer', manzil: 'Registon 12' } }, index: { turi: 'kuryer' } };
  denied(await place(auth, uid, 'fee1', courier), 'courier fee cannot be omitted');
  denied(await place(auth, uid, 'fee2', { yetkazishNarxi: 25000 }), 'pickup must be free');
  denied(await place(auth, uid, 'idx1', { index: { soni: 99 } }), 'incorrect index quantity');
  denied(await place(auth, uid, 'idx2', { index: { ism: 'Other' } }), 'incorrect index name');
  ok(await req('settings/shop', { method: 'PATCH', auth: OWNER, body: { courierEnabled: false } }), 'disable courier');
  denied(await place(auth, uid, 'fee3', { ...courier, yetkazishNarxi: 25000 }), 'disabled courier');
  ok(await req('settings/shop', { method: 'PATCH', auth: OWNER, body: { courierEnabled: true, freeDeliveryFrom: 90000 } }), 'free threshold');
  denied(await place(auth, uid, 'fee4', { ...courier, yetkazishNarxi: 25000 }), 'free delivery must not charge');
  ok(await place(auth, uid, 'fee5', courier), 'free delivery at threshold');
});

test('inventory: concurrent stale revisions cannot both succeed', async () => {
  const path = 'tovarlar/filtrlar/concurrency';
  ok(await req(path, { method: 'PUT', auth: OWNER, body: { nomi: 'Test', narxi: 10000, qoldiq: 5, revision: 1 } }), 'seed');
  denied(await req(path + '/qoldiq', { method: 'PUT', auth: OWNER, body: 4 }), 'stock without revision');
  denied(await req(path + '/narxi', { method: 'PUT', auth: OWNER, body: 20000 }), 'price without revision');
  denied(await req(path + '/revision', { method: 'DELETE', auth: OWNER }), 'revision deletion');
  const results = await Promise.all([4, 3].map(qoldiq => req(path, { method: 'PATCH', auth: OWNER, body: { qoldiq, revision: 2 } })));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  denied(results.find(r => r.status !== 200), 'stale concurrent writer');
  const saved = (await req(path)).body;
  assert.equal(saved.revision, 2);
  assert.ok([3, 4].includes(saved.qoldiq));
});

test('order audit: admin cannot delete orders or corrupt index metadata', async () => {
  denied(await req('orders/bob/b1', { method: 'DELETE', auth: OWNER }), 'order deletion');
  denied(await req('orderIndex/b1', { method: 'DELETE', auth: OWNER }), 'index deletion');
  denied(await req('orderIndex/b1/jami', { method: 'PUT', auth: OWNER, body: 1 }), 'index total');
  denied(await req('orderIndex/b1/soni', { method: 'PUT', auth: OWNER, body: 99 }), 'index quantity');
  denied(await req('orders/bob/b1/soni', { method: 'PUT', auth: OWNER, body: 99 }), 'order quantity');
  denied(await req('orders/bob/b1/yetkazish/turi', { method: 'PUT', auth: OWNER, body: 'olib' }), 'delivery mutation');
  ok(await req('orders/bob/b1/adminIzoh', { method: 'PUT', auth: OWNER, body: 'Audit test' }), 'admin note remains editable');
});

test('order audit: lifecycle timestamps cannot be erased', async () => {
  denied(await req('orders/bob/b1/tarix/yangi', { method: 'DELETE', auth: OWNER }), 'initial timestamp deletion');
  denied(await req('orders/bob/b1/tarix/tasdiqlandi', { method: 'DELETE', auth: OWNER }), 'confirmation timestamp deletion');
  denied(await req('orders/bob/b1/tarix', { method: 'PUT', auth: OWNER, body: { yangi: { '.sv': 'timestamp' } } }), 'history replacement');
});

test('catalog archive preserves the original product and its inventory', async () => {
  const path = 'tovarlar/filtrlar/archive-example';
  ok(await req(path, { method: 'PUT', auth: OWNER, body: { nomi: 'Archive example', narxi: 10000, qoldiq: 5, revision: 1 } }), 'create catalog item');
  ok(await req(path, { method: 'PATCH', auth: OWNER, body: { archived: true, revision: 2 } }), 'archive catalog item');
  const archived = await req(path);
  ok(archived, 'physical record retained');
  assert.equal(archived.body.archived, true);
  assert.equal(archived.body.qoldiq, 5);
  ok(await req(path, { method: 'PATCH', auth: OWNER, body: { qoldiq: 6, revision: 3 } }), 'stock correction remains possible');
  assert.equal((await req(path)).body.archived, true);
});

test('maintenance freeze blocks legacy client and admin writes while preserving read permissions',async()=>{
 const frozen=readFileSync(new URL('../database.freeze.rules.json',import.meta.url),'utf8');
 const original=readFileSync(new URL('../database.rules.json',import.meta.url),'utf8');
 const install=async body=>{const r=await fetch(`${base}/.settings/rules.json?ns=${NS}`,{method:'PUT',headers:{Authorization:'Bearer owner'},body});assert.equal(r.status,200,await r.text());};
 await install(frozen);
 try{
  ok(await req('tovarlar'),'public catalog remains readable');
  ok(await req('orders/alice',{auth:ALICE}),'own order history remains readable');
  denied(await req('orders/alice',{auth:BOB}),'private order still private');
  denied(await req('tovarlar/dvigatel/oil',{method:'PATCH',auth:OWNER,body:{qoldiq:1}}),'admin catalog write frozen');
  denied(await req('settings/shop',{method:'PATCH',auth:OWNER,body:{courierFee:1}}),'admin settings frozen');
  denied(await req('orders/bob/b1/adminIzoh',{method:'PUT',auth:OWNER,body:'frozen'}),'admin order write frozen');
  denied(await req('customers/alice/profile',{method:'PUT',auth:ALICE,body:{name:'Alice',phone:'+998901234567'}}),'profile write frozen');
  denied(await place(token('freeze-customer'),'freeze-customer','freeze1'),'customer order frozen');
 }finally{await install(original);}
});
