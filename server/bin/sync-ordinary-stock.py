#!/usr/bin/env python3
"""Deduct only new non-site customer orders from the owner's free stock baseline."""
import sqlite3,json,pathlib,datetime,fcntl,importlib.util,re,collections,urllib.parse,time
ROOT=pathlib.Path('/opt/venikoff/backups/ordinary-stock-20261129')
def main(config_override=None,preview_path=None):
 lock=open(ROOT/'sync.lock','a');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 cfg=config_override if config_override is not None else json.loads((ROOT/'config.json').read_text());batch=cfg['batch'];db=sqlite3.connect('/opt/venikoff/pb/pb_data/data.db',timeout=30);db.row_factory=sqlite3.Row
 sp=importlib.util.spec_from_file_location('sales','/opt/venikoff/bin/sync-mother-sales.py');sales=importlib.util.module_from_spec(sp);sp.loader.exec_module(sales)
 client=sales.Client(db.execute('select ms_token from settings limit 1').fetchone()[0]);orders={}
 for sid in cfg['warehouses']:
  for o in client.all('/entity/customerorder',{'filter':'store='+sales.BASE+'/entity/store/'+sid+';created>='+cfg['from_msk'],'expand':'state,salesChannel,positions.assortment'}):orders[o['id']]=o
 # Fetch a complete set before changing any stock; no disappearance inference from partial pages.
 sites=[dict(o)for o in db.execute('select id,ms_id from orders')];siteids={o['ms_id']for o in sites if o['ms_id']};syncids={sales.site_sync_id(o['id'])for o in sites}
 products={p['id']:dict(p)for p in db.execute('select id,name,ms_pick,stock,no_stock from products')};bindings=collections.defaultdict(set);names=collections.defaultdict(set);aliases=cfg.get('aliases',{})
 for pid,p in products.items():
  canonical=aliases.get(pid,pid);cp=products.get(canonical,p)
  if cp['no_stock']:continue
  stock=json.loads(cp['stock']or'{}')
  for L in stock:names[(sales.flower_key(p['name']),int(L))].add((canonical,int(L),1))
  for label,b in json.loads(p['ms_pick']or'{}').items():
   if not isinstance(b,dict)or not b.get('id'):continue
   bits=str(label).split('-');L=int(bits[0])if bits[0].isdigit()else 0
   if str(L)not in stock:continue
   mult=int(bits[1])if len(bits)>1 and bits[1].isdigit()and b.get('whole')else 1
   bindings[b['id']].add((canonical,L,mult))
 component_path=ROOT/'components.json'
 try:components=json.loads(component_path.read_text())
 except FileNotFoundError:components={}
 issues=[]
 def add(a,n,out,number,stack=()):
  aid=a.get('id')or urllib.parse.urlsplit(a.get('meta',{}).get('href','')).path.split('/')[-1];name=a.get('name','');typ=a.get('meta',{}).get('type');candidates=bindings.get(aid,set())
  if typ=='service':return
  if typ=='bundle'and not(len(candidates)==1 and next(iter(candidates))[2]>1):
   if aid in stack or len(stack)>7:raise RuntimeError('Invalid cyclic bundle')
   if aid not in components:components[aid]=client.all('/entity/bundle/'+aid+'/components',{'expand':'assortment'})
   for x in components[aid]:add(x['assortment'],n*float(x['quantity']),out,number,stack+(aid,))
   return
  if not candidates:
   lm=re.search(r'(40|50|60|70|80|90|100|110|120)\s*(?:см)?\s*$',name,re.I)
   if lm:candidates=names.get((sales.flower_key(name),int(lm[1])),set())
  if len(candidates)==1:
   pid,L,mult=next(iter(candidates));out[pid+'|'+str(L)]+=n*mult
  elif re.search(r'роз[аы]',name,re.I)and not re.search('эквадор|француз|фридом',name,re.I):issues.append({'order':number,'sku':aid,'name':name,'reason':'Неоднозначная или отсутствующая привязка'})
 current={}
 for oid,o in orders.items():
  out=collections.Counter();channel=(o.get('salesChannel')or{}).get('name','')
  site=oid in siteids or o.get('syncId')in syncids or 'с сайта venikoff.net' in o.get('description','')or channel.lower().startswith('сайт')
  cancelled=bool(o.get('deleted'))or bool(re.search('отмен|отклон|возврат|утилиз',o.get('state',{}).get('name',''),re.I))
  if not site and not cancelled:
   rows=o.get('positions',{}).get('rows',[])
   if len(rows)<o.get('positions',{}).get('meta',{}).get('size',0):rows=client.all('/entity/customerorder/'+oid+'/positions',{'expand':'assortment'})
   for x in rows:add(x['assortment'],float(x['quantity']),out,o['name'])
  current[oid]=dict(out)
 if preview_path is not None:
  pathlib.Path(preview_path).write_text(json.dumps({'current':current,'issues':issues,'scanned':len(orders)},ensure_ascii=False))
  return
 # Baseline may have been replaced while reading MoySklad: never apply an old batch to new counts.
 assert json.loads((ROOT/'config.json').read_text())['batch']==batch,'Baseline changed'
 previous={r['order_id']:json.loads(r['payload'])for r in db.execute('select order_id,payload from ordinary_sales_applied where batch=?',(batch,))};delta=collections.Counter()
 for oid in set(previous)|set(current):
  old=previous.get(oid,{});new=current.get(oid,{})
  for key in set(old)|set(new):delta[key]+=new.get(key,0)-old.get(key,0)
 now=datetime.datetime.now(datetime.timezone.utc).isoformat()
 with db:
  db.execute('BEGIN IMMEDIATE')
  assert json.loads((ROOT/'config.json').read_text())['batch']==batch
  for key,n in delta.items():
   if not n:continue
   pid,L=key.split('|');row=db.execute('select stock from products where id=?',(pid,)).fetchone();stock=json.loads(row[0]or'{}')
   if L not in stock:raise RuntimeError('Tracked length removed during sync')
   stock[L]=float(stock[L])-n
   db.execute('update products set stock=? where id=?',(json.dumps(stock),pid))
  for oid in set(previous)|set(current):db.execute('insert into ordinary_sales_applied(batch,order_id,payload,updated)values(?,?,?,?) on conflict(batch,order_id)do update set payload=excluded.payload,updated=excluded.updated',(batch,oid,json.dumps(current.get(oid,{})),now))
 component_path.write_text(json.dumps(components,ensure_ascii=False))
 result={'at':now,'batch':batch,'new_ms_orders_scanned':len(orders),'manager_stems_reserved':sum(sum(v.values())for v in current.values()),'delta_stems':sum(delta.values()),'issues':issues,'site_orders_excluded':True}
 temp=ROOT/'sync-state.tmp';temp.write_text(json.dumps(result,ensure_ascii=False,indent=2));temp.replace(ROOT/'sync-state.json');print(json.dumps({k:v for k,v in result.items()if k!='issues'},ensure_ascii=False))
if __name__=='__main__':main()
