// Read-only export for the company's CRM. Never serialize complete PocketBase records.
function authorized(app,e) {
  const raw=String(e.request.header.get('Authorization')||'');
  if(!/^Bearer [A-Za-z0-9_-]{40,120}$/.test(raw))return false;
  try {
    const row=new DynamicModel({token_hash:''});
    app.auxDB().newQuery("SELECT token_hash FROM care_integration_access WHERE name='erpget' AND enabled=1").one(row);
    const got=$security.sha256(raw.slice(7)); const want=String(row.token_hash||'');
    if(got.length!==64||want.length!==64)return false;
    let diff=0;for(let i=0;i<64;i++)diff|=got.charCodeAt(i)^want.charCodeAt(i);
    return diff===0;
  }catch(_){return false;}
}
function pick(r,fields){const o={};fields.forEach(k=>o[k]=r.get(k));return o;}
function order(app,id){
  if(!id)return null;
  try {const r=app.findRecordById('orders',id);return Object.assign({id:r.id,photos:app.findRecordsByFilter('order_photos','order = {:order}','created',100,0,{order:r.id}).map(p=>({id:p.id,created:p.get('created'),url:'/api/files/order_photos/'+p.id+'/'+encodeURIComponent(p.get('photo'))}))},pick(r,['number','created','updated','date','interval','delivery_type','status','name','phone','recipient','recipient_phone','address','items','items_sum','total','delivery_price','payment_status','paid_at','note','delivery_note','photo_status','photo_comment','manager','brand','ms_id']));}catch(_){return null;}
}
function review(app,r){return Object.assign({id:r.id,source:'venikoff',is_complaint:!!r.get('needs_call')||(+r.get('nps')>0&&+r.get('nps')<=6)},pick(r,['created','updated','nps','comment','q_bouquet','q_delivery','q_order','step','via','needs_call','handled','handled_by','handled_note','handled_at']),{order:order(app,r.get('order')),conversation_url:'/api/integrations/care/reviews/'+r.id+'/messages'});}
function list(app,e){
  const q=e.request.url.query();const after=String(q.get('after')||'');
  if(after&&!/^[a-z0-9]{15}$/.test(after))return e.json(400,{message:'Invalid cursor'});
  const limit=Math.max(1,Math.min(100,Math.floor(+q.get('limit')||100)));
  const rows=app.findRecordsByFilter('reviews',after?'id > {:after}':'','id',limit+1,0,{after});
  const more=rows.length>limit;const page=rows.slice(0,limit);
  return e.json(200,{version:1,items:page.map(r=>review(app,r)),next:more?page[page.length-1].id:null,scan:'full_by_id',generated_at:new Date().toISOString()});
}
function messages(app,e){
  const id=String(e.request.pathValue('id')||'');if(!/^[a-z0-9]{15}$/.test(id))return e.json(404,{message:'Not found'});
  let r;try{r=app.findRecordById('reviews',id);}catch(_){return e.json(404,{message:'Not found'});}
  const customer=String(r.get('customer')||'');
  if(!customer)return e.json(200,{items:[],next:null,scope:'customer_conversation'});
  const chats=app.findRecordsByFilter('chats','customer = {:customer}','id',100,0,{customer});
  const after=String(e.request.url.query().get('after')||'');if(after&&!/^[a-z0-9]{15}$/.test(after))return e.json(400,{message:'Invalid cursor'});
  if(!chats.length)return e.json(200,{items:[],next:null,scope:'customer_conversation'});
  const params={after};const clauses=chats.map((c,i)=>{params['c'+i]=c.id;return 'chat = {:c'+i+'}';});
  const filter='('+clauses.join(' || ')+')'+(after?' && id > {:after}':'');
  const rows=app.findRecordsByFilter('chat_messages',filter,'id',101,0,params);const page=rows.slice(0,100);
  return e.json(200,{items:page.map(m=>Object.assign({id:m.id},pick(m,['chat','created','author','side','text','via','photo']),{photo_url:m.get('photo')?'/api/files/chat_messages/'+m.id+'/'+encodeURIComponent(m.get('photo')):null})),next:rows.length>100?page[page.length-1].id:null,scope:'customer_conversation'});
}
module.exports={authorized,list,messages,review};
