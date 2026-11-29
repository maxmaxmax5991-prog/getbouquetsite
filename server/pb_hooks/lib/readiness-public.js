function readinessOverdue(rows,index,pickup,syncedAt){
 const deadline=Date.parse('2026-11-29T'+['13:00','18:00','22:00'][index]+':00+03:00');
 if(Date.now()<deadline)return null;
 if(!syncedAt||Date.parse(syncedAt)<deadline)return {pending:true,pickup};
 const remaining=rows.filter(o=>o.stage!=='done').length;
 let lateCompleted=0,unknown=0;
 if(!pickup)for(const o of rows.filter(o=>o.stage==='done')){
  const times=String(o.interval||'').match(/\d{1,2}:[0-5]\d/g)||[];
  const end=times.length?Date.parse('2026-11-29T'+times[times.length-1].padStart(5,'0')+':00+03:00'):NaN;
  const completed=Date.parse(o.completed_at||'');
  if(!Number.isFinite(completed)||!Number.isFinite(end)){unknown++;continue;}
  if(completed>end)lateCompleted++;
 }
 const lateTotal=remaining+(pickup?0:lateCompleted);
 return {pending:false,pickup,total:rows.length,remaining,late_completed:lateCompleted,late_total:lateTotal,unknown,percent:rows.length?Math.round(lateTotal/rows.length*1000)/10:0};
}
function readinessOverdueHtml(x){
 if(!x)return '';
 if(x.pending)return '<p style="font-size:12px;color:#9b6b21">Интервал завершён. Ожидаем синхронизацию МС после его окончания.</p>';
 return '<div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:'+(x.late_total?'#fff0ed':'#eef8f1')+';color:'+(x.late_total?'#a03b30':'#27734d')+';font-size:13px"><b>'+(x.pickup?'Не забрали':'Опоздания')+': '+(x.unknown?'не менее ':'')+x.percent+'% · '+x.late_total+' из '+x.total+'</b><br><small>'+(x.pickup?'Нет отметки «Выдан».':'Доставлены с опозданием: '+x.late_completed+' · ещё не доставлены: '+x.remaining+'. Считаем по времени завершения в МС.'+(x.unknown?' История завершения ещё не подтверждена у '+x.unknown+' заказов.':''))+'</small></div>';
}
function readinessStage(state,pickup,fallback){
 if(['Доставлен','Выдан','Завершен','Завершён','Самовывоз Завершен','Самовывоз Завершён'].includes(state))return 'done';
 if(['Отправлен','Отгружен','В пути','Доставляется'].includes(state))return pickup?'done':'transit';
 if(['Ожидает отправку','Готов к самовывозу'].includes(state))return 'waiting';
 if(!state){if(fallback==='done')return 'done';if(fallback==='delivering')return pickup?'done':'transit';return 'unknown';}
 return 'assembly';
}
function readinessSectors(rows,pickup){
 const defs=pickup?[['assembly','Сборка','#c18b36'],['waiting','Готов к самовывозу','#8761b0'],['done','Выдан','#2b8b73']]:[['assembly','Сборка','#c18b36'],['waiting','Ожидает отправку','#8761b0'],['transit','В пути','#3289bd'],['done','Доставлен','#2b8b73']];
 if(rows.some(o=>o.stage==='unknown'))defs.push(['unknown','Статус не подтверждён','#92929c']);
 return defs.map(([key,label,color])=>({key,label,color,count:rows.filter(o=>o.stage===key).length,percent:rows.length?Math.round(rows.filter(o=>o.stage===key).length/rows.length*1000)/10:0}));
}
function readinessSectorHtml(sectors){
 return '<div style="display:flex;height:14px;border-radius:8px;overflow:hidden;background:#eee;margin:10px 0">'+sectors.map(s=>'<span title="'+s.label+': '+s.count+'" style="width:'+s.percent+'%;background:'+s.color+'"></span>').join('')+'</div><div style="display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px;line-height:1.6">'+sectors.map(s=>'<span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:'+s.color+';margin-right:5px"></i>'+s.label+': <b>'+s.count+'</b> · '+s.percent+'%</span>').join('')+'</div>';
}
function rowsFor(r,view){
 const states=new Map((r.department?.site_orders||[]).map(o=>[o.site_id,o]));
 const done=new Set(['Ожидает отправку','Готов к самовывозу','Отправлен','Отгружен','Доставлен']);
 const rows=(r.site_orders||[]).map(o=>{
  const m=states.get(o.id),verified=m&&m.ms_id===o.ms_id;
  return {id:o.id,store_id:verified?(m.store_id||''):'',completed_at:verified?(m.completed_at||''):'',source:'site',pickup:o.delivery_type==='pickup',interval:o.interval||'Без времени',stage:readinessStage(verified?m.state:'',o.delivery_type==='pickup',o.status),ready:['waiting','transit','done'].includes(readinessStage(verified?m.state:'',o.delivery_type==='pickup',o.status))};
 }).concat((r.department?.documents||[]).filter(o=>o.counted).map(o=>({id:'ms:'+o.id,store_id:o.store_id||'',completed_at:o.completed_at||'',source:'department',pickup:o.pickup,interval:o.interval||'Без времени',stage:readinessStage(o.state,!!o.pickup),ready:['waiting','transit','done'].includes(readinessStage(o.state,!!o.pickup))})));
 return rows.filter(o=>view==='all'||o.source===view);
}


function summary(r,view){
 const rows=rowsFor(r,view),stores=[{id:'3d520ee3-76c1-11f0-0a80-142900354c8e',name:'Москва 01'},{id:'36029ea4-e4b8-11f1-0a80-0c290009e4f4',name:'Москва 02'}];
 const labels=['До 13:00','13:00–18:00','18:00–22:00'],count=rows=>{const ready=rows.filter(o=>o.ready).length;return{delivery_sectors:readinessSectors(rows.filter(o=>!o.pickup),false),pickup_sectors:readinessSectors(rows.filter(o=>o.pickup),true),total:rows.length,ready,percent:rows.length?Math.round(ready/rows.length*1000)/10:0};};
 const band=o=>{const ts=String(o.interval||'').match(/\d{1,2}:[0-5]\d/g)||[];if(!ts.length)return -1;const t=ts[ts.length-1].split(':').map(Number),m=t[0]*60+t[1];return m<=780?0:m<=1080?1:m<=1320?2:-1;};
 return {day:'2026-11-29',updated_at:r.updated_at,synced_at:r.department?.updated_at,stale:!!(r.department?.stale||r.department?.last_error),total:count(rows),unknown_store:rows.filter(o=>!stores.some(s=>s.id===o.store_id)).length,stores:stores.map(s=>{const os=rows.filter(o=>o.store_id===s.id);return{name:s.name,...count(os),delivery:count(os.filter(o=>!o.pickup)),pickup:count(os.filter(o=>o.pickup)),bands:labels.map((label,i)=>({label,...count(os.filter(o=>band(o)===i)),delivery:count(os.filter(o=>band(o)===i&&!o.pickup)),pickup:count(os.filter(o=>band(o)===i&&o.pickup)),delivery_overdue:readinessOverdue(os.filter(o=>band(o)===i&&!o.pickup),i,false,r.department?.updated_at),pickup_overdue:readinessOverdue(os.filter(o=>band(o)===i&&o.pickup),i,true,r.department?.updated_at)})),unknown_time:os.filter(o=>band(o)<0).length};})};
}
module.exports={summary};
