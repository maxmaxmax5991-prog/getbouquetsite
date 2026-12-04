const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const root=process.argv[2]||'server/pb_hooks/lib';
const db=new DatabaseSync(':memory:');
db.exec("CREATE TABLE geo_response_cache(key TEXT PRIMARY KEY,payload TEXT NOT NULL DEFAULT '',expires INTEGER DEFAULT 0,owner TEXT DEFAULT '',lease_until INTEGER DEFAULT 0);CREATE TABLE geo_request_usage(day TEXT,service TEXT,event TEXT,status INTEGER,count INTEGER,PRIMARY KEY(day,service,event,status));");
let calls=0,status=200,now=Date.now();
const body={response:{GeoObjectCollection:{featureMember:[{GeoObject:{Point:{pos:'37.68 55.79'},metaDataProperty:{GeocoderMetaData:{kind:'house',precision:'exact',text:'Москва, тестовый дом'}}}}]}}};
const fakeDate=class extends Date {static now(){return now;}};
const app={db:()=>({newQuery(sql){let params={};return {bind(p){params=p;return this;},execute(){return db.prepare(sql.replace(/\{:([^}]+)\}/g,':$1')).run(params);},one(target){const row=db.prepare(sql.replace(/\{:([^}]+)\}/g,':$1')).get(params);if(!row)throw Error('missing');Object.assign(target,row);}}}}),findRecordsByFilter:()=>[{id:'z',get:k=>({radius_km:999,price:500,free_from:10000,name:'Зона'}[k])}]};
app.auxDB=app.db;
const sandbox={module:{exports:{}},$app:app,Date:fakeDate,DynamicModel:class {constructor(x){Object.assign(this,x)}},$http:{send(options){assert.equal(options.headers.Referer,'https://venikoff.net/');calls++;return {statusCode:status,json:status===200?body:{message:'rate limited'}}}},$security:{sha256:s=>crypto.createHash('sha256').update(s).digest('hex'),randomString:n=>crypto.randomBytes(n).toString('hex')},sleep(){now+=50},console:{log(){}}};
vm.runInNewContext(fs.readFileSync(root+'/geo-cache.js','utf8'),sandbox);const cache=sandbox.module.exports;
const url=q=>'https://geocode-maps.yandex.ru/1.x/?apikey=private&format=json&results=1&lang=ru_RU&ll=37.6173,55.7558&spn=1.2,0.8&geocode='+encodeURIComponent(q);
assert(cache.get(url('МОСКВА   дом 1')).ok);assert(cache.get(url('москва дом 1')).ok);assert.equal(calls,1);
// Persistent across a separate JS VM/module instance.
const other={...sandbox,module:{exports:{}}};vm.runInNewContext(fs.readFileSync(root+'/geo-cache.js','utf8'),other);assert(other.module.exports.get(url('москва дом 1')).ok);assert.equal(calls,1);
now+=8*86400000;assert(cache.get(url('москва дом 1')).ok);assert.equal(calls,2);
status=403;assert.equal(cache.get(url('дом 2')).status,403);const blockedCalls=calls;assert.equal(cache.get(url('дом 3')).status,403);assert.equal(calls,blockedCalls);
// Cached success still works while the provider rejects new requests.
assert(cache.get(url('москва дом 1')).ok);assert.equal(calls,blockedCalls);
now+=301000;status=200;assert(cache.get(url('дом 3')).ok);assert.equal(calls,blockedCalls+1);
// A concurrent request owns the lease: wait for its result, never send a duplicate.
const busy=url('дом concurrent'),identity=cache.identity(busy);
db.prepare('INSERT INTO geo_response_cache(key,owner,lease_until)VALUES(?,?,?)').run(identity.key,'other-request',Math.floor(now/1000)+25);
const before=calls;sandbox.sleep=()=>{now+=50;db.prepare("UPDATE geo_response_cache SET payload=?,expires=?,owner='',lease_until=0 WHERE key=?").run(JSON.stringify({ok:true,status:200,data:body}),Math.floor(now/1000)+60,identity.key);};
assert(cache.get(busy).ok);assert.equal(calls,before);
// A different house is not an alias of the old one.
assert.notEqual(cache.identity(url('дом 1')).key,cache.identity(url('дом 11')).key);
// Price and free-delivery threshold are recalculated for each cart.
const geoSandbox={module:{exports:{}},__hooks:'/hooks',require:p=>{assert(p.endsWith('/geo-cache.js'));return cache;}};
vm.runInNewContext(fs.readFileSync(root+'/geo.js','utf8'),geoSandbox);const geo=geoSandbox.module.exports;
const settings={get:k=>({ymaps_key:'private',origin_lat:55.78,origin_lon:37.67,km_factor:1.3}[k])};
const order={street:'Москва, тестовая улица',house:'1'};const a=geo.check(app,settings,order,5000),b=geo.check(app,settings,order,12000);
assert(a.ok&&b.ok);assert.equal(a.price,500);assert.equal(b.price,0);assert.equal(a.lat,b.lat);
const usage=db.prepare("SELECT sum(count) AS n FROM geo_request_usage WHERE event='hit'").get();assert(usage.n>=4);
console.log('PASS: shared cache, expiry, provider backoff, single flight, exact house keys, live delivery pricing.');
