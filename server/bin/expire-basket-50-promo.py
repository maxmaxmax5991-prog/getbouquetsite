import sqlite3,json,pathlib,datetime
root=pathlib.Path('/opt/venikoff/backups/prices-20261203');p=root/'basket-promo.json'
if not p.exists()or(root/'expired.json').exists():raise SystemExit()
a=json.loads(p.read_text())
if datetime.datetime.now(datetime.timezone.utc)<datetime.datetime.fromisoformat(a['expires_utc']):raise SystemExit()
c=sqlite3.connect('/opt/venikoff/pb/pb_data/data.db',timeout=30)
with c:
 c.execute('BEGIN IMMEDIATE');rid,raw=c.execute('select id,basket_prices from settings limit 1').fetchone();b=json.loads(raw);changed=[];skipped=[]
 for tier,old in a['old50'].items():
  row=b.get('single',{}).get(tier,{})
  if row.get('50')!=a['promo50'][tier]:skipped.append(tier);continue
  if old is None:row.pop('50',None)
  else:row['50']=old
  changed.append(tier)
 c.execute('update settings set basket_prices=? where id=?',(json.dumps(b,ensure_ascii=False),rid))
(root/'expired.json').write_text(json.dumps({'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'restored':changed,'skipped_manual_changes':skipped}))
