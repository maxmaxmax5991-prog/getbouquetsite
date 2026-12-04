// Shared persistent cache. Only coordinates/provider responses; delivery prices stay live.
const NOW = () => Math.floor(Date.now() / 1000);
function query(sql, params) { return $app.auxDB().newQuery(sql).bind(params || {}); }
function read(key) {
  const row = new DynamicModel({payload: '', expires: 0, owner: '', lease_until: 0});
  try { query('SELECT payload, expires, owner, lease_until FROM geo_response_cache WHERE key={:key}', {key}).one(row); return row; }
  catch (_) { return null; }
}
function metric(service, event, status) {
  try { query('INSERT INTO geo_request_usage(day,service,event,status,count) VALUES({:day},{:service},{:event},{:status},1) ON CONFLICT(day,service,event,status) DO UPDATE SET count=count+1',
    {day: new Date().toISOString().slice(0,10),service,event,status: +status || 0}).execute(); } catch (_) {}
}
function identity(url) {
  const [base, raw] = url.split('?');
  const parts = (raw || '').split('&').filter(Boolean).map(p => {
    const i=p.indexOf('=');const k=decodeURIComponent(p.slice(0,i));let v=decodeURIComponent(p.slice(i+1).replace(/\+/g,' '));
    if (k==='geocode' || k==='text') v=v.toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').trim();
    return [k,v];
  }).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const key = (parts.find(p=>p[0]==='apikey') || [,''])[1];
  const service=base.indexOf('geocode-maps.')>=0?'geocoder':'suggest';
  return {key:$security.sha256(base+'\n'+parts.map(p=>p[0]+'='+p[1]).join('\n')),
    block:'block:'+$security.sha256(service+'|'+key),service,
    house:parts.some(p=>p[0]==='types' && p[1]==='house')};
}
function saved(key, value, ttl) {
  query('INSERT INTO geo_response_cache(key,payload,expires,owner,lease_until) VALUES({:key},{:payload},{:expires},\'\',0) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,expires=excluded.expires,owner=\'\',lease_until=0',
    {key,payload:JSON.stringify(value),expires:NOW()+ttl}).execute();
}
function unpack(row) { if (row && +row.expires>NOW()) { try { return JSON.parse(row.payload); } catch (_) {} } return null; }
function ttlFor(id, result) {
  if (!result.ok) return result.status===403 || result.status===429 ? 300 : 30;
  if (id.service==='suggest') return result.data && result.data.results && result.data.results.length ? (id.house?7*86400:1800) : 900;
  try {
    const members=result.data.response.GeoObjectCollection.featureMember;
    if (!members.length) return 3600;
    const m=members[0].GeoObject.metaDataProperty.GeocoderMetaData;
    return m.kind==='house' && ['exact','number','near'].indexOf(m.precision)>=0 ? 7*86400 : 3600;
  } catch (_) { return 30; }
}
function upstream(url, id) {
  try {
    const res=$http.send({url,method:'GET',headers:{Referer:'https://venikoff.net/'},timeout:20});const status=+res.statusCode;
    metric(id.service,'upstream',status);
    if (status>=400) {
      let reason='';try { reason=String((res.json || {}).message || (res.json || {}).error || '').slice(0,180); } catch (_) {}
      // Do not log URLs, keys, or the customer's address.
      console.log('geo-provider',JSON.stringify({service:id.service,status,reason}));
      const error=status===403?'Карты временно недоступны: проверьте лимит и доступ ключа.':status===429?'Сервис карт временно ограничил запросы. Попробуйте чуть позже.':`Карты ответили ошибкой ${status}.`;
      return {ok:false,status,error};
    }
    if (!res.json) return {ok:false,status,error:'Карты ответили непонятно.'};
    return {ok:true,status,data:res.json};
  } catch (_) { metric(id.service,'upstream',0);return {ok:false,status:0,error:'Нет связи с картами.'}; }
}
function get(url) {
  const id=identity(url);let owner='';
  try {
    let hit=unpack(read(id.key));if (hit) {metric(id.service,'hit',hit.status);return hit;}
    let blocked=unpack(read(id.block));if (blocked) {metric(id.service,'backoff',blocked.status);return blocked;}
    owner=$security.randomString(24);
    const deadline=Date.now()+22000;
    while (true) {
      query('INSERT INTO geo_response_cache(key,payload,expires,owner,lease_until) VALUES({:key},\'\',0,{:owner},{:lease}) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,lease_until=excluded.lease_until WHERE geo_response_cache.expires<={:now} AND geo_response_cache.lease_until<={:now}',
        {key:id.key,owner,lease:NOW()+25,now:NOW()}).execute();
      const row=read(id.key);hit=unpack(row);
      if (hit) {metric(id.service,'hit',hit.status);return hit;}
      if (row && row.owner===owner) break;
      if (Date.now()>=deadline) {metric(id.service,'wait_timeout',0);return {ok:false,error:'Адрес ещё проверяется. Попробуйте через несколько секунд.'};}
      sleep(50);
    }
    // Another address may have discovered a provider-wide limit while we waited.
    blocked=unpack(read(id.block));
    const result=blocked || upstream(url,id);
    if (blocked) metric(id.service,'backoff',blocked.status);
    else if (result.status===403 || result.status===429) saved(id.block,result,300);
    saved(id.key,result,ttlFor(id,result));
    // Bounded storage; maintenance only once per hour, outside request transactions.
    try {
      query('DELETE FROM geo_response_cache WHERE key IN (SELECT key FROM geo_response_cache WHERE expires < {:old} AND lease_until < {:now} LIMIT 50)',{old:NOW()-86400,now:NOW()}).execute();
    } catch (_) {}
    return result;
  } catch (_) {
    metric(id.service,'cache_error',0);
    // No unbounded upstream fallback if storage is unavailable.
    return {ok:false,error:'Проверка адреса временно недоступна. Попробуйте чуть позже.'};
  }
}
module.exports={get,identity,ttlFor};
