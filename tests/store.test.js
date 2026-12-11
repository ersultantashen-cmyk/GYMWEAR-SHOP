'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const ROOT=path.resolve(__dirname,'..');
async function freePort(){return new Promise((resolve,reject)=>{const s=net.createServer().listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port))});s.on('error',reject)})}
async function boot(database){
 const port=await freePort();const child=spawn(process.execPath,[path.join(ROOT,'server.js')],{cwd:ROOT,env:{...process.env,PORT:String(port),DB_PATH:database,HOST:'127.0.0.1',ADMIN_EMAIL:'admin@gymwear.local',ADMIN_PASSWORD:'12345678'},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
 const base=`http://127.0.0.1:${port}`;const until=Date.now()+15000;
 while(Date.now()<until){if(child.exitCode!==null)throw Error('Server exited: '+logs);try{const r=await fetch(base+'/api/health');if(r.ok)return {child,base,logs:()=>logs}}catch{}await new Promise(r=>setTimeout(r,80))}
 child.kill();throw Error('Server not ready: '+logs);
}
function client(base){let cookie='';return async function(req,body,lang='ru'){
 const r=await fetch(base+'/api'+req,{method:body===undefined?'GET':'POST',headers:{'X-Lang':lang,...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const set=r.headers.get('set-cookie');if(set)cookie=set.split(';')[0];let data;const txt=await r.text();try{data=JSON.parse(txt)}catch{data=txt}return {status:r.status,data};
}}
const email='buyer@demo.local';
const pw='test-password-123456';

test('full purchase, stock, promo, bonus, favorites, review, admin lifecycle and Kazakh API',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'gymwear-e2e-'));const dbfile=path.join(tmp,'store.sqlite3');const srv=await boot(dbfile);let uploadedImg=null;t.after(()=>{srv.child.kill('SIGTERM');if(uploadedImg)fs.rmSync(uploadedImg,{force:true});fs.rmSync(tmp,{recursive:true,force:true})});
 const buyer=client(srv.base),admin=client(srv.base),guest=client(srv.base);
 let r=await guest('/products');assert.equal(r.status,200);assert.equal(r.data.products.length,17); for(const c of ["protein","gainer","creatine"]) assert.equal(r.data.products.filter(p=>p.category===c).length,3);assert.equal(r.data.products[0].stock.M,12);
 r=await guest('/admin/dashboard');assert.equal(r.status,401);
 r=await buyer('/auth/register',{name:'Тестовый покупатель',email,password:pw});assert.equal(r.status,200);assert.equal(r.data.user.role,'customer');
 r=await guest('/auth/register',{name:'Дубликат',email,password:pw},'kk');assert.equal(r.status,409);assert.match(r.data.error,/пошта/);
 r=await buyer('/auth/me');assert.equal(r.data.user.email,email);
 r=await buyer('/favorites/toggle',{product_id:0});assert.equal(r.data.favorite,true);r=await buyer('/favorites');assert.deepEqual(r.data.ids,[0]);
 r=await buyer('/promocode/validate',{code:'GYM10',subtotal:33000});assert.equal(r.data.discount,3300);
 const payload={recipient:'Тестовый покупатель',phone:'+7 777 123 45 67',method:'delivery',address:'Астана, улица Абая, 1',payment_method:'kaspi_demo',promo:'GYM10',bonus_used:0,items:[{id:0,size:'M',qty:2,price:1}]};
 r=await buyer('/checkout',payload);assert.equal(r.status,201);assert.equal(r.data.total,29700);const orderId=r.data.id;assert.equal(r.data.payment_status,'demo_paid');
 r=await guest('/products');assert.equal(r.data.products[0].stock.M,10);
 r=await buyer('/account/orders');assert.equal(r.status,200);assert.equal(r.data.orders[0].id,orderId);assert.equal(r.data.orders[0].items[0].price,16500);
 r=await buyer('/reviews/create',{product_id:0,rating:5,body:'Отличная одежда, соответствует описанию'});assert.equal(r.status,403);
 r=await admin('/auth/login',{email:'admin@gymwear.local',password:'12345678'});assert.equal(r.status,200);assert.equal(r.data.user.role,'admin');
 r=await buyer('/admin/dashboard');assert.equal(r.status,403);
 r=await buyer('/admin/notifications');assert.equal(r.status,403);
 r=await admin('/admin/notifications');assert.equal(r.data.unread,1);assert.equal(r.data.notifications[0].id,orderId);assert.equal(r.data.notifications[0].items[0].qty,2);
 r=await admin('/admin/notifications/read',{through:orderId});assert.equal(r.status,200);
 r=await admin('/admin/notifications');assert.equal(r.data.unread,0);assert.ok(r.data.notifications[0].read_at);
 r=await admin('/admin/orders');assert.equal(r.data.orders[0].id,orderId);
 for(const s of ['processing','packed','shipped','completed']){r=await admin('/admin/orders/status',{id:orderId,status:s});assert.equal(r.status,200,`${s}: ${JSON.stringify(r.data)}`)}
 r=await guest('/account/returns');assert.equal(r.status,401);
 r=await buyer('/account/returns',{order_id:orderId,reason:'Размер не подошёл'});assert.equal(r.status,201);const returnId=r.data.id;
 r=await buyer('/account/returns',{order_id:orderId,reason:'Повторная заявка'});assert.equal(r.status,409);
 r=await buyer('/admin/returns/status',{id:returnId,status:'approved'});assert.equal(r.status,403);
 r=await admin('/admin/returns');assert.equal(r.data.returns[0].id,returnId);
 r=await admin('/admin/returns/status',{id:returnId,status:'approved'});assert.equal(r.status,200);
 r=await buyer('/account/returns');assert.equal(r.data.returns[0].status,'approved');
 r=await guest('/products');assert.equal(r.data.products[0].stock.M,12);
 r=await buyer('/admin/database');assert.equal(r.status,403);
 r=await admin('/admin/database');assert.equal(r.status,200);assert.equal(r.data.tables.find(t=>t.name==='ProductVariants').rows.find(v=>v.product_id===0&&v.size==='M').qty,12);assert.equal(r.data.tables.find(t=>t.name==='ReturnRequests').rows[0].status,'approved');
 r=await admin('/admin/returns/status',{id:returnId,status:'rejected'});assert.equal(r.status,404);
 r=await buyer('/auth/me');assert.equal(r.data.user.bonus_balance,1485);
 r=await buyer('/reviews/create',{product_id:0,rating:5,body:'Отличная одежда, соответствует описанию'});assert.equal(r.status,200);
 r=await guest('/reviews?product_id=0');assert.equal(r.data.reviews.length,1);
 r=await admin('/admin/reviews');assert.equal(r.data.reviews.length,1);const reviewId=r.data.reviews[0].id;
 r=await admin('/admin/reviews/moderate',{id:reviewId,approved:false});assert.equal(r.status,200);
 r=await guest('/reviews?product_id=0');assert.equal(r.data.reviews.length,0);
 const pickup={recipient:'Тестовый покупатель',phone:'+7 777 123 45 67',method:'pickup',address:'',payment_method:'cash',bonus_used:1000,promo:'',items:[{id:1,size:'L',qty:1}]};
 r=await buyer('/checkout',pickup);assert.equal(r.status,201,JSON.stringify(r.data));assert.equal(r.data.total,28000);const secondId=r.data.id;
 r=await buyer('/auth/me');assert.equal(r.data.user.bonus_balance,485);
 r=await buyer(`/account/orders/${secondId}/cancel`,{});assert.equal(r.status,200);
 r=await buyer('/auth/me');assert.equal(r.data.user.bonus_balance,1485);
 r=await guest('/products');assert.equal(r.data.products.find(x=>x.id===1).stock.L,12);
 r=await buyer('/account/orders');assert.equal(r.data.orders[0].status,'cancelled');assert.equal(r.data.orders[0].address.includes('DEMO PICKUP'),true);
 r=await admin('/admin/products/save',{id:0,name:'Essential Oversized Updated',price:17000,old_price:19000,category:'tee',active:true,description_ru:'Новая модель',description_kk:'Жаңа үлгі'});assert.equal(r.status,200);
 r=await guest('/products');assert.equal(r.data.products[0].price,17000);
 r=await admin('/admin/inventory/save',{product_id:0,size:'XL',qty:2});assert.equal(r.status,200);
 r=await admin('/admin/products/create',{name:'New Training Set',category:'bottom',color:'Black',color_kk:'Қара',price:22000,description_ru:'Новый комплект',description_kk:'Жаңа жиынтық',image_data:'data:image/webp;base64,'+fs.readFileSync(path.join(ROOT,'public/assets/product-1.webp')).toString('base64')});assert.equal(r.status,201);const createdId=r.data.id;const createdProduct=(await admin('/admin/products')).data.products.find(x=>x.id===createdId);assert.match(createdProduct.image,/^\/uploads\//);uploadedImg=path.join(ROOT,'public',createdProduct.image);assert.equal((await fetch(srv.base+createdProduct.image)).status,200);
 r=await admin('/admin/inventory/save',{product_id:createdId,size:'M',qty:6});assert.equal(r.status,200);
 r=await guest('/products');assert.equal(r.data.products.length,18);assert.equal(r.data.products.find(x=>x.id===createdId).stock.M,6);
 r=await admin('/admin/promos/save',{code:'NEW20',percent:20,max_uses:10,min_total:20000,expires_at:'',active:true});assert.equal(r.status,200);
 r=await admin('/admin/promos');assert.ok(r.data.promos.some(x=>x.code==='NEW20'));
 r=await admin('/admin/audit');assert.ok(r.data.events.length>=7);
 r=await admin('/admin/users');assert.ok(r.data.users.some(x=>x.email===email));
 r=await buyer('/account/bonus');assert.ok(r.data.events.some(x=>x.reason==='earn'));
 // Customer cannot complete an order / spoof admin.
 r=await buyer('/admin/orders/status',{id:orderId,status:'cancelled'});assert.equal(r.status,403);
 r=await buyer('/auth/logout',{});assert.equal(r.status,200);r=await buyer('/account/orders');assert.equal(r.status,401);
 r=await buyer('/auth/login',{email,password:pw});assert.equal(r.status,200);r=await buyer('/account/orders');assert.equal(r.data.orders.length,2);
});

test('migrates previous Python SQLite schema without dropping orders or accounts',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'gymwear-migrate-'));const dbfile=path.join(tmp,'legacy.sqlite3');
 const db=new DatabaseSync(dbfile);const salt=crypto.randomBytes(16).toString('hex');const secret='oldaccountpass';const hashed=salt+'$'+crypto.pbkdf2Sync(secret,Buffer.from(salt,'hex'),260000,32,'sha256').toString('hex');
 db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,password TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'customer',created_at TEXT NOT NULL);
 CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE inventory(product_id INTEGER NOT NULL,size TEXT NOT NULL,qty INTEGER NOT NULL,PRIMARY KEY(product_id,size));
 CREATE TABLE orders(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,status TEXT NOT NULL,total INTEGER NOT NULL,discount INTEGER NOT NULL DEFAULT 0,method TEXT NOT NULL,recipient TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE order_items(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,product_id INTEGER NOT NULL,name TEXT NOT NULL,size TEXT NOT NULL,qty INTEGER NOT NULL,price INTEGER NOT NULL);
 CREATE TABLE reviews(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,product_id INTEGER NOT NULL,rating INTEGER NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(user_id,product_id));
 CREATE TABLE promocodes(code TEXT PRIMARY KEY,percent INTEGER NOT NULL,active INTEGER NOT NULL DEFAULT 1);`);
 db.prepare('INSERT INTO users(id,name,email,password,role,created_at) VALUES(?,?,?,?,?,?)').run(1,'Старый пользователь','legacy@test.local',hashed,'customer',new Date().toISOString());
 db.exec("INSERT INTO orders(id,user_id,status,total,discount,method,recipient,phone,address,created_at) VALUES(1,1,'new',12000,0,'delivery','Старый пользователь','+77001234567','Астана','2026-11-01T15:00:00Z');INSERT INTO inventory VALUES(0,'M',7)");db.close();
 const srv=await boot(dbfile);t.after(()=>{srv.child.kill();fs.rmSync(tmp,{recursive:true,force:true})});const old=client(srv.base);
 let r=await old('/auth/login',{email:'legacy@test.local',password:secret});assert.equal(r.status,200,JSON.stringify(r.data));
 r=await old('/account/orders');assert.equal(r.data.orders.length,1);assert.equal(r.data.orders[0].total,12000);
 r=await old('/auth/me');assert.equal(r.data.user.bonus_balance,0);
 r=await old('/products');assert.equal(r.data.products.find(x=>x.id===0).stock.M,7);
});
