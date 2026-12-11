'use strict';
/** GYMWEAR — Node.js + PostgreSQL. Requires Node 22+. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pool: db, all, one, run, query, transaction } = require('./database');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = path.join(ROOT, 'public');
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'products.json'), 'utf8'));
const SIZES = ['S','M','L','XL','1000g','2000g','300g'];
const sizesFor = c => ({protein:['1000g'],gainer:['2000g'],creatine:['300g']}[c] || SIZES.slice(0,4));
const STATUSES = ['new','processing','packed','shipped','completed','cancelled'];
const LANGS = {
  ru: {missing:'Заполните обязательные поля', login:'Неверная почта или пароль', auth:'Войдите в аккаунт', forbidden:'Недостаточно прав', notFound:'Не найдено', size:'Неверный размер', stock:'Недостаточно товара на складе', email:'Некорректная почта', duplicate:'Эта почта уже зарегистрирована', price:'Неверные данные товара', promo:'Промокод недействителен', status:'Недопустимый статус заказа', completed:'Этот заказ уже завершён', review:'Отзыв доступен после получения товара', order:'Корзина пуста или слишком большая', bonus:'Недостаточно бонусов', method:'Неверный способ оплаты или получения', general:'Ошибка запроса', tooMany:'Слишком много попыток. Повторите позже', closed:'Этот товар недоступен', unsafe:'Недопустимый запрос'},
  kk: {missing:'Міндетті жолдарды толтырыңыз', login:'Электрондық пошта немесе құпиясөз қате', auth:'Аккаунтқа кіріңіз', forbidden:'Құқығыңыз жеткіліксіз', notFound:'Табылмады', size:'Өлшем дұрыс емес', stock:'Қоймада тауар жеткіліксіз', email:'Электрондық пошта қате', duplicate:'Бұл пошта тіркелген', price:'Тауар деректері қате', promo:'Промокод жарамсыз', status:'Тапсырыс күйі жарамсыз', completed:'Тапсырыс аяқталған', review:'Пікір тек тауар алынғаннан кейін қолжетімді', order:'Себет бос немесе тым үлкен', bonus:'Бонус жеткіліксіз', method:'Төлем не алу әдісі дұрыс емес', general:'Сұрауда қате бар', tooMany:'Әрекет тым көп. Кейін қайталаңыз', closed:'Тауар қолжетімсіз', unsafe:'Рұқсат етілмеген сұрау'}
};
function now(){return new Date().toISOString()}
function unix(){return Math.floor(Date.now()/1000)}
function safeText(x,max=200){return String(x??'').trim().slice(0,max)}
function fail(code='general',status=400){const e=new Error(code);e.code=code;e.status=status;throw e}
function expect(b,code='general',status=400){if(!b)fail(code,status)}
function hashPassword(p){const salt=crypto.randomBytes(16).toString('hex');const digest=crypto.scryptSync(String(p), Buffer.from(salt,'hex'),64).toString('hex');return `scrypt$${salt}$${digest}`;}
function verifyPassword(p,stored){try{
 const parts=String(stored||'').split('$');
 if(parts[0]==='scrypt'){const actual=crypto.scryptSync(String(p),Buffer.from(parts[1],'hex'),64);return crypto.timingSafeEqual(actual,Buffer.from(parts[2],'hex'));}
 // Backward compatibility with the previous Python edition: salt$pbkdf2-sha256.
 if(parts.length===2){const actual=crypto.pbkdf2Sync(String(p),Buffer.from(parts[0],'hex'),260000,32,'sha256');return crypto.timingSafeEqual(actual,Buffer.from(parts[1],'hex'));}
 return false;
}catch{return false}}
async function initialize(){
 (await transaction(async ()=>{
  await query(fs.readFileSync(path.join(ROOT,'gymwear-postgres-schema.sql'),'utf8'));
  for(const p of seed){
   if(!(await one('SELECT id FROM products WHERE id=?',p.id)))(await run(`INSERT INTO products(id,name,category,color,color_kk,description_ru,description_kk,label,image,price,old_price,active,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,p.id,p.name,p.category,p.color,p.color_kk,p.description_ru,p.description_kk,p.label,p.image,p.price,p.old_price,p.active,now()));
   if(p.id>=100 && p.id<=108 && ['protein','gainer','creatine'].includes(p.category))(await run('UPDATE products SET image=? WHERE id=? AND image=?',p.image,p.id,`/assets/product-${p.id}.webp`));
   for(const size of sizesFor(p.category))(await run('INSERT INTO inventory(product_id,size,qty) VALUES(?,?,?) ON CONFLICT(product_id,size) DO NOTHING',p.id,size,12));
  }
  (await run('INSERT INTO promocodes(code,percent,active,max_uses,used_count,min_total,expires_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(code) DO NOTHING','GYM10',10,1,1000,0,10000,''));
  const marker=(await one("SELECT value FROM settings WHERE key='admin_password_migrated'"));
  if(!marker){
   const email=(process.env.ADMIN_EMAIL||'admin@gymwear.local').trim().toLowerCase();
   const password=process.env.ADMIN_PASSWORD||'12345678';
   if(!email.includes('@') || password.length<8)throw Error('ADMIN_EMAIL/ADMIN_PASSWORD: minimum 8 characters');
   const admin=(await one("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1"));
   if(admin)(await run('UPDATE users SET email=?, password=? WHERE id=?',email,hashPassword(password),admin.id));
   else (await run('INSERT INTO users(name,email,password,role,created_at) VALUES(?,?,?,?,?) RETURNING id','GYMWEAR Admin',email,hashPassword(password),'admin',now()));
   (await run("INSERT INTO settings(key,value) VALUES('admin_password_migrated',?)",now()));
   console.log('Admin demo credentials initialized:',email);
  }
 }));
}
async function resetAdmin(){
 const email=(process.env.ADMIN_EMAIL||'admin@gymwear.local').trim().toLowerCase();
 const pw=process.env.ADMIN_PASSWORD||'12345678';expect(pw.length>=8);
 (await transaction(async ()=>{const admin=(await one("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1"));if(admin)(await run('UPDATE users SET email=?,password=? WHERE id=?',email,hashPassword(pw),admin.id));else (await run('INSERT INTO users(name,email,password,role,created_at) VALUES(?,?,?,?,?) RETURNING id','GYMWEAR Admin',email,hashPassword(pw),'admin',now()));}));
 console.log(`Admin password reset for ${email}`);
}

const attempts=new Map();
function rateLimit(req){const ip=req.socket.remoteAddress||'local';const t=Date.now();let a=attempts.get(ip)||[];a=a.filter(v=>t-v<600000);expect(a.length<25,'tooMany',429);a.push(t);attempts.set(ip,a)}
function getCookies(req){const o={};for(const s of (req.headers.cookie||'').split(';')){const n=s.indexOf('=');if(n>0)o[s.slice(0,n).trim()]=s.slice(n+1).trim();}return o}
async function authUser(req){const t=getCookies(req).gw_session;if(!t||t.length>180)return null;const h=crypto.createHash('sha256').update(t).digest('hex');return (await one(`SELECT u.id,u.name,u.email,u.role,u.phone,u.bonus_balance FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires>?`,h,unix()))||null;}
async function authorize(req,admin=false){const u=(await authUser(req));expect(u,'auth',401);if(admin)expect(u.role==='admin','forbidden',403);return u}
async function setSession(res,id){const token=crypto.randomBytes(32).toString('hex');(await run('INSERT INTO sessions(token_hash,user_id,expires) VALUES(?,?,?)',crypto.createHash('sha256').update(token).digest('hex'),id,unix()+86400*7));res.setHeader('Set-Cookie',`gw_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);}
async function clearSession(req,res){const t=getCookies(req).gw_session;if(t)(await run('DELETE FROM sessions WHERE token_hash=?',crypto.createHash('sha256').update(t).digest('hex')));res.setHeader('Set-Cookie','gw_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');}
function publicUser(u){return u?{id:u.id,name:u.name,email:u.email,phone:u.phone,role:u.role,bonus_balance:u.bonus_balance}:null}
function send(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))}
function sendHTML(res,status,html){res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(html)}
async function body(req){expect(/application\/json/i.test(req.headers['content-type']||''),'general',415);let text='';const maxSize=req.url.startsWith('/api/admin/products/create')?3*1024*1024:64*1024;for await(const part of req){text+=part;expect(text.length<=maxSize,'general',413)}try{const d=JSON.parse(text);expect(d && typeof d==='object'&&!Array.isArray(d));return d}catch(e){if(e.status)throw e;fail('general')}}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function itemsFor(id){return (await all('SELECT product_id,name,size,qty,price,image FROM order_items WHERE order_id=? ORDER BY id',id))}
async function notifyTelegram(id){
 const token=process.env.TELEGRAM_BOT_TOKEN,chat=process.env.TELEGRAM_CHAT_ID;if(!token||!chat)return;
 const o=(await orderObject((await one('SELECT * FROM orders WHERE id=?',id))));
 const text=['GYMWEAR — Жаңа тапсырыс #'+id,'Клиент: '+o.recipient,...o.items.map(i=>i.name+' / '+i.size+' × '+i.qty),'Жалпы: '+o.total+' ₸','Толық ақпарат: админ панель'].join('\n');
 const response=await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,text:text.slice(0,4000)}),signal:AbortSignal.timeout(10000)});if(!response.ok||!(await response.json()).ok)throw Error('Telegram failed');
}
async function notifyEmail(id){
 const user=process.env.MAIL_USER||'ersultantashen@gmail.com';
 const pass=(process.env.MAIL_APP_PASSWORD||'').replace(/\s/g,'');
 if(!pass){console.warn('Email notification skipped: set MAIL_APP_PASSWORD in .env');return;}
 const nodemailer=require('nodemailer');
 const transport=nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,auth:{user,pass},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000});
 const o=(await orderObject((await one('SELECT * FROM orders WHERE id=?',id))));
 const text=['GYMWEAR — Жаңа тапсырыс #'+id,'Клиент: '+o.recipient,'Телефон: '+o.phone,'Мекенжай: '+(o.address||o.pickup_point||'—'),'',...o.items.map(i=>i.name+' / '+i.size+' × '+i.qty+' — '+(i.price*i.qty)+' ₸'),'','Жалпы: '+o.total+' ₸','Төлем: '+o.payment_method,'Күні: '+o.created_at].join('\n');
 await transport.sendMail({from:{name:'GYMWEAR',address:user},to:process.env.ORDER_EMAIL||'ersultantashen@gmail.com',subject:'GYMWEAR — Жаңа тапсырыс #'+id,text});
 console.log('Order email sent #'+id);
}
async function orderObject(row){return {...row,items:(await itemsFor(row.id))}}
async function promoFor(code,subtotal){if(!code)return null;const p=(await one('SELECT * FROM promocodes WHERE code=? AND active=1',code));expect(p&&p.used_count<p.max_uses&&subtotal>=p.min_total&&(!p.expires_at||p.expires_at>=now().slice(0,10)),'promo',400);return p}
async function paymentCalc(input,user){
 const entries=input.items;expect(Array.isArray(entries)&&entries.length>0&&entries.length<=40,'order');const m=new Map();
 for(const e of entries){const id=Number(e.id),qty=Number(e.qty),size=String(e.size||'');expect(Number.isInteger(id)&&Number.isInteger(qty)&&qty>=1&&qty<=20&&SIZES.includes(size),'price');const key=id+':'+size;m.set(key,{id,size,qty:(m.get(key)?.qty||0)+qty});}
 expect([...m.values()].reduce((a,b)=>a+b.qty,0)<=50,'order');const items=[];let subtotal=0;
 for(const e of m.values()){
  const p=(await one('SELECT * FROM products WHERE id=? AND active=1',e.id));expect(p,'closed',409);
  const st=(await one('SELECT qty FROM inventory WHERE product_id=? AND size=?',e.id,e.size));expect(st && st.qty>=e.qty,'stock',409);
  subtotal+=p.price*e.qty;items.push({id:e.id,size:e.size,qty:e.qty,name:p.name,price:p.price,image:p.image});
 }
 const code=safeText(input.promo,40).toUpperCase();const promo=(await promoFor(code,subtotal));const discount=promo?Math.floor(subtotal*promo.percent/100):0;
 const afterDiscount=subtotal-discount;const bonusUsed=Number(input.bonus_used||0);
 expect(Number.isSafeInteger(bonusUsed)&&bonusUsed>=0&&bonusUsed<=user.bonus_balance&&bonusUsed<=Math.floor(afterDiscount*0.3),'bonus');
 return {items,subtotal,discount,bonus_used:bonusUsed,total:afterDiscount-bonusUsed,promo_code:promo?.code||''};
}
async function audit(admin,action,entity,id,detail=''){(await run('INSERT INTO audit_log(admin_id,action,entity,entity_id,detail,created_at) VALUES(?,?,?,?,?,?)',admin.id,action,entity,String(id),safeText(detail,500),now()))}
async function refundStock(order){for(const it of (await itemsFor(order.id)))(await run('UPDATE inventory SET qty=qty+? WHERE product_id=? AND size=?',it.qty,it.product_id,it.size));if(order.bonus_used){(await run('UPDATE users SET bonus_balance=bonus_balance+? WHERE id=?',order.bonus_used,order.user_id));(await run('INSERT INTO bonus_events(user_id,order_id,amount,reason,created_at) VALUES(?,?,?,?,?)',order.user_id,order.id,order.bonus_used,'refund',now()))}if(order.promo_code)(await run('UPDATE promocodes SET used_count=GREATEST(0,used_count-1) WHERE code=?',order.promo_code))}
function receiptHtml(order){const orderId=String(order.id).padStart(6,'0');const format=v=>Number(v||0).toLocaleString('ru-RU')+' ₸';return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>GYMWEAR — Заказ №${orderId}</title><style>body{font-family:Arial,sans-serif;max-width:780px;margin:50px auto;color:#18201e;padding:20px}h1{letter-spacing:-2px;font-size:40px}header{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #18201e}small{letter-spacing:2px}table{width:100%;border-collapse:collapse;margin:35px 0}td,th{padding:12px 6px;text-align:left;border-bottom:1px solid #ddd} .sum{font-size:24px;text-align:right} .print{padding:12px 20px;background:#18201e;color:#fff;border:0;cursor:pointer}@media print{.print{display:none}body{margin:0}}</style></head><body><header><div><small>GYMWEAR / ASTANA</small><h1>Подтверждение заказа</h1></div><div>№ ${orderId}<br>${esc(order.created_at.slice(0,16).replace('T',' '))}</div></header><p>Получатель: <b>${esc(order.recipient)}</b><br>Телефон: ${esc(order.phone)}<br>Получение: ${esc(order.method==='pickup'?'Самовывоз':'Доставка')} · ${esc(order.address)}</p><table><thead><tr><th>Товар</th><th>Размер</th><th>Кол-во</th><th>Сумма</th></tr></thead><tbody>${order.items.map(i=>`<tr><td>${esc(i.name)}</td><td>${esc(i.size)}</td><td>${i.qty}</td><td>${format(i.price*i.qty)}</td></tr>`).join('')}</tbody></table><p style="text-align:right">Скидка: ${format(order.discount)} · Бонусы: ${format(order.bonus_used)}</p><div class="sum">Итого: <b>${format(order.total)}</b></div><p>Оплата: ${esc(order.payment_method==='kaspi_demo'?'Kaspi Pay (демо)': 'При получении')} · ${esc(order.payment_status==='demo_paid'?'Демо-подтверждение':'Ожидает подтверждения')}</p><p><b>Демонстрационный магазин.</b> Этот документ не подтверждает реальную оплату.</p><button onclick="print()" class="print">Печать / Сохранить PDF</button></body></html>`}

async function api(req,res,url){
 const p=url.pathname;const method=req.method;
 const u=(await authUser(req));
 if(method==='GET'&&p==='/api/account/returns'){const user=(await authorize(req));return send(res,200,{returns:(await all('SELECT * FROM return_requests WHERE user_id=? ORDER BY id DESC',user.id))});}
 if(method==='GET'&&p==='/api/admin/database'){
  (await authorize(req,true));
  const queries={Users:'SELECT id,name,email,role,created_at FROM users',Products:'SELECT id,name,color,price,active FROM products',ProductVariants:'SELECT i.product_id,p.name,p.color,i.size,i.qty FROM inventory i JOIN products p ON p.id=i.product_id ORDER BY i.product_id,i.size',Orders:'SELECT id,user_id,status,total,created_at FROM orders',OrderItems:'SELECT id,order_id,product_id,size,qty,price FROM order_items',ReturnRequests:'SELECT * FROM return_requests',Reviews:'SELECT * FROM reviews'};
  return send(res,200,{tables:await Promise.all(Object.entries(queries).map(async ([name,sql])=>{const result=await query(sql);return {name,sql,columns:result.fields.map(c=>c.name),rows:result.rows}}))});
 }
 if(method==='GET'&&p==='/api/admin/returns'){(await authorize(req,true));return send(res,200,{returns:(await all('SELECT r.*,u.email FROM return_requests r JOIN users u ON u.id=r.user_id ORDER BY r.id DESC'))});}
 if(method==='GET'&&p==='/api/health'){await query('SELECT 1');return send(res,200,{ok:true,db:'postgresql',node:process.versions.node});}
 if(method==='GET'&&p==='/api/products'){
  const products=await all(`SELECT p.*, COALESCE(AVG(CASE WHEN r.approved=1 THEN r.rating END),0) rating, COUNT(CASE WHEN r.approved=1 THEN r.id END) review_count FROM products p LEFT JOIN reviews r ON r.product_id=p.id WHERE p.active=1 GROUP BY p.id ORDER BY p.id`);
  const list=await Promise.all(products.map(async p=>({...p,stock:Object.fromEntries((await all('SELECT size,qty FROM inventory WHERE product_id=?',p.id)).map(v=>[v.size,v.qty])),rating:Number(p.rating.toFixed(1))})));return send(res,200,{products:list});
 }
 if(method==='GET'&&p==='/api/auth/me')return send(res,200,{user:publicUser(u)});
 if(method==='GET'&&p==='/api/reviews'){
  const id=Number(url.searchParams.get('product_id'));
  const sql='SELECT r.id,r.product_id,r.rating,r.body,r.created_at,u.name FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.approved=1'+(Number.isInteger(id)&&id>=0?' AND r.product_id=?':'')+' ORDER BY r.id DESC LIMIT 100';
  return send(res,200,{reviews:Number.isInteger(id)&&id>=0?(await all(sql,id)):(await all(sql))});
 }
 if(method==='GET'&&p==='/api/favorites'){const user=(await authorize(req));return send(res,200,{ids:(await all('SELECT product_id FROM favorites WHERE user_id=?',user.id)).map(v=>v.product_id)})}
 if(method==='GET'&&p==='/api/account/orders'){const user=(await authorize(req));return send(res,200,{orders:(await Promise.all((await all('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC',user.id)).map(orderObject)))})}
 if(method==='GET'&&p==='/api/account/bonus'){const user=(await authorize(req));return send(res,200,{balance:user.bonus_balance,events:(await all('SELECT id,order_id,amount,reason,created_at FROM bonus_events WHERE user_id=? ORDER BY id DESC LIMIT 100',user.id))})}
 if(method==='GET'&&/^\/api\/account\/orders\/\d+\/receipt$/.test(p)){
  const user=(await authorize(req));const id=Number(p.split('/')[4]);const row=(await one('SELECT * FROM orders WHERE id=? AND user_id=?',id,user.id));expect(row,'notFound',404);return sendHTML(res,200,receiptHtml((await orderObject(row))));
 }
 if(method==='GET'&&p==='/api/admin/dashboard'){
  const admin=(await authorize(req,true));
  const revenue=(await one("SELECT COALESCE(SUM(total),0) total FROM orders WHERE status!='cancelled'")).total;
  const sold=(await one("SELECT COALESCE(SUM(qty),0) qty FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status!='cancelled'")).qty;
  const recent=(await all(`SELECT SUBSTR(created_at,1,10) day, SUM(total) amount, COUNT(*) orders FROM orders WHERE status!='cancelled' GROUP BY SUBSTR(created_at,1,10) ORDER BY day DESC LIMIT 10`)).reverse();
  const top=(await all(`SELECT i.product_id,i.name,COALESCE(SUM(i.qty),0) qty FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status!='cancelled' GROUP BY i.product_id,i.name ORDER BY qty DESC LIMIT 5`));
  return send(res,200,{stats:{revenue,sold,orders:(await one('SELECT COUNT(*) n FROM orders')).n,users:(await one('SELECT COUNT(*) n FROM users')).n,pending:(await one("SELECT COUNT(*) n FROM orders WHERE status IN ('new','processing')")).n,lowStock:(await one('SELECT COUNT(*) n FROM inventory WHERE qty<=3')).n},recent,top});
 }
 if(method==='GET'&&p==='/api/admin/notifications'){
  (await authorize(req,true));const rows=(await all('SELECT o.*,n.read_at FROM order_notifications n JOIN orders o ON o.id=n.order_id ORDER BY n.order_id DESC LIMIT 100'));
  return send(res,200,{unread:(await one('SELECT COUNT(*) n FROM order_notifications WHERE read_at IS NULL')).n,notifications:(await Promise.all(rows.map(orderObject)))});
 }
 if(method==='GET'&&p==='/api/admin/orders'){
  (await authorize(req,true));const status=safeText(url.searchParams.get('status'),30),search=safeText(url.searchParams.get('search'),100);
  let q=`SELECT o.*,u.name user_name,u.email user_email FROM orders o JOIN users u ON u.id=o.user_id WHERE 1=1`;const args=[];
  if(status&&STATUSES.includes(status)){q+=' AND o.status=?';args.push(status)}
  if(search){q+=' AND (u.email LIKE ? OR o.recipient LIKE ? OR CAST(o.id AS TEXT)=?)';args.push('%'+search+'%','%'+search+'%',search)}
  q+=' ORDER BY o.id DESC LIMIT 500';return send(res,200,{orders:(await Promise.all((await all(q,...args)).map(orderObject)))});
 }
 if(method==='GET'&&p==='/api/admin/products'){
  (await authorize(req,true));return send(res,200,{products:(await Promise.all((await all('SELECT * FROM products ORDER BY id')).map(async v=>({...v,stock:Object.fromEntries((await all('SELECT size,qty FROM inventory WHERE product_id=?',v.id)).map(s=>[s.size,s.qty]))}))))});
 }
 if(method==='GET'&&p==='/api/admin/promos'){(await authorize(req,true));return send(res,200,{promos:(await all('SELECT * FROM promocodes ORDER BY code'))});}
 if(method==='GET'&&p==='/api/admin/reviews'){(await authorize(req,true));return send(res,200,{reviews:(await all('SELECT r.*,u.name,p.name product_name FROM reviews r JOIN users u ON u.id=r.user_id LEFT JOIN products p ON p.id=r.product_id ORDER BY r.id DESC LIMIT 300'))});}
 if(method==='GET'&&p==='/api/admin/users'){(await authorize(req,true));return send(res,200,{users:(await all(`SELECT u.id,u.name,u.email,u.role,u.phone,u.bonus_balance,u.created_at,COUNT(o.id) orders FROM users u LEFT JOIN orders o ON o.user_id=u.id GROUP BY u.id ORDER BY u.id DESC LIMIT 400`))});}
 if(method==='GET'&&p==='/api/admin/audit'){(await authorize(req,true));return send(res,200,{events:(await all(`SELECT a.*,u.email admin_email FROM audit_log a JOIN users u ON u.id=a.admin_id ORDER BY a.id DESC LIMIT 100`))});}
 if(method!=='POST')fail('notFound',404);
 // Reject cross-origin state-changing requests (session cookie is HttpOnly and SameSite=Lax).
 const origin=req.headers.origin;
 if(origin){let o;try{o=new URL(origin)}catch{fail('unsafe',403)}expect((o.hostname==='localhost'||o.hostname==='127.0.0.1')&&Number(o.port||80)===PORT,'unsafe',403)}
 const d=await body(req);
 if(p==='/api/admin/notifications/read'){(await authorize(req,true));(await run('UPDATE order_notifications SET read_at=? WHERE read_at IS NULL AND order_id<=?',now(),Number(d.through)||0));return send(res,200,{ok:true});}
 if(p==='/api/account/returns'){
  const user=(await authorize(req)),id=Number(d.order_id),reason=safeText(d.reason,500);
  expect(reason.length>=5,'missing');
  const result=(await transaction(async ()=>{expect((await one("SELECT id FROM orders WHERE id=? AND user_id=? AND status='completed'",id,user.id)),'notFound',404);expect(!(await one('SELECT id FROM return_requests WHERE order_id=?',id)),'duplicate',409);return (await run('INSERT INTO return_requests(order_id,user_id,reason,created_at,updated_at) VALUES(?,?,?,?,?) RETURNING id',id,user.id,reason,now(),now()));}));return send(res,201,{id:Number(result.lastInsertRowid)});
 }
 if(p==='/api/admin/returns/status'){
  const admin=(await authorize(req,true));const id=Number(d.id),status=d.status;expect(['approved','rejected'].includes(status),'missing');(await transaction(async ()=>{const request=(await one("SELECT * FROM return_requests WHERE id=? AND status='pending'",id));expect(request,'notFound',404);(await run('UPDATE return_requests SET status=?,updated_at=? WHERE id=?',status,now(),id));if(status==='approved'){for(const it of (await itemsFor(request.order_id)))(await run('UPDATE inventory SET qty=qty+? WHERE product_id=? AND size=?',it.qty,it.product_id,it.size));}(await audit(admin,'return_'+status,'return_request',id));}));return send(res,200,{ok:true});
 }

 if(p==='/api/auth/register'||p==='/api/auth/login'){
  rateLimit(req);const email=safeText(d.email,180).toLowerCase(),password=String(d.password||'');expect(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'email');
  let id;
  if(p.endsWith('/register')){
   const name=safeText(d.name,60);expect(name.length>=2&&password.length>=8&&password.length<=128,'missing');
   try{id=Number((await run('INSERT INTO users(name,email,password,role,created_at) VALUES(?,?,?,?,?) RETURNING id',name,email,hashPassword(password),'customer',now())).lastInsertRowid)}
   catch(e){if(e.code==='23505')fail('duplicate',409);throw e}
  }else{const row=(await one('SELECT id,password FROM users WHERE email=?',email));expect(row&&verifyPassword(password,row.password),'login',401);id=row.id}
  (await setSession(res,id));return send(res,200,{user:publicUser((await one('SELECT id,name,email,role,phone,bonus_balance FROM users WHERE id=?',id)))});
 }
 if(p==='/api/auth/logout'){(await clearSession(req,res));return send(res,200,{ok:true})}
 if(p==='/api/profile'){
  const user=(await authorize(req));const name=safeText(d.name,60),phone=safeText(d.phone,30);expect(name.length>=2,'missing');expect(!phone||/^[+\d ()-]{6,30}$/.test(phone),'missing');(await run('UPDATE users SET name=?,phone=? WHERE id=?',name,phone,user.id));return send(res,200,{user:publicUser((await one('SELECT * FROM users WHERE id=?',user.id)))});
 }
 if(p==='/api/favorites/toggle'){
  const user=(await authorize(req));const id=Number(d.product_id);expect(Number.isInteger(id)&&(await one('SELECT id FROM products WHERE id=?',id)),'notFound',404);
  const favorite=await transaction(async()=>{
   const exists=await one('SELECT 1 found FROM favorites WHERE user_id=? AND product_id=?',user.id,id);
   if(exists)await run('DELETE FROM favorites WHERE user_id=? AND product_id=?',user.id,id);else await run('INSERT INTO favorites(user_id,product_id,created_at) VALUES(?,?,?)',user.id,id,now());
   return !exists;
  });
  return send(res,200,{favorite});
 }
 if(p==='/api/promocode/validate'){
  const user=(await authorize(req));const subtotal=Number(d.subtotal);expect(Number.isSafeInteger(subtotal)&&subtotal>=0);const code=safeText(d.code,40).toUpperCase();const promo=(await promoFor(code,subtotal));expect(promo,'promo');return send(res,200,{code,percent:promo.percent,discount:Math.floor(subtotal*promo.percent/100)});
 }
 if(p==='/api/checkout'){
  const user=(await authorize(req));
  const recipient=safeText(d.recipient,100),phone=safeText(d.phone,30),address=safeText(d.address,250);
  const method=safeText(d.method,30),payment=safeText(d.payment_method,30);
  expect(recipient.length>=2&&/^[+\d ()-]{6,30}$/.test(phone),'missing');
  expect(['pickup','delivery'].includes(method)&&['kaspi_demo','cash'].includes(payment),'method');
  expect(method==='pickup'||address.length>=6,'missing');
  const pickup=method==='pickup'?'GYMWEAR ASTANA / DEMO PICKUP (адрес уточняется)':'';
  const result=(await transaction(async ()=>{
   const fresh=(await one('SELECT bonus_balance FROM users WHERE id=?',user.id));
   const calc=(await paymentCalc(d,{...user,bonus_balance:fresh.bonus_balance}));
   const total=calc.total,discount=calc.discount,bonusUsed=calc.bonus_used;
   if(bonusUsed){const change=(await run('UPDATE users SET bonus_balance=bonus_balance-? WHERE id=? AND bonus_balance>=?',bonusUsed,user.id,bonusUsed));expect(change.changes===1,'bonus',409)}
   const cur=(await run(`INSERT INTO orders(user_id,status,total,discount,method,recipient,phone,address,created_at,subtotal,bonus_used,bonus_earned,bonus_awarded,payment_method,payment_status,promo_code,pickup_point,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,user.id,'new',total,discount,method,recipient,phone,method==='pickup'?pickup:address,now(),calc.subtotal,bonusUsed,Math.floor(total*0.05),0,payment,payment==='kaspi_demo'?'demo_paid':'pending',calc.promo_code,pickup,now()));
   const id=Number(cur.lastInsertRowid);
   for(const it of calc.items){const updated=(await run('UPDATE inventory SET qty=qty-? WHERE product_id=? AND size=? AND qty>=?',it.qty,it.id,it.size,it.qty));expect(updated.changes===1,'stock',409);(await run('INSERT INTO order_items(order_id,product_id,name,size,qty,price,image) VALUES(?,?,?,?,?,?,?)',id,it.id,it.name,it.size,it.qty,it.price,it.image))}
   if(calc.promo_code){const p=(await run('UPDATE promocodes SET used_count=used_count+1 WHERE code=? AND active=1 AND used_count<max_uses',calc.promo_code));expect(p.changes===1,'promo',409)}
   if(bonusUsed)(await run('INSERT INTO bonus_events(user_id,order_id,amount,reason,created_at) VALUES(?,?,?,?,?)',user.id,id,-bonusUsed,'redeem',now()));
   (await run('INSERT INTO order_notifications(order_id,created_at) VALUES(?,?)',id,now()));
   return {id,total,status:'new',payment_status:payment==='kaspi_demo'?'demo_paid':'pending',bonus_earned:Math.floor(total*0.05)};
  }));send(res,201,result);notifyEmail(result.id).catch(e=>console.error("Order email failed #"+result.id, e.code||e.message));notifyTelegram(result.id).catch(()=>console.error('Telegram notification failed; order saved in admin inbox'));return;
 }
 if(/^\/api\/account\/orders\/\d+\/cancel$/.test(p)){
  const user=(await authorize(req));const id=Number(p.split('/')[4]);const result=(await transaction(async ()=>{const ord=(await one('SELECT * FROM orders WHERE id=? AND user_id=?',id,user.id));expect(ord,'notFound',404);expect(['new','processing'].includes(ord.status),'status',409);(await refundStock(ord));(await run("UPDATE orders SET status='cancelled',updated_at=? WHERE id=?",now(),id));return {ok:true}}));return send(res,200,result);
 }
 if(p==='/api/reviews/create'){
  const user=(await authorize(req));const id=Number(d.product_id),rating=Number(d.rating),text=safeText(d.body,1000);
  expect(Number.isInteger(id)&&Number.isInteger(rating)&&rating>=1&&rating<=5&&text.length>=10&&text.length<=1000,'missing');
  expect((await one(`SELECT 1 ok FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.user_id=? AND o.status='completed' AND i.product_id=?`,user.id,id)),'review',403);
  (await run('INSERT INTO reviews(user_id,product_id,rating,body,created_at,approved) VALUES(?,?,?,?,?,1) ON CONFLICT(user_id,product_id) DO UPDATE SET rating=excluded.rating,body=excluded.body,created_at=excluded.created_at,approved=1',user.id,id,rating,text,now()));return send(res,200,{ok:true});
 }
 if(p==='/api/admin/orders/status'){
  const admin=(await authorize(req,true)),id=Number(d.id),status=safeText(d.status,30);
  expect(Number.isInteger(id)&&STATUSES.includes(status),'status');
  const result=(await transaction(async ()=>{
   const ord=(await one('SELECT * FROM orders WHERE id=?',id));expect(ord,'notFound',404);
   expect(!['cancelled','completed'].includes(ord.status),'completed',409);
   const idx=STATUSES.indexOf(ord.status),next=STATUSES.indexOf(status);expect(status==='cancelled'||next>idx,'status',409);
   if(status==='cancelled')(await refundStock(ord));
   let bonus_earned=ord.bonus_earned;
   if(status==='completed'&&!ord.bonus_awarded){bonus_earned=Math.floor(ord.total*0.05);(await run('UPDATE users SET bonus_balance=bonus_balance+? WHERE id=?',bonus_earned,ord.user_id));(await run('INSERT INTO bonus_events(user_id,order_id,amount,reason,created_at) VALUES(?,?,?,?,?)',ord.user_id,ord.id,bonus_earned,'earn',now()));}
   (await run('UPDATE orders SET status=?,updated_at=?,bonus_earned=?,bonus_awarded=?,payment_status=? WHERE id=?',status,now(),bonus_earned,status==='completed'?1:ord.bonus_awarded,status==='completed'?'paid':ord.payment_status,id));
   (await audit(admin,'status','order',id,`${ord.status} → ${status}`));return {ok:true};
  }));return send(res,200,result);
 }
 if(p==='/api/admin/products/create'){
  const admin=(await authorize(req,true)),name=safeText(d.name,130),category=safeText(d.category,40),price=Number(d.price),color=safeText(d.color,90),colorKk=safeText(d.color_kk,90);
  expect(name.length>=3&&color.length>=2&&Number.isSafeInteger(price)&&price>=1&&price<=10000000&&['tee','tank','bottom','protein','gainer','creatine'].includes(category),'price');
  const descRu=safeText(d.description_ru,800),descKk=safeText(d.description_kk,800);
  let image='/assets/product-0.webp';let imageBuffer=null;let ext='webp';
  if(d.image_data){
   const m=String(d.image_data).match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
   expect(m,'price');ext=m[1]==='jpeg'?'jpg':m[1];imageBuffer=Buffer.from(m[2],'base64');
   expect(imageBuffer.length>=100&&imageBuffer.length<=1.5*1024*1024,'price');
   const signature=ext==='png'?imageBuffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):ext==='jpg'?imageBuffer[0]===255&&imageBuffer[1]===216&&imageBuffer[2]===255:imageBuffer.toString('ascii',0,4)==='RIFF'&&imageBuffer.toString('ascii',8,12)==='WEBP';
   expect(signature,'price');
   image=`/uploads/${crypto.randomUUID()}.${ext}`;
  }
  const uploadDir=path.join(PUBLIC,'uploads');
  if(imageBuffer){fs.mkdirSync(uploadDir,{recursive:true});fs.writeFileSync(path.join(uploadDir,path.basename(image)),imageBuffer,{flag:'wx'});}
  const id=(await transaction(async ()=>{
   const next=(await one('SELECT COALESCE(MAX(id),0)+1 id FROM products')).id;
   (await run(`INSERT INTO products(id,name,category,color,color_kk,description_ru,description_kk,label,image,price,old_price,active,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,next,name,category,color,colorKk,descRu,descKk,category,image,price,null,1,now()));
   for(const size of sizesFor(category))(await run('INSERT INTO inventory(product_id,size,qty) VALUES(?,?,0)',next,size));
   (await audit(admin,'create','product',next,name));return next;
  }));return send(res,201,{ok:true,id});
 }
 if(p==='/api/admin/products/save'){
  const admin=(await authorize(req,true)),id=Number(d.id),name=safeText(d.name,130),price=Number(d.price),oldPrice=(d.old_price===null||d.old_price==='')?null:Number(d.old_price);
  const descRu=safeText(d.description_ru,800),descKk=safeText(d.description_kk,800);
  const category=safeText(d.category,40),active=d.active?1:0;
  expect(Number.isInteger(id)&&name.length>=3&&Number.isSafeInteger(price)&&price>=1&&price<=10000000&&['tee','tank','bottom','protein','gainer','creatine'].includes(category),'price');
  expect(oldPrice===null||(Number.isInteger(oldPrice)&&oldPrice>price),'price');
  const exists=(await one('SELECT id FROM products WHERE id=?',id));expect(exists,'notFound',404);
  (await transaction(async ()=>{(await run(`UPDATE products SET name=?,price=?,old_price=?,category=?,description_ru=?,description_kk=?,active=? WHERE id=?`,name,price,oldPrice,category,descRu,descKk,active,id));(await audit(admin,'edit','product',id,`${name}: ${price} KZT`))}));
  return send(res,200,{ok:true});
 }
 if(p==='/api/admin/inventory/save'){
  const admin=(await authorize(req,true)),id=Number(d.product_id),qty=Number(d.qty),size=safeText(d.size,5);
  expect(Number.isInteger(id)&&SIZES.includes(size)&&Number.isInteger(qty)&&qty>=0&&qty<=9999,'price');expect((await one('SELECT id FROM products WHERE id=?',id)),'notFound',404);
  (await transaction(async ()=>{(await run('INSERT INTO inventory(product_id,size,qty) VALUES(?,?,?) ON CONFLICT(product_id,size) DO UPDATE SET qty=excluded.qty',id,size,qty));(await audit(admin,'stock','product',id,`${size}: ${qty}`))}));return send(res,200,{ok:true});
 }
 if(p==='/api/admin/promos/save'){
  const admin=(await authorize(req,true)),code=safeText(d.code,40).toUpperCase();const percent=Number(d.percent),active=d.active?1:0,max=Number(d.max_uses),min=Number(d.min_total),expires=safeText(d.expires_at,10);
  expect(/^[A-Z0-9_-]{3,30}$/.test(code)&&Number.isInteger(percent)&&percent>0&&percent<=70&&Number.isInteger(max)&&max>=1&&max<=1000000&&Number.isInteger(min)&&min>=0&&min<=10000000&&(!expires||/^\d{4}-\d{2}-\d{2}$/.test(expires)),'promo');
  (await transaction(async ()=>{(await run(`INSERT INTO promocodes(code,percent,active,max_uses,min_total,expires_at) VALUES(?,?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET percent=excluded.percent,active=excluded.active,max_uses=excluded.max_uses,min_total=excluded.min_total,expires_at=excluded.expires_at`,code,percent,active,max,min,expires));(await audit(admin,'promo','promo',code,`${percent}%`))}));return send(res,200,{ok:true});
 }
 if(p==='/api/admin/reviews/moderate'){
  const admin=(await authorize(req,true)),id=Number(d.id),approved=d.approved?1:0;expect(Number.isInteger(id)&&(await one('SELECT id FROM reviews WHERE id=?',id)),'notFound',404);
  (await transaction(async ()=>{(await run('UPDATE reviews SET approved=? WHERE id=?',approved,id));(await audit(admin,'moderate','review',id,approved?'approve':'hide'))}));return send(res,200,{ok:true});
 }
 fail('notFound',404);
}
function staticFile(req,res,url){
 if(req.method!=='GET')return send(res,405,{error:'Method Not Allowed'});
 const pathname=url.pathname==='/'||url.pathname==='/admin'?'/index.html':url.pathname;
 const relative=decodeURIComponent(pathname).replace(/^\/+/, '');
 const absolute=path.resolve(PUBLIC,relative);
 if(!absolute.startsWith(PUBLIC+path.sep) || !fs.existsSync(absolute)||!fs.statSync(absolute).isFile()){res.writeHead(404);return res.end('Not Found')}
 const ext=path.extname(absolute).toLowerCase();const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon'}[ext]||'application/octet-stream';
 res.writeHead(200,{'Content-Type':mime,'X-Content-Type-Options':'nosniff','Cache-Control':ext==='.webp'?'public, max-age=604800':'no-store'});fs.createReadStream(absolute).pipe(res);
}
const server=http.createServer(async(req,res)=>{const lang=(req.headers['x-lang']==='kk')?'kk':'ru';try{
 const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
 if(url.pathname.startsWith('/api/'))await api(req,res,url);else staticFile(req,res,url);
}catch(e){if(res.headersSent){res.end();return}const code=e.code||'general';if(!e.status)console.error('Server error:',e);send(res,e.status||500,{error:LANGS[lang][code]||LANGS[lang].general,code})}});
if(require.main===module){
 (async()=>{await initialize();if(process.argv.includes('--admin-reset')){await resetAdmin();await db.end();return;}server.listen(PORT,HOST,()=>console.log(`GYMWEAR / Node.js + PostgreSQL: http://${HOST}:${PORT}`));})().catch(async e=>{console.error('PostgreSQL startup failed:',e.message);await db.end();process.exitCode=1;});
}
module.exports={server,db,initialize,hashPassword,verifyPassword};
