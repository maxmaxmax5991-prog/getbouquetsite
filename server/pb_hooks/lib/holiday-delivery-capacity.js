const DAY='2026-11-29',LIMIT=1000,KEY='holiday-delivery-closed:2026-11-29:1000';
function decide(count,latched,stale){return {day:DAY,limit:LIMIT,count,closed:!!latched||count>=LIMIT,unavailable:!!stale&&!latched&&count<LIMIT,pickup_from:'15:00',message:'Приём доставок на 29 ноября завершён. Доступен самовывоз с 15:00. Можете прислать Яндекс Курьера — сообщите ему номер вашего заказа.'};}
function status(app,report){
 const rows=arrayOf(new DynamicModel({value:''}));app.db().newQuery('SELECT value FROM watchdog_state WHERE key={:k}').bind({k:KEY}).all(rows);
 const latched=rows.length>0;
 const r=report||require(`${__hooks}/lib/occasion.js`).report(app),count=+r.goal.count;
 if(!Number.isFinite(count))throw Error('Holiday order count unavailable');
 const result=decide(count,latched,!!(r.department.stale||r.department.last_error));
 if(result.closed&&!latched)app.db().newQuery('INSERT INTO watchdog_state(key,value,at) VALUES({:k},{:v},{:t}) ON CONFLICT(key) DO NOTHING').bind({k:KEY,v:String(count),t:new Date().toISOString()}).execute();
 return result;
}
function problem(app,rec){
 if(String(rec.get('date')).slice(0,10)!==DAY||rec.get('delivery_type')==='pickup')return '';
 const r=status(app);return r.closed?r.message:r.unavailable?'Не удалось проверить доступность доставки на 29 ноября. Попробуйте позже или выберите самовывоз.':'';
}
module.exports={DAY,LIMIT,decide,status,problem};