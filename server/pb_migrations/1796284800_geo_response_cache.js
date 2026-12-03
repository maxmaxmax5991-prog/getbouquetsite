migrate((app) => {
  app.db().newQuery("CREATE TABLE IF NOT EXISTS geo_response_cache (key TEXT PRIMARY KEY, payload TEXT NOT NULL DEFAULT '', expires INTEGER NOT NULL DEFAULT 0, owner TEXT NOT NULL DEFAULT '', lease_until INTEGER NOT NULL DEFAULT 0)").execute();
  app.db().newQuery("CREATE INDEX IF NOT EXISTS idx_geo_response_expiry ON geo_response_cache(expires)").execute();
  app.db().newQuery("CREATE TABLE IF NOT EXISTS geo_request_usage (day TEXT NOT NULL, service TEXT NOT NULL, event TEXT NOT NULL, status INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,service,event,status))").execute();
}, (app) => {
  app.db().newQuery('DROP TABLE IF EXISTS geo_response_cache').execute();
  app.db().newQuery('DROP TABLE IF EXISTS geo_request_usage').execute();
});
