// Общие функции магазина. Подключается через require() внутри обработчиков:
// обработчики PocketBase выполняются изолированно и не видят код верхнего уровня файлов.

const STATUS = {
  new: "Новый", confirmed: "Подтверждён", assembling: "Собирается", photo: "Букет собран",
  delivering: "В пути", done: "Доставлен", cancelled: "Отменён",
};
const COUNTS = [25, 51, 101];   // если прайс не настроен

const rub = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " ₽";
// JSON-поля записи: читаем как строку и разбираем (напрямую приходят байтами)
const jget = (rec, name) => { try { const s = rec.getString(name); return s ? JSON.parse(s) : null; } catch (_) { return null; } };

// Роль вошедшего сотрудника: owner (владелец), head (управляющий), manager (менеджер).
// Нет роли — считаем менеджером: меньше прав, чем нужно, безопаснее, чем больше.
function role(e) {
  try { return String(e.auth.get("role") || "manager"); } catch (_) { return "manager"; }
}
const can = (e, roles) => roles.indexOf(role(e)) >= 0;

// Замок на действие с заказом: вставка второй такой строки не проходит,
// поэтому два одновременных запроса не сделают одно и то же дважды.
// Замок старше 15 минут считаем брошенным — значит, сервер перезапустился посреди дела.
function claim(app, id, kind) {
  try {
    app.db().newQuery("DELETE FROM order_locks WHERE order_id = {:id} AND kind = {:k} AND at < {:old}")
      .bind({ id, k: kind, old: new Date(Date.now() - 15 * 60000).toISOString() }).execute();
    app.db().newQuery("INSERT INTO order_locks (order_id, kind, at) VALUES ({:id}, {:k}, {:t})")
      .bind({ id, k: kind, t: new Date().toISOString() }).execute();
    return true;
  } catch (_) { return false; }
}
function unclaim(app, id, kind) {
  try { app.db().newQuery("DELETE FROM order_locks WHERE order_id = {:id} AND kind = {:k}").bind({ id, k: kind }).execute(); } catch (_) {}
}

const moscowToday = () => moscowNow().date;

function settings(app) {
  return app.findFirstRecordByFilter("settings", "id != ''");
}

function fileUrl(rec, name, thumb) {
  if (!name) return "";
  return `/api/files/${rec.collection().name}/${rec.id}/${name}` + (thumb ? `?thumb=${thumb}` : "");
}

// «2026-09-24» → «24 сентября»
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
function dateRu(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(iso || "");
  return `${+m[3]} ${MONTHS[+m[2] - 1]}`;
}
const whenText = (o) => `${dateRu(o.get("date"))}${o.get("interval") ? ", " + o.get("interval") : ""}`;

// длина 0 — значит длины у товара нет (гортензии и прочее не по стеблю)
const labelText = (l) => /^\d+-\d+$/.test(l)
  ? (l.split("-")[0] === "0" ? `${l.split("-")[1]} шт` : `${l.split("-")[1]} шт · ${l.split("-")[0]} см`)
  : /^\d+$/.test(l) ? `${l} шт` : `размер ${l}`;

// Кнопки размеров «по умолчанию» для букета с одной известной ценой (помечаются estimated).
// Число цветов в названии — считаем от цены за стебель со скидкой за объём (стебель в 101 примерно на 25% дешевле, чем в 25);
// иначе — размеры S/M/L.
function estimateVariants(name, price) {
  const round = (x) => Math.max(10, Math.round(x / 100) * 100 - 10);
  const m = String(name).match(/^(\d+)\s/);
  if (m) {
    const n = +m[1], per = price / n;
    let sizes = [9, 15, 25, 51, 101].filter((k) => k !== n && k >= n / 3 && k <= n * 2.2);
    sizes = sizes.concat([n]).sort((a, b) => a - b);
    while (sizes.length > 5) sizes.splice(sizes[0] === n ? sizes.length - 1 : 0, 1);
    return sizes.map((k) => k === n
      ? { label: String(k), price }
      : { label: String(k), price: round(per * k * Math.pow(k / n, -0.2)), estimated: true });
  }
  return [
    { label: "S", price: round(price * 0.75), estimated: true },
    { label: "M", price },
    { label: "L", price: round(price * 1.45), estimated: true },
  ];
}

// Прайсы «длина × количество»: отдельно для одноголовых, кустовых и т.д.
function priceTables(s) {
  const t = jget(s, "price_tables");
  if (Array.isArray(t) && t.length) return t;
  return [{ id: "single", name: "Одноголовые розы", counts: COUNTS, prices: jget(s, "rose_prices") || {} }];
}

// Итоговые варианты товара: по прайсу (если заданы длины) или сохранённые размеры
// Остаток стеблей по длинам: {"40": 360}. Нет ключа — учёта нет, продаём свободно.
function stockOf(p) {
  const v = jget(p, "stock");
  return (v && typeof v === "object") ? v : {};
}
// Что едет и когда: {"60": {"qty": 600, "at": "2026-10-02 16:00"}}
function incomingOf(p) {
  const v = jget(p, "incoming");
  return (v && typeof v === "object") ? v : {};
}
const разобратьВремя = (v) => {
  const m = String(v || "").trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/);
  return m ? { date: m[1], minutes: +m[2] * 60 + +m[3] } : null;
};
const ужеПрошло = (t) => {
  const now = moscowNow();
  return t.date < now.date || (t.date === now.date && t.minutes <= now.minutes);
};

// Когда размер можно отдать покупателю:
//   null  — уже сейчас (хватает остатка или учёта нет)
//   {date, minutes} — только с этого времени, ждём привоз
//   false — не хватит даже с привозом
function availAt(p, len, cnt) {
  // Переключатель «продавать без учёта остатков»: франция, гортензии, эквадор
  // премиум. Их считают на складе, а не в карточке, и ограничивать по карте
  // остатков нечем.
  if (p.get("no_stock")) return null;
  // Пустое поле остатка — это НОЛЬ, а не «учёта нет». 16.11.2026 сохранение
  // карточки «Фрутти Баблз» из админки отдало пустую карту, и сорт сутки
  // продавался без ограничения по количеству. Не пересчитали ростовку —
  // она не продаётся, пока в неё не поставят число.
  const ост = stockOf(p)[String(len)];
  const have = (ост === undefined || ост === null) ? 0 : ост;
  // Остаток бывает отрицательным: столько стеблей уже обещано из привоза.
  if (+have >= +cnt) return null;
  const inc = incomingOf(p)[String(len)];
  if (!inc || !(+inc.qty > 0) || +have + +inc.qty < +cnt) return false;
  const t = разобратьВремя(inc.at);
  return (!t || ужеПрошло(t)) ? null : t;                    // время прошло — считаем, что привезли
}

// Хватает ли стеблей на такой размер (длина-количество), с учётом привоза
function stockOk(p, len, cnt) {
  return availAt(p, len, cnt) !== false;
}

// Цена за любое количество стеблей, которого нет в прайсе.
//
// В прайсе стоят ступени: 25, 51, 101, 201 роза. Кому нужно 37 — уходил ни с
// чем. Цена за стебель с количеством падает (одноголовые 50 см: 119,6 ₽ за
// штуку при 25 розах и 92,0 ₽ при 201), поэтому между соседними ступенями
// считаем по прямой: 37 роз стоят ровно столько, сколько стоили бы по этой
// кривой. Округляем до десяти рублей вверх — цена должна выглядеть ценой.
//
// Возвращает null, если такого количества продавать нельзя: меньше самой
// маленькой ступени или больше самой большой.
function ценаЗаШтуки(t, len, cnt) {
  const prices = (t && t.prices && t.prices[len]) || null;
  if (!prices) return null;
  const ступени = Object.keys(prices).map(Number).filter((n) => n > 0 && +prices[n] > 0).sort((a, b) => a - b);
  if (!ступени.length) return null;
  const n = Math.round(+cnt || 0);
  if (n < ступени[0] || n > ступени[ступени.length - 1]) return null;
  const unitTier=(Array.isArray(t.unit_tiers)?t.unit_tiers:[]).filter(x=>+x.from>0&&+x.from<=n&&+x.price>0).sort((a,b)=>b.from-a.from)[0];
  if(unitTier)return Math.round(n*+unitTier.price);
  if (prices[n]) return +prices[n];
  let низ = ступени[0], верх = ступени[ступени.length - 1];
  ступени.forEach((x) => { if (x <= n && x > низ) низ = x; if (x >= n && x < верх) верх = x; });
  if (низ === верх) return +prices[низ];
  const доля = (n - низ) / (верх - низ);
  const цена = +prices[низ] + доля * (+prices[верх] - +prices[низ]);
  return Math.ceil(цена / 10) * 10;
}

// Границы «своего количества» для каждой длины: от самой маленькой ступени
// прайса до самой большой.
function рамкиШтук(t, len) {
  const prices = (t && t.prices && t.prices[len]) || null;
  if (!prices) return null;
  const ступени = Object.keys(prices).map(Number).filter((n) => n > 0 && +prices[n] > 0).sort((a, b) => a - b);
  if (ступени.length < 2) return null;
  return { min: ступени[0], max: ступени[ступени.length - 1] };
}

function variantsOf(p, s) {
  const lengths = jget(p, "lengths");
  if (Array.isArray(lengths) && lengths.length) {
    const tables = priceTables(s);
    const t = tables.find((x) => x.id === p.get("price_table")) || tables[0];
    const counts = Array.isArray(t.counts) && t.counts.length ? t.counts : COUNTS;
    const prices = t.prices || {};
    const out = [];
    // Размер, на который не хватает стеблей, не убираем — показываем блёклым
    // с подписью «закончились». Так видно, что сорт есть, просто кончился.
    lengths.forEach((L) => counts.forEach((C) => {
      const price = prices[L] && prices[L][C];
      if (!price) return;
      // ждём привоз — размер продаётся, но доставка не раньше его приезда
      const когда = availAt(p, L, C);
      out.push({ label: `${L}-${C}`, price: +price, len: +L, cnt: C,
        out: когда === false ? true : undefined,
        wait_at: (когда && когда !== true) ? `${когда.date} ${String(Math.floor(когда.minutes / 60)).padStart(2, "0")}:${String(когда.minutes % 60).padStart(2, "0")}` : undefined });
    }));
    return out;
  }
  const v = jget(p, "variants");
  if (!Array.isArray(v)) return [];
  // Экспресс с вариантами: у каждого своё количество готовых букетов.
  // Кончились — вариант остаётся видно, но купить нельзя (out).
  const express = !!p.get("is_express");
  return v.filter((x) => x && x.label && +x.price > 0).map((x) => {
    const out = express && x.ready !== undefined && x.ready !== null && !(+x.ready > 0);
    // У товаров без ростовок количество записано прямо в названии размера («13»).
    // Без этого у них не было `cnt` вовсе: не работал ни отбор по количеству,
    // ни подбор снимка под размер — французские розы открывались на «5 шт»
    // с фотографией, где тринадцать роз.
    const cnt = +x.cnt > 0 ? +x.cnt : (/^\d+$/.test(String(x.label)) ? +x.label : undefined);
    return Object.assign({}, x, { parts: undefined, cnt,
      ready: express ? Math.max(0, +x.ready || 0) : undefined, out: out || undefined });
  });
}

function catalog(app, brand) {
  const s = settings(app);
  const motherRows = arrayOf(new DynamicModel({product_id:"",length:0}));
  app.db().newQuery("SELECT DISTINCT product_id,length FROM occasion_reserve_movements WHERE day='2026-11-29' AND quantity>0").all(motherRows);
  const motherBalance=require(`${__hooks}/lib/occasion.js`).report(app);
  const motherFree={};motherBalance.positions.forEach(r=>{if(!motherFree[r.id])motherFree[r.id]={};motherFree[r.id][String(r.length)]=Math.max(0,+r.free||0);});
  const motherLengths={};
  motherRows.forEach(r=>{if(!motherLengths[r.product_id])motherLengths[r.product_id]=[];motherLengths[r.product_id].push(+r.length);});
  // Витрина: товар показываем, если у него отмечена эта витрина.
  // Ни одной галочки — товар продаётся везде: так новая карточка не пропадёт молча,
  // и правило читается просто — «сняли галочку, чтобы убрать с витрины».
  const brandId = brand ? brand.id : "";
  const mine = (p) => {
    if (!brandId) return true;
    const own = p.get("brands") || [];
    return own.length ? own.indexOf(brandId) >= 0 : true;
  };
  const cats = app.findRecordsByFilter("categories", "active = true", "sort", 100, 0);
  const catById = {};
  cats.forEach((c) => catById[c.id] = c);
  // Тексты витрины у записи: {"<id витрины>": {t, m, d, x}}
  const свойТекст = (rec) => {
    if (!brand) return null;
    try { return (jget(rec, "texts_by") || {})[brand.id] || null; } catch (_) { return null; }
  };
  // Для каждой длины — от скольких до скольких штук можно заказать своё
  // количество. Пусто у готовых букетов и у товаров без ростовок.
  const рамки = (p) => {
    const lengths = jget(p, "lengths");
    if (!Array.isArray(lengths) || !lengths.length || p.get("is_express")) return undefined;
    const t = priceTables(s).find((x) => x.id === p.get("price_table")) || priceTables(s)[0];
    const out = {};
    lengths.forEach((L) => { const r = рамкиШтук(t, L); if (r) out[L] = [r.min, r.max]; });
    return Object.keys(out).length ? out : undefined;
  };
  const card = (p) => {
      const photos = p.get("photo") || [];
      // сколько цветов на самом снимке — подпись поверх фото берётся отсюда, а не из выбранного размера
      const counts = jget(p, "photo_counts") || {};
      const cntOf = (name) => (name && +counts[name] > 0 ? +counts[name] : undefined);
      // ВАЖНО: у варианта `cnt` — сколько цветов в этом размере (из прайса),
      // а `pcnt` — сколько их на снимке этого размера. Раньше оба лежали в `cnt`,
      // и количество из прайса затиралось количеством с фотографии: подпись
      // «19 роз» висела на карточке, проданной как 51 штука.
      const variants = variantsOf(p, s).map((v) => Object.assign({}, v,
        v.photo ? { img: fileUrl(p, v.photo, "560x0"), img2: fileUrl(p, v.photo, "1120x0"),
          big: fileUrl(p, v.photo, "1080x0"), big2: fileUrl(p, v.photo, "1600x0"), pcnt: cntOf(v.photo) } : {}));
      const lengths = jget(p, "lengths");
      const cut = p.get("cutout");
      // Какой размер показывать сразу. Сначала тот, что совпадает с количеством
      // цветов на главном снимке: на фото 51 роза — открываем 51 штуку, и подпись
      // с ценой говорят об одном и том же. Потом заданный в прайсе, потом любой.
      const table = priceTables(s).find((x) => x.id === p.get("price_table"));
      const defCnt = table && +table.def_count > 0 ? +table.def_count : 0;
      const photoCnt = photos.length ? cntOf(photos[0]) : 0;
      const defVar = (photoCnt ? variants.find((v) => +v.cnt === +photoCnt && !v.out) : null)
        || (defCnt ? variants.find((v) => +v.cnt === defCnt && !v.out) : null)
        || variants.find((v) => !v.out) || null;
      return {
        id: p.id,
        // адрес страницы товара: /catalog/<раздел>/<slug>/
        slug: p.get("slug") || undefined,
        name: p.get("name"),
        cat: catById[p.get("category")].get("slug"),
        price: variants.length ? Math.min.apply(null, (variants.filter((v) => !v.out).length ? variants.filter((v) => !v.out) : variants).map((v) => v.price)) : p.get("price"),
        // всё закончилось — карточка гаснет и купить нельзя
        soldout: (variants.length ? variants.every((v) => v.out)
          : (p.get("is_express") && !(+p.get("ready_qty") > 0))) ? true : undefined,
        // товар без цены (пустое поле в карточке) нельзя купить — сайт покажет его без кнопки
        no_price: variants.length ? undefined : (+p.get("price") > 0 ? undefined : true),
        bonus: p.get("bonus") || 0,
        // Группа прайса: по ней конструктор корзин берёт цену за стебель.
        // Без неё цена выходила нулевой и сорт «пропадал» из конструктора.
        pt: p.get("price_table") || undefined,
        // Корзины: какие количества этого сорта можно собрать и какая основа
        // под каждое. Пусто — кнопки «Собрать корзину» у сорта не будет.
        basket: (() => {
          const сп = jget(p, "basket_counts");
          if (!Array.isArray(сп) || !сп.length) return undefined;
          return сп.filter((x) => x && +x.qty > 0 && x.basket)
            .map((x) => ({ qty: +x.qty, basket: String(x.basket), dx: +x.delivery_extra || 0 }))
            .sort((a, b) => a.qty - b.qty);
        })(),
        img: photos.length ? fileUrl(p, photos[0], "560x0") : "",
        // на странице товара снимок во всю ширину — там нужен размер побольше, чем на карточке
        big: photos.length ? fileUrl(p, photos[0], "1080x0") : "",
        // ЗАЧЕМ ВТОРАЯ ПАРА. На экране Retina карточка шириной 275 точек вёрстки
        // занимает 550 настоящих, а снимок 560 после обрезки под 4:5 даёт только
        // 448 — браузер растягивал его в 1,2 раза, и фото мылило. Телефон качает
        // по-прежнему маленький: srcset отдаёт двойной только тем экранам, где он
        // нужен, поэтому трафик у большинства покупателей не меняется.
        img2: photos.length ? fileUrl(p, photos[0], "1120x0") : "",
        big2: photos.length ? fileUrl(p, photos[0], "1600x0") : "",
        // все снимки товара: на странице товара их можно листать
        photos: photos.length > 1 ? photos.map((f) => ({
          img: fileUrl(p, f, "560x0"), img2: fileUrl(p, f, "1120x0"),
          big: fileUrl(p, f, "1080x0"), big2: fileUrl(p, f, "1600x0"),
          thumb: fileUrl(p, f, "160x160"), thumb2: fileUrl(p, f, "320x320"), cnt: cntOf(f),
        })) : undefined,
        cnt: photos.length ? cntOf(photos[0]) : undefined,
        variants: variants.length ? variants : undefined,
        def_label: defVar ? defVar.label : undefined,
        site_only: p.get("site_only") ? true : undefined,
        // экспресс: готовый букет, продаём штуками. Пусто — обычный товар.
        express: p.get("is_express") ? true : undefined,
        // у экспресса с вариантами готовые считаются по каждому букету отдельно
        ready: p.get("is_express")
          ? (variants.some((v) => v.ready !== undefined && v.ready !== null)
            ? variants.reduce((a, v) => a + Math.max(0, +v.ready || 0), 0)
            : Math.max(0, +p.get("ready_qty") || 0))
          : undefined,
        // состав готового букета показываем прямо в карточке: по нему и выбирают
        made: p.get("is_express") ? String(p.get("description") || "").replace(/\s+/g, " ").trim().slice(0, 90) || undefined : undefined,
        badge_text: String(p.get("badge_text") || "").trim() || undefined,
        mothers_day: !!p.get("mothers_day"),
        mother_free: !p.get("no_stock") && ["single","kustovye-rozy","kustovye-rozy-pionovidnye"].indexOf(catById[p.get("category")].get("slug"))>=0 ? (motherFree[p.id]||{}) : undefined,
        mother_lengths: !p.get("no_stock") && ["single","kustovye-rozy","kustovye-rozy-pionovidnye"].indexOf(catById[p.get("category")].get("slug"))>=0
          ? (motherLengths[p.id]||[]).sort((a,b)=>a-b) : undefined,
        // Партия: сколько привезли и сколько ещё свободно. Свободное считаем
        // из настоящего остатка, поэтому счётчик не соврёт и партия кончится
        // сама. Пусто — обычный товар, блока на карточке нет.
        batch: (function () {
          const всего = Math.max(0, Math.round(+p.get("batch_total") || 0));
          if (!всего) return undefined;
          const ост = stockOf(p);
          const длина=+p.get("batch_len") || 0;
          const свободно = Object.keys(ост).filter(k=>!длина || +k===длина).reduce((n, k) => n + Math.max(0, +ост[k] || 0), 0);
          return { total: всего, left: Math.min(всего, свободно), len: длина || undefined,
            note: String(p.get("batch_note") || "").trim() || undefined };
        })(),
        // «сегодня с теплицы» — только в день завоза, назавтра само пропадёт
        fresh: String(p.get("fresh_date") || "") === moscowNow().date ? true : undefined,
        // «цветы ещё в пути»: сайт покажет предупреждение и не даст ранний интервал
        ready_at: (function () {
          const v = String(p.get("ready_at") || "").trim();
          if (!v) return undefined;
          const now = moscowNow();
          const m = v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/);
          if (!m) return undefined;
          if (m[1] < now.date || (m[1] === now.date && +m[2] * 60 + +m[3] <= now.minutes)) return undefined;
          return `${m[1]} ${m[2].padStart(2, "0")}:${m[3]}`;
        })(),
        // «доставляем не раньше» — час суток, действует в любой день
        deliver_from: String(p.get("deliver_from") || "").trim() || undefined,
        lengths: Array.isArray(lengths) && lengths.length ? lengths : undefined,
        sale: p.get("badge") === "sale" ? 1 : undefined,
        author: p.get("badge") === "author" ? 1 : undefined,
        hit: p.get("badge") === "hit" ? 1 : undefined,
        popular: p.get("popular") || undefined,
        featured: p.get("featured") && cut ? { cut: fileUrl(p, cut), mood: p.get("mood") || "", tint: p.get("tint") || "#E0178A" } : undefined,
        // Текст по витрине, если он для неё написан; иначе общий. Один каталог
        // продают три домена, и одинаковые описания — это дубли в выдаче.
        description: (function () {
          const t = свойТекст(p);
          return (t && t.d) || p.get("description") || undefined;
        })(),
        qty_range: рамки(p),
        seo_t: (function () { const t = свойТекст(p); return (t && t.t) || undefined; })(),
        seo_m: (function () { const t = свойТекст(p); return (t && t.m) || undefined; })(),
      };
  };

  // Спрос этой витрины: балл кладём в карточку, порядок плитки сайт выстроит сам.
  // Считает cronAdd("tile-rank") раз в сутки, см. lib/rank.js.
  const баллВитрины = (p) => {
    if (!brand) return 0;
    try { return +(jget(p, "rank_by") || {})[brand.id] || 0; } catch (_) { return 0; }
  };
  const products = app.findRecordsByFilter("products", "active = true", "sort,-created", 1000, 0)
    .filter((p) => catById[p.get("category")] && mine(p))
    .map((p) => Object.assign(card(p), { rank: баллВитрины(p) || undefined }));

  // Выключенные розы тоже показываем в плитке — размытыми и без возможности купить:
  // покупатель видит, что сорт у нас бывает, и вернётся за ним. Только одноголовые и
  // кустовые и только со снимком — карточка без фотографии выглядела бы сломанной.
  const OFF = ["single", "kustovye-rozy"];
  app.findRecordsByFilter("products", "active = false", "sort,-created", 300, 0)
    .filter((p) => catById[p.get("category")] && mine(p) && (OFF.indexOf(catById[p.get("category")].get("slug")) >= 0 || p.get("mothers_day")))
    .filter((p) => (p.get("photo") || []).length)
    .forEach((p) => {
      const c = card(p);
      c.off = true; c.soldout = true;
      // в студию-карусель, в популярное и в «сегодня с теплицы» такой товар не попадает
      c.featured = undefined; c.popular = undefined; c.fresh = undefined; c.ready_at = undefined;
      products.push(c);
    });

  const zones = app.findRecordsByFilter("delivery_zones", "active = true", "sort", 100, 0)
    .map((z) => ({ id: z.id, name: z.get("name"), price: z.get("price"), free_from: z.get("free_from"), radius_km: +z.get("radius_km") || 0 }));
  return {
    categories: cats.map((c) => {
      const t = свойТекст(c) || {};
      return { slug: c.get("slug"), name: c.get("name"), addon: c.get("addon"),
        seo_t: t.t || c.get("seo_title") || undefined,
        seo_m: t.m || c.get("seo_description") || undefined,
        seo_x: t.x || c.get("seo_text") || undefined };
    }),
    products,
    // Тасовать ли карточки раз в час (порядок внутри «есть сейчас» и прочих
    // групп наличия). Решает владелец в настройках.
    mix: !!s.get("shuffle_hourly"),
    // Витрина раскладывает плитку по-своему: аудитории у сайтов разные.
    // order: '' как раньше · 'demand' по спросу витрины · 'cheap' дешёвые
    // вперёд · 'rich' дорогие вперёд. def: '' размер из прайса · 'cheap'
    // карточка открывается самым дешёвым доступным размером.
    tile: {
      order: String((brand && brand.get("tile_order")) || ""),
      def: String((brand && brand.get("tile_default")) || ""),
      // до какой цены плитка считается «дешёвой» — для правила «сначала дешёвые и ходовые»
      cheap_to: +((brand && brand.get("tile_cheap_to")) || 0) || 0,
      // закреплённые сорта этой витрины: идут первыми, в заданном порядке
      pins: (function () {
        if (!brand) return [];
        const v = jget(brand, "tile_pins");
        return Array.isArray(v) ? v.map(String).slice(0, 20) : [];
      })(),
    },
    price_tables: priceTables(s),
    // Сведения о продавце и данные для политики. Отдаём всем: закон требует
    // свободного доступа, прятать тут нечего. Банковский счёт не отдаём —
    // в требованиях его нет, а лишнее на витрине ни к чему.
    legal: {
      name: s.get("org_name") || "",
      short: s.get("org_short") || "",
      inn: s.get("org_inn") || "",
      kpp: s.get("org_kpp") || "",
      ogrn: s.get("org_ogrn") || "",
      addr_legal: s.get("org_addr_legal") || "",
      addr_fact: s.get("org_addr_fact") || "",
      email: s.get("org_email") || "",
      person: s.get("pd_person") || "",
      date: s.get("policy_date") || "",
      extra: s.get("policy_extra") || "",
    },
    delivery: {
      // когда доставку считает карта (круги или МКАД), покупатель зону не выбирает
      zones: autoDelivery(s) ? [] : zones,
      km: autoDelivery(s)
        ? { on: true, from: s.get("origin_address") || "", mkad: !!s.get("mkad_mode"),
            rings: s.get("mkad_mode") ? [] : zones.filter((z) => z.radius_km > 0).sort((a, b) => a.radius_km - b.radius_km) }
        : null,
      slots: slotRules(s),
      min_order: s.get("min_order") || 0,
      lead_hours: s.get("lead_hours") || 0,
      days_ahead: s.get("days_ahead") || 14,
      closed_dates: jget(s, "closed_dates") || [],
      accepting: s.get("accepting"),
      day_capacity: require(`${__hooks}/lib/holiday-delivery-capacity.js`).status(app,motherBalance),
    },
    // адрес выдачи витрина может называть по-своему: точка одна, а бренды разные
    pickup: s.get("pickup") ? {
      address: (brand && brand.get("pickup_address")) || s.get("pickup_address") || "",
      hours: (brand && brand.get("pickup_hours")) || s.get("pickup_hours") || "",
    } : null,
    // окно оплаты открывается ключом своей витрины: у брендов разные терминалы
    payment: (function () {
      const own = brand && brand.get("cp_public_id") && brand.get("cp_secret");
      const pub = own ? brand.get("cp_public_id") : (s.get("cp_public_id") || "");
      return {
        card: !!(s.get("pay_card") && pub),
        on_delivery: !!(s.get("pay_on_delivery") && s.get("pickup")),   // при получении — только самовывоз
        public_id: s.get("pay_card") ? pub : "",
      };
    })(),
    suggest: !!(s.get("ymaps_suggest_key") || s.get("ymaps_key")),   // подсказывать ли улицы при вводе
    // у каждой витрины свой бот для покупателей; не заведён — общий
    bot: (brand && brand.get("tg_client_bot")) || s.get("tg_client_bot") || s.get("tg_bot") || "",
    brand: require(`${__hooks}/lib/brand.js`).pub(brand),
    // бот MAX тоже свой у каждой витрины
    maxBot: (brand && brand.get("max_token")) ? (brand.get("max_bot") || "")
      : (!brand && s.get("max_token") ? (s.get("max_bot") || "") : ""),
    phone: s.get("phone") || "",
    notice: s.get("notice") || "",
    // Номер счётчика Метрики. Пусто — счётчик просто не подключается.
    metrika: String(s.get("metrika_id") || "").replace(/\D/g, ""),
  };
}

// ---------- Интервалы доставки ----------
// Считаются от времени заказа: сначала сборка букета (дорогой собирают дольше),
// потом трёхчасовое окно. Начало всегда кратно получасу — так понятнее покупателю.
// Самый поздний «цветы будут у нас» среди товаров заказа. Пустое — всё на месте.
// Прошедшее время не считаем: роза уже приехала.
// Самый поздний привоз среди того, что в корзине. Считаем по КАЖДОЙ длине и
// только когда без привоза не обойтись: если нужных стеблей хватает в холодильнике,
// ждать нечего. Раньше время стояло на всём сорте сразу, и наличие в одной длине
// всё равно блокировало раннюю доставку.
function readyOf(app, items) {
  let best = null;
  const позже = (cur) => { if (!best || cur.date > best.date || (cur.date === best.date && cur.minutes > best.minutes)) best = cur; };
  (items || []).forEach((it) => {
    let p = null;
    try { p = app.findRecordById("products", String(it.id || "")); } catch (_) {}
    if (!p) return;
    const m = String(it.label || "").match(/^(\d+)-(\d+)$/);
    if (m) {
      const когда = availAt(p, m[1], +m[2] * (+it.qty || 1));
      if (когда && когда !== true && когда !== false) позже(когда);
    }
    // старое поле на весь сорт ещё работает: его проставляли руками
    const t = разобратьВремя(p.get("ready_at"));
    if (t && !ужеПрошло(t)) позже(t);
  });
  return best;
}

// «Доставляем не раньше» — час суток, а не дата. У букета со Стичем игрушку
// вкладывают в собранный букет во второй половине дня, и так каждый день,
// поэтому `ready_at` с его одной датой здесь не годится. Берём самый поздний
// час среди того, что в корзине; пусто — ограничения нет.
function fromMinOf(app, items, pickup) {
  let best = 0;
  if(!pickup && (items||[]).some(it=>it.kind==="drop")){
    const d=require(`${__hooks}/lib/drop.js`).текущий(app);
    const r=d?разобратьВремя(d.get("ready_at")):null;
    if(r&&r.date===moscowToday())best=r.minutes;
  }
  (items || []).forEach((it) => {
    let p = null;
    try { p = app.findRecordById("products", String(it.id || "")); } catch (_) {}
    if (!p) return;
    const m = String(p.get("deliver_from") || "").trim().match(/^(\d{1,2}):(\d{2})$/);
    if (m) best = Math.max(best, +m[1] * 60 + +m[2]);
  });
  return best;
}

// Режим «высокая нагрузка»: лишние минуты на сборку, пока не отпустит.
// Возвращаем 0, когда срок вышел — чтобы забытый на ночь режим не портил утро.
// Самовывозу можно задать свою прибавку: курьера там ждать не надо.
function loadExtra(s, pickup) {
  const until = String(s.get("load_until") || "").trim();
  if (until && Date.parse(until) && Date.parse(until) < Date.now()) return 0;
  const key = pickup ? "load_extra_pickup" : "load_extra";
  const extra = +s.get(key) || 0;
  return extra > 0 ? Math.min(600, extra) : 0;
}

function orderDayClosed(day) {
 const date=String(day).slice(0,10);
 if(date==="2026-11-29"||(date==="2026-11-28"&&Date.now()>=Date.parse("2026-11-28T13:20:00Z")))return true;
 const now=moscowNow();return date===now.date&&now.minutes>19*60+30;
}
function slotRules(s) {
  // Время сборки отдаём БЕЗ прибавки, а прибавку — отдельными числами: у доставки
  // и самовывоза она своя. Складывает их prepFor (на сервере) и prepMin (на сайте),
  // оба смотрят в одни и те же числа, разъехаться не могут.
  return {
    order_until: "19:30",
    from: String(s.get("work_from") || "09:00"),
    to: String(s.get("work_to") || "21:00"),
    till: String(s.get("delivery_to") || s.get("work_to") || "23:00"),
    prep: +s.get("prep_min") || 45,
    prep_big: +s.get("prep_min_big") || 75,
    prep_express: +s.get("prep_express") || 20,   // готовый букет: только упаковать и отдать
    load_extra: loadExtra(s, false),
    load_extra_pickup: loadExtra(s, true),
    big_from: +s.get("prep_big_from") || 0,
    hours: +s.get("slot_hours") || 3,
    step: +s.get("slot_step") || 30,
    min: +s.get("slot_min") || 60,
    pickup_from_by_date: { '2026-11-29': '15:00' },
    morning_close_at: '2026-11-28T14:00:00Z',
    order_cutoffs: { "2026-11-28": "2026-11-28T13:20:00Z", "2026-11-29": "2026-11-29T00:00:00Z" },
    by_date: { '2026-11-29': ['17:00–22:00'] },
    closed_windows_by_date: { '2026-11-29': ['08:00–13:00','13:00–18:00'] },
    hourly_by_date: {}, // New hourly deliveries for November 29 are closed.
  };
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// Сколько минут собираем букет на такую сумму.
// Экспресс считаем отдельно и только когда в заказе одни готовые букеты:
// если рядом лежит обычный, собирать всё равно придётся.
function prepFor(r, sum, express, pickup) {
  const extra = (pickup ? r.load_extra_pickup : r.load_extra) || 0;
  if (express) return r.prep_express + extra;
  return ((r.big_from > 0 && sum > r.big_from) ? r.prep_big : r.prep) + extra;
}

// Все интервалы, которые ещё можно выбрать на эту дату.
// graceMin — небольшая поблажка при проверке заказа: пока покупатель заполнял форму,
// время ушло вперёд, и выбранный интервал не должен из-за этого «протухнуть».
function slotsFor(s, dateIso, sum, graceMin, pickup, ready, express, fromMin, hourly) {
  if (orderDayClosed(dateIso)) return [];
  const r = slotRules(s);
  const hourlyRule = !pickup && (r.hourly_by_date || {})[dateIso];
  const fixed = !pickup && (hourly && hourlyRule ? hourlyRule.windows : (r.by_date || {})[dateIso]);
  const open = fixed ? toMin(fixed[0].split('–')[0]) : toMin(r.from), send = toMin(r.to);
  // забрать самому можно только до конца рабочего дня; позже едут одни курьеры
  const till = pickup ? send : Math.max(toMin(r.till), send);
  const now = moscowNow();
  let first = open;
  if (dateIso === now.date) first = Math.max(open, now.minutes + prepFor(r, sum, express, pickup) - (graceMin || 0));
  else if (dateIso < now.date) return [];
  // цветы ещё едут: собирать начнём не раньше, чем они приедут
  if (ready) {
    if (dateIso < ready.date) return [];
    if (dateIso === ready.date) first = Math.max(first, ready.minutes + prepFor(r, sum, express, pickup) - (graceMin || 0));
  }
  // «доставляем не раньше»: час суток, одинаковый в любой день. Сборку сюда не
  // добавляем — букет к этому часу уже готов, его можно везти.
  if (fromMin > 0) first = Math.max(first, fromMin);
  if (pickup && dateIso === '2026-11-29') first=Math.max(first,15*60);
  if (fixed) return fixed.filter(label => toMin(label.split('–')[0]) >= first);
  const start0 = Math.ceil(first / r.step) * r.step;
  // самовывоз: окно короткое, в размер шага — забрать можно сразу, как собрали
  if (pickup && dateIso === "2026-11-29") {
    const times = []; for (let t=start0;t<=send;t+=r.step) times.push(hhmm(t)); return times;
  }
  const full = pickup ? r.step : r.hours * 60;
  // букет должен уехать не позже «отправляем до», а приехать не позже «крайнего времени доставки»
  const last = Math.min(send, till - full);
  const out = [];
  for (let t = start0; t <= last; t += r.step) out.push(`${hhmm(t)}–${hhmm(t + full)}`);
  // целое окно уже не помещается — предлагаем последнее покороче, иначе поздним
  // вечером заказ на сегодня оформить нельзя вовсе
  if (!out.length && start0 <= send && start0 + Math.min(full, r.min) <= till) out.push(`${hhmm(start0)}–${hhmm(till)}`);
  return out;
}

// Что не так с выбранным интервалом: пустая строка — всё в порядке.
function slotProblem(s, dateIso, sum, label, pickup, ready, express, fromMin) {
  if (orderDayClosed(dateIso)) return "Приём заказов на выбранную дату завершён. На сегодня принимаем до 19:30 МСК — выберите следующую доступную дату.";
  const r = slotRules(s);
  if (pickup && dateIso === "2026-11-29" && /^\d{2}:\d{2}$/.test(String(label))) {
    return slotsFor(s,dateIso,sum,20,true,ready,express,fromMin).includes(String(label)) ? "" : "Выберите время, когда заберёте букет.";
  }
  const m = String(label).match(/^(\d{1,2}):(\d{2})[–-](\d{1,2}):(\d{2})$/);
  const late = pickup ? "Выберите время, когда заберёте букет." : "На этот интервал уже не успеем. Выберите более поздний.";
  if (!m) return late;

  const st = +m[1] * 60 + +m[2], en = +m[3] * 60 + +m[4];
  const fixed = !pickup && (r.by_date || {})[dateIso];
  if (fixed) {
    const canonical = `${hhmm(st)}–${hhmm(en)}`;
    const hourlyRule = (r.hourly_by_date || {})[dateIso];
    if (hourlyRule && hourlyRule.windows.includes(canonical)) {
      return slotsFor(s, dateIso, sum, 20, pickup, ready, express, fromMin, true).includes(canonical) ? '' : late;
    }
    if (!fixed.includes(canonical)) return 'На эту дату доступны только интервалы 08:00–13:00, 13:00–18:00 и 18:00–22:00.';
    return slotsFor(s, dateIso, sum, 20, pickup, ready, express, fromMin).includes(canonical) ? '' : late;
  }
  const open = toMin(r.from), send = toMin(r.to);
  const till = pickup ? send : Math.max(toMin(r.till), send);
  const full = pickup ? r.step : r.hours * 60;

  if (st % r.step || en <= st) return late;
  if (st < open || st > send || en > till) return late;
  // окно либо целое, либо укороченное до закрытия, но не короче минимума
  if (en !== st + full && !(en === till && en - st >= Math.min(full, r.min))) return late;

  const now = moscowNow();
  if (dateIso < now.date) return "Эта дата уже прошла.";
  if (ready) {
    const wait = "Эти цветы ещё едут к нам — выберите время позже.";
    if (dateIso < ready.date) return wait;
    if (dateIso === ready.date && st < ready.minutes + prepFor(r, sum, express, pickup) - 20) return wait;
  }
  if (fromMin > 0 && st < fromMin) {
    return `Этот букет доставляем с ${hhmm(fromMin)} — выберите время позже.`;
  }
  if (dateIso === now.date) {
    const ready = now.minutes + prepFor(r, sum, express, pickup) - 20;   // 20 минут поблажки: пока заполняли форму, время ушло
    if (st < ready) return late;
    if (Math.ceil(Math.max(open, ready) / r.step) * r.step > send) {
      return pickup ? "На сегодня забрать уже не получится. Выберите другую дату." : "На сегодня доставка уже не успеет. Выберите другую дату.";
    }
  }
  return "";
}

// The selected window determines the surcharge; client amounts are never trusted.
function slotSurcharge(s, dateIso, label, pickup) {
  if (pickup) return 0;
  const rule = (slotRules(s).hourly_by_date || {})[dateIso];
  if (!rule) return 0;
  const m = String(label || '').match(/^(\d{1,2}):(\d{2})[–-](\d{1,2}):(\d{2})$/);
  if (!m) return 0;
  const canonical = `${hhmm(+m[1]*60 + +m[2])}–${hhmm(+m[3]*60 + +m[4])}`;
  return rule.windows.includes(canonical) ? rule.price : 0;
}

// Доставку считает карта — кругами от магазина или расстоянием от МКАД.


// В обоих случаях покупатель зону не выбирает и адрес проверяется на сервере.
const autoDelivery = (s) => !!(s.get("km_mode") || s.get("mkad_mode"));

// ---------- Заказ: всё пересчитываем на сервере, клиенту не доверяем ----------

function moscowNow() {
  const d = new Date(Date.now() + 3 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const toMin = (hhmm) => { const [h, m] = String(hhmm).split(":"); return (+h) * 60 + (+m); };

// Номер счёта для банка. В кабинете CloudPayments копятся счета за все годы —
// майские тесты и чужая нумерация на том же терминале, — и голый номер заказа
// рано или поздно наступает на занятый (так «оплатились» №3122 и №3112).
// Буква витрины делает совпадение невозможным и сразу показывает, чей это платёж.
function invoicePrefix(app, brandId) {
  if (!brandId) return "";
  try {
    const b = app.findRecordById("brands", String(brandId));
    const p = String(b.get("pay_prefix") || "").trim();
    if (p) return p;
    const slug = String(b.get("slug") || "").trim();
    return slug ? slug.slice(0, 1).toLowerCase() : "";
  } catch (_) { return ""; }
}

// Счёт заказа. У заказов до перехода поле пустое — там счёт остаётся голым номером:
// ссылки на оплату уже у покупателей на руках, менять их задним числом нельзя.
function invoiceOf(o) {
  return String(o.get("invoice") || "") || String(o.get("number"));
}

// На 29 ноября доступность определяется ассортиментом Дня мамы; длины — по прайсу товара.
function isMothersDayPreorder(rec, p) {
  return String(rec.get("date")) === "2026-11-29" && !!p.get("mothers_day");
}
function mothersDayLengthProblem(app, date, p, len) {
  if (String(date) !== "2026-11-29") return "";
  let category;
  try { category = app.findRecordById("categories", p.get("category")); } catch (_) { return ""; }
  if (["cards","toys","vazy"].indexOf(category.get("slug")) >= 0) return "";
  if (!p.get("mothers_day")) return `«${p.get("name")}» недоступен на 29 ноября. Выберите букет из каталога Дня мамы или другую дату.`;
  if (!p.get("no_stock") && ["single","kustovye-rozy","kustovye-rozy-pionovidnye"].indexOf(category.get("slug"))>=0) {
    const reserved=arrayOf(new DynamicModel({length:0}));
    app.db().newQuery("SELECT length FROM occasion_reserve_movements WHERE day='2026-11-29' AND product_id={:id} AND length={:len} AND quantity>0 LIMIT 1").bind({id:p.id,len:+len||0}).all(reserved);
    if(!reserved.length)return `«${p.get("name")}» ${+len||0} см не внесена в резерв на 29 ноября. Выберите ростовку из каталога Дня мамы или другую дату.`;
  }
  return "";
}

function prepareOrder(app, rec) {
  const s = settings(app);
  const fail = (msg) => { throw new BadRequestError(msg); };
  if (orderDayClosed(rec.get("date"))) fail("Приём заказов на выбранную дату завершён. На сегодня принимаем до 19:30 МСК — выберите следующую доступную дату.");
  if (!s.get("accepting")) fail("Сейчас мы не принимаем заказы. Позвоните нам, пожалуйста.");

  // Согласие на обработку данных проверяем ЗДЕСЬ, а не только галочкой в
  // браузере: галочку обходит кто угодно, а согласие должно быть настоящим.
  // Отметку времени храним — это и есть доказательство, что оно было дано.
  if (!rec.get("consent")) fail("Отметьте согласие на обработку персональных данных — без него мы не можем принять заказ.");
  rec.set("consent_at", new Date().toISOString());

  const raw = jget(rec, "items");
  if (!Array.isArray(raw) || !raw.length || raw.length > 50) fail("Корзина пуста.");
  const items = [];
  const take = [];        // что списать с остатков, когда заказ пройдёт все проверки
  let sum = 0, bonus = 0;
  let корзДоставка = 0;        // надбавка к доставке от собранных корзин
  raw.forEach((it) => {
    // Собранная корзина — одна позиция заказа со своим составом. Считает её
    // отдельный разбор: там своя цена за стебель, вместимость в «местах» и
    // запрет смешивать виды цветов.
    // Букет из дропа: цену, количество и право на покупку берём у сервера.
    // Из браузера приходит только «вот этот сорт» — всё остальное он мог бы
    // выдумать, а тут дешевле обычного каталога на тысячу рублей.
    if (it && it.kind === "drop") {
      if(String(rec.get("date"))!==moscowToday())fail("Букеты дропа доступны только на сегодня — с доставкой или самовывозом. На другую дату выберите букет из обычного каталога.");
      const dr = require(`${__hooks}/lib/drop.js`);
      const выдача = dr.взять(app, rec.get("customer"), it.id, rec.get("phone"));
      let p;
      try { p = app.findRecordById("products", String(выдача.product || it.id)); } catch (_) { fail("Сорт из дропа больше недоступен."); }
      const lengthError = mothersDayLengthProblem(app, rec.get("date"), p, выдача.len);
      if (lengthError) fail(lengthError);
      items.push({ id: p.id, kind: "drop", name: `${p.get("name")} ${выдача.len} см, ${выдача.cnt} шт (дроп)`,
        label: `${выдача.len}-${выдача.cnt}`, label_text: `${выдача.cnt} шт · ${выдача.len} см`,
        qty: 1, price: выдача.price, sum: выдача.price, stems: выдача.cnt });
      // Остаток каталога НЕ трогаем (решение владельца 26.10): букеты на дроп
      // отложены отдельно, их считает счётчик самого дропа. Списание со склада
      // идёт как обычно — через заказ в МоёмСкладе.
      sum += выдача.price;
      rec.set("note", String(rec.get("note") || "").slice(0, 1800) + (rec.get("note") ? " · " : "") + "Дроп дня");
      // отметку «забрал» ставим после сохранения заказа — в хуке ниже
      rec.set("vid", rec.get("vid") || "");
      if (!rec.get("drop_q")) rec.set("drop_q", выдача.очередь.id);
      return;
    }
    if (it && it.kind === "basket") {
      const r = require(`${__hooks}/lib/basket.js`).разобрать(app, s, it, String(rec.get("date") || ""));
      r.take.forEach((x) => { const error = mothersDayLengthProblem(app, rec.get("date"), x.p, x.len); if (error) fail(error); });
      items.push(r.item);
      r.take.forEach((x) => take.push(x));
      if (r.dx > корзДоставка) корзДоставка = r.dx;
      sum += r.item.sum;
      return;
    }
    let p;
    try { p = app.findRecordById("products", String(it.id)); } catch (_) { fail("Один из букетов больше недоступен. Обновите страницу."); }
    const motherPreorder = isMothersDayPreorder(rec, p);
    if (!p.get("active") && !motherPreorder) fail(`«${p.get("name")}» сейчас недоступен.`);
    const qty = Math.floor(+it.qty);
    if (!(qty >= 1 && qty <= 99)) fail("Неверное количество.");
    const variants = variantsOf(p, s);
    let price = p.get("price"), label = "";
    if (variants.length) {
      const v = variants.find((x) => x.label === String(it.label || ""));
      if (v) { price = v.price; label = v.label; }
      else {
        // Своё количество: в прайсе стоят ступени 25/51/101/201, а человек
        // попросил 37. Считаем цену по той же кривой между соседними
        // ступенями. Браузеру не верим — цену считает сервер, как и всегда.
        const m = String(it.label || "").match(/^(\d+)-(\d+)$/);
        const lengths = jget(p, "lengths");
        const своя = m && Array.isArray(lengths) && lengths.indexOf(+m[1]) >= 0 && !p.get("is_express")
          ? ценаЗаШтуки(priceTables(s).find((x) => x.id === p.get("price_table")) || priceTables(s)[0], +m[1], +m[2])
          : null;
        if (!своя) fail(`Выберите размер для «${p.get("name")}».`);
        price = своя; label = `${+m[1]}-${+m[2]}`;
      }
    }
    const lengthError = mothersDayLengthProblem(app, rec.get("date"), p, String(label || it.label || "").split("-")[0]);
    if (lengthError) fail(lengthError);
    // цену проверяем здесь: пустое поле в карточке даёт ноль, и букет уходил бы даром
    if (!(+price > 0)) fail(`У «${p.get("name")}» не указана цена. Позвоните нам — оформим вручную.`);
    // Остатки: сколько стеблей забронировано под сайт. Проверяем здесь, а списываем
    // ниже, когда весь заказ уже прошёл проверки — иначе списали бы под отказ.
    if (label) {
      const m = String(label).match(/^(\d+)-(\d+)$/);
      if (m && !motherPreorder && !stockOk(p, m[1], +m[2] * qty)) {
        const have = +stockOf(p)[m[1]] || 0;
        const едет = +((incomingOf(p)[m[1]] || {}).qty) || 0;
        fail(`«${p.get("name")}» ${m[1]} см: осталось ${have} ${have === 1 ? "цветок" : "штук"}${едет ? ` (и ${едет} в пути)` : ""}. Уменьшите количество.`);
      }
      if (!motherPreorder) take.push({ p, len: m ? m[1] : "", stems: m ? +m[2] * qty : 0 });
    }
    // Предзаказ собираем к празднику, сегодняшние готовые букеты не расходуем.
    if (p.get("is_express") && !motherPreorder) {
      const raw = jget(p, "variants");
      const vrow = (label && Array.isArray(raw)) ? raw.find((x) => x && x.label === label) : null;
      const perVariant = vrow && vrow.ready !== undefined && vrow.ready !== null;
      const have = perVariant ? Math.max(0, +vrow.ready || 0) : Math.max(0, +p.get("ready_qty") || 0);
      const what = `«${p.get("name")}»${label ? ` (${labelText(label)})` : ""}`;
      if (have < qty) {
        fail(have ? `${what}: остал${have === 1 ? "ся" : "ось"} ${have} шт. Уменьшите количество.` : `${what} уже разобрали.`);
      }
      take.push({ p, express: true, qty, label: perVariant ? label : "" });
    }
    items.push({ id: p.id, preorder: motherPreorder || undefined, name: p.get("name"), label, label_text: label ? labelText(label) : "", price: +price, qty, sum: price * qty });
    sum += price * qty;
    bonus += (p.get("bonus") || 0) * qty;
  });
  if(String(rec.get("date"))==="2026-11-29"){
    const reserveError=require(`${__hooks}/lib/occasion.js`).stockProblem(app,items);
    if(reserveError)fail(reserveError);
  }
  if (sum < (s.get("min_order") || 0)) fail(`Минимальная сумма заказа — ${rub(s.get("min_order"))}.`);

  // Двойное нажатие «Оформить» давало два одинаковых заказа с разницей в секунды
  // (так вышло с №3041 и №3042). Отбиваем повтор: тот же телефон и та же сумма за две минуты.
  let twin = null;
  try {
    const tail = String(rec.get("phone") || "").replace(/\D/g, "").slice(-10);
    if (tail.length === 10) {
      const since = new Date(Date.now() - 2 * 60000).toISOString().replace("T", " ").slice(0, 19);
      // сравниваем сумму букетов: доставка считается ниже и у дубля может отличаться на копейки
      const same = app.findRecordsByFilter("orders",
        `phone ~ {:t} && items_sum = {:s} && created > {:since} && status != "cancelled"`,
        "-created", 1, 0, { t: tail, s: sum, since });
      if (same.length) twin = same[0];
    }
  } catch (_) {}
  if (twin) fail(`Такой заказ уже оформлен — №${twin.get("number")}. Если нужен второй букет, подождите пару минут.`);

  const pickup = String(rec.get("delivery_type") || "delivery") === "pickup";
  if (pickup && !s.get("pickup")) fail("Самовывоз сейчас недоступен.");
  rec.set("delivery_type", pickup ? "pickup" : "delivery");
  if (pickup) {
    rec.set("zone", "");
    // тот же текст, что покупатель видел на своей витрине: точка одна, названия разные
    const br = brandOfOrder(app, rec);
    rec.set("address", (br && br.get("pickup_address")) || s.get("pickup_address") || "Самовывоз");
  }

  const unknownAddress = !pickup && !!rec.get("unknown_address");
  if(unknownAddress && String(rec.get("date")).slice(0,10)==="2026-11-29") fail("Для доставки 29 ноября укажите адрес получателя. Уточнение адреса снова доступно с 30 ноября.");
  rec.set("unknown_address", unknownAddress);
  if (unknownAddress) {
    const recipient = String(rec.get("recipient") || "").trim();
    const phone = String(rec.get("recipient_phone") || "").trim();
    const digits = phone.replace(/\D/g, "");
    if (!recipient) fail("Укажите имя получателя, чтобы мы уточнили адрес.");
    if (digits.length < 10 || digits.length > 15) fail("Укажите телефон получателя, чтобы мы уточнили адрес.");
    rec.set("recipient_phone", phone.slice(0,40));
    rec.set("recipient", `${recipient}, ${phone}`.slice(0,200));
    rec.set("address", "Адрес уточнить у получателя");
    rec.set("zone", ""); rec.set("zone_name", "адрес неизвестен — уточнить у получателя");
    ["street","house","block","entrance","floor","flat","intercom"].forEach(k => rec.set(k,""));
    ["lat","lon","distance_km","mkad_km"].forEach(k => rec.set(k,0));
  } else rec.set("recipient_phone", "");
  let delivery = unknownAddress ? 700 : 0;
  let адресНеУзнан = false;   // карта не нашла дом — предупредим менеджера ниже
  if (!pickup && !unknownAddress) {
    // Адрес всегда по частям: улица, дом, корпус, подъезд, этаж, квартира, домофон.
    const geo = require(`${__hooks}/lib/geo.js`);
    const parts = {};
    ["street", "house", "block", "entrance", "floor", "flat", "intercom"].forEach((k) => {
      parts[k] = String(rec.get(k) || "").trim();
      rec.set(k, parts[k]);
    });
    if (!parts.street) fail("Укажите улицу.");
    if (!parts.house) fail("Укажите дом.");
    rec.set("address", geo.addressLine(parts));

    if (autoDelivery(s)) {
      // Считает карта: круги от магазина или расстояние от МКАД. Адрес проверяем здесь заново: цену, которую
      // посчитал браузер, не принимаем на веру.
      const r = geo.check(app, s, parts, sum);
      // АДРЕС, КОТОРЫЙ НЕ УЗНАЛИ КАРТЫ, НЕ ПОВОД ТЕРЯТЬ ЗАКАЗ.
      // Настоящие отказы помечены `hard`: не указана улица или дом, адрес
      // дальше, чем мы возим, не настроены зоны. Всё остальное — «карта его
      // не знает»: новостройка, апартаменты, посёлок. За две недели на этом
      // отвалились 160 человек, 41 ушёл совсем. Такой заказ принимаем по
      // обычной городской цене и помечаем менеджеру — пусть уточнит звонком
      // и поправит доставку, если адрес окажется за городом.
      if (!r.ok && r.hard) fail(r.error);
      if (!r.ok) {
        const город = +s.get("mkad_price") || 0;
        if (!город) fail(r.error);
        rec.set("address", geo.addressLine(parts));
        rec.set("zone", "");
        rec.set("zone_name", "адрес не распознан картой — уточнить");
        адресНеУзнан = true;
        delivery = город;
      } else {
        rec.set("zone", r.zone || "");
        rec.set("zone_name", r.zoneName || "");   // пояс словами — для разреза по географии
        rec.set("address", r.address);
        rec.set("lat", r.lat); rec.set("lon", r.lon);
        rec.set("distance_km", r.km);
        rec.set("mkad_km", r.out_km || 0);
        delivery = r.price;
      }
    } else {
      const zoneId = rec.get("zone");
      if (zoneId) {
        let z;
        try { z = app.findRecordById("delivery_zones", zoneId); } catch (_) { fail("Выберите зону доставки."); }
        if (!z.get("active")) fail("Выберите зону доставки.");
        delivery = (z.get("free_from") > 0 && sum >= z.get("free_from")) ? 0 : (z.get("price") || 0);
      } else if (app.findRecordsByFilter("delivery_zones", "active = true", "", 1, 0).length) {
        fail("Выберите зону доставки.");
      }
    }
  }

  const date = String(rec.get("date"));
  const capacityError=require(`${__hooks}/lib/holiday-delivery-capacity.js`).problem(app,rec);
  if(capacityError)fail(capacityError);
  const now = moscowNow();
  const closed = jget(s, "closed_dates") || [];
  if (date < now.date) fail("Эта дата уже прошла.");
  if (date > addDays(now.date, s.get("days_ahead") || 14)) fail("Выберите более близкую дату.");
  if (closed.indexOf(date) >= 0) fail("В этот день мы не доставляем. Выберите другую дату.");

  // интервал пересчитываем здесь заново: цену и время, присланные браузером, не принимаем на веру
  const interval = String(rec.get("interval") || "");
  // Проверяем правилами, а не списком: браузер и сервер считают время в разные секунды,
  // и точное совпадение строки давало отказ на верном интервале.
  const allExpress = items.length > 0 && items.every((it) => {
    try { return !!app.findRecordById("products", String(it.id)).get("is_express"); } catch (_) { return false; }
  });
  const bad = slotProblem(s, date, sum, interval, pickup, readyOf(app, items), allExpress, fromMinOf(app, items, pickup));
  if (bad) fail(bad);

const card = !!(s.get("pay_card") && s.get("cp_public_id") && s.get("cp_secret"));
  const method = String(rec.get("payment_method") || "");
  if (method === "card" && !card) fail("Оплата картой сейчас недоступна.");
  // при получении платят только на самовывозе; пока карта не подключена — оставляем оплату при получении
  const onDeliveryOk = card ? (pickup && s.get("pay_on_delivery")) : true;
  if (method !== "card" && !onDeliveryOk) fail(pickup ? "Выберите оплату картой." : "Доставку нужно оплатить картой на сайте. Оплата при получении — только при самовывозе.");
  rec.set("payment_method", method === "card" ? "card" : "on_delivery");
  rec.set("payment_status", "unpaid");

  // первый заказ после чистки истории начинается с number_base, чтобы номера не повторялись в МоёмСкладе
  const last = app.findRecordsByFilter("orders", "number > 0", "-number", 1, 0);
  rec.set("number", last.length ? last[0].get("number") + 1 : (+s.get("number_base") || 1001));
  rec.set("invoice", invoicePrefix(app, rec.get("brand")) + rec.get("number"));
  rec.set("status", "new");
  rec.set("items", items);
  rec.set("items_sum", sum);
  // Надбавка за большую корзину: её везут иначе, чем букет. Прибавляем к уже
  // посчитанной цене доставки, а не заменяем — расстояние никуда не делось.
  // При самовывозе надбавки нет: нести будет сам покупатель.
  if (корзДоставка > 0 && !pickup) delivery += корзДоставка;
  const hourlyFee = slotSurcharge(s, date, interval, pickup);
  delivery += hourlyFee;
  rec.set("delivery_price", delivery);
  rec.set("total", sum + delivery);
  rec.set("bonus", bonus);
  rec.set("comment", unknownAddress ? "⚠️ УТОЧНИТЬ АДРЕС У ПОЛУЧАТЕЛЯ. Предоплата доставки 700 ₽; если потребуется доплата, отправителю нужна ссылка на оплату." : адресНеУзнан
    ? "⚠️ Карта не нашла этот адрес. Доставка посчитана по городу — проверьте адрес с покупателем."
    : "");
  // просьба курьеру — только при доставке; длину режем на сервере, клиенту не верим
  rec.set("delivery_note", pickup ? "" : (unknownAddress ? "Адрес уточнить у получателя. Предоплата доставки 700 ₽. Возможна доплата по ссылке отправителю. " : "") + String(rec.get("delivery_note") || "").slice(0, unknownAddress ? 350 : 500));
  rec.set("tg_code", $security.randomString(10));   // по нему покупатель подпишется на статусы в боте
  // откуда пришёл человек — чтобы считать не только посетителей по источникам, но и деньги
  rec.set("source", String(rec.get("source") || "").slice(0, 60));
  rec.set("vid", String(rec.get("vid") || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 40));

  // Списываем остатки в самом конце, когда заказ уже прошёл все проверки.
  // Пишем запросом, а не сохранением товара: соседнее сохранение из копии,
  // прочитанной раньше, вернуло бы старое число обратно.
  take.forEach((t) => {
    if (t.express) {
      try {
        if (t.label) {
          // количество лежит внутри варианта — правим json и пишем запросом
          const raw = jget(t.p, "variants") || [];
          const next = raw.map((x) => (x && x.label === t.label)
            ? Object.assign({}, x, { ready: Math.max(0, (+x.ready || 0) - t.qty) }) : x);
          app.db().newQuery("UPDATE products SET variants = {:v} WHERE id = {:id}")
            .bind({ v: JSON.stringify(next), id: t.p.id }).execute();
        } else {
          app.db().newQuery("UPDATE products SET ready_qty = MAX(0, IFNULL(ready_qty,0) - {:n}) WHERE id = {:id}")
            .bind({ n: t.qty, id: t.p.id }).execute();
        }
      } catch (err) { throw err; }
      return;
    }
    if (!t.len || !t.stems) return;
    const st = stockOf(t.p);
    if (st[t.len] === undefined || st[t.len] === null) return;   // по этой длине учёта нет
    // Списываем из остатка и даём ему уйти в минус. Минус — это стебли, уже
    // обещанные покупателям из машины, которая ещё едет: когда она придёт и
    // привоз прибавится, всё сойдётся само.
    // Трогать сам привоз нельзя: он пересчитывается из накладных, и списание
    // оттуда затёрлось бы при первой же правке накладной.
    st[t.len] = (+st[t.len] || 0) - t.stems;
    try {
      app.db().newQuery("UPDATE products SET stock = {:v} WHERE id = {:id}")
        .bind({ v: JSON.stringify(st), id: t.p.id }).execute();
    } catch (err) { throw err; }
  });
}

// Как называется сайт витрины — для писем покупателю. Пусто или не нашли —
// возвращаем общее имя из настроек, чтобы в тексте не было дырки.
function siteName(app, brandId) {
  if (brandId) {
    try {
      const b = app.findRecordById("brands", String(brandId));
      const d = String(b.get("domain") || "").trim();
      if (d) return d.replace(/^www\./, "");
      const n = String(b.get("name") || "").trim();
      if (n) return n;
    } catch (_) {}
  }
  try {
    const u = String(settings(app).get("site_url") || "").trim();
    if (u) return u.replace(/^https?:\/\//, "").replace(/\/$/, "");
  } catch (_) {}
  return "нашем сайте";
}

// Адрес сайта витрины. Ссылки в ботах строились из общего site_url, поэтому
// покупатель «Гет Букета» и LasFlore получал ссылки на venikoff.net.
function siteUrl(app, brandId) {
  if (brandId) {
    try {
      const b = app.findRecordById("brands", String(brandId));
      const d = String(b.get("domain") || "").trim();
      if (d) return "https://" + d.replace(/^www\./, "");
    } catch (_) {}
  }
  try { return String(settings(app).get("site_url") || "").replace(/\/$/, ""); } catch (_) { return ""; }
}

// ---------- Телеграм ----------
// Одна попытка может не дойти (связь с Телеграмом иногда подвисает), поэтому пробуем дважды —
// иначе уведомление о заказе теряется совсем.
function tg(token, method, payload) {
  if (!token) return null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = $http.send({
        url: `https://api.telegram.org/bot${token}/${method}`,
        method: "POST",
        body: JSON.stringify(payload || {}),
        headers: { "content-type": "application/json" },
        timeout: 20,
      });
      // В журнал пишем, КТО и КОМУ не смог отправить: «chat not found» без этого
      // неразличимо — то ли адрес устарел, то ли чужой бот пишет тому, кто его
      // не запускал. Секрет ключа не пишем, только номер бота до двоеточия.
      if (res.statusCode !== 200) {
        console.log("telegram", method, res.statusCode,
          "бот " + String(token).split(":")[0],
          "чат " + String((payload && (payload.chat_id || payload.callback_query_id)) || "?"),
          toString(res.body));
      }
      return res.json;
    } catch (err) {
      console.log("telegram error", method, attempt, err);
      if (attempt === 2) return null;
    }
  }
  return null;
}

// Фото отправляем файлом, а не ссылкой: Телеграм до нашего сервера не достукивается
// (по той же причине не работают их webhook'и), и на ссылку отвечал «failed to get HTTP URL content».
function tgPhoto(token, chat, path, caption, keyboard) {
  if (!token || !chat || !path) return null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const form = new FormData();
      form.append("chat_id", String(chat));
      if (caption) form.append("caption", String(caption).slice(0, 1000));
      if (keyboard) form.append("reply_markup", JSON.stringify(keyboard));
      form.append("photo", $filesystem.fileFromPath(path));
      const res = $http.send({
        url: `https://api.telegram.org/bot${token}/sendPhoto`,
        method: "POST",
        body: form,
        timeout: 60,
      });
      if (res.statusCode !== 200) console.log("telegram sendPhoto", res.statusCode, toString(res.body));
      return res.json;
    } catch (err) {
      console.log("telegram sendPhoto error", attempt, err);
      if (attempt === 2) return null;
    }
  }
  return null;
}

// ключ клиентского бота (если не задан — общий)

// Каким ботом писать покупателю. У витрины свой бот; нет — общий из настроек.
function clientToken(s, brand) {
  return (brand && brand.get("tg_client_token")) || s.get("tg_client_token") || s.get("tg_token");
}
// Отмечаем, в чьём боте человек написал. Это единственный честный способ
// узнать, кому витрина вправе слать рассылку: писать первым бот может только
// тому, кто его запустил. Пишем запросом, мимо хуков, и только существующей
// карточке — заводить покупателя ради метки незачем.
function markBot(app, kind, chat, brand) {
  const slug = brand && brand.get ? String(brand.get("slug") || "") : String(brand || "");
  if (!chat || !slug) return;
  const поле = kind === "max" ? "max_brands" : "tg_brands";
  const где = kind === "max" ? "max_chat" : "tg_chat";
  try {
    app.db().newQuery(
      `UPDATE customers SET ${поле} = CASE
         WHEN ${поле} IS NULL OR ${поле} = '' THEN {:one}
         WHEN instr(${поле}, {:one}) > 0 THEN ${поле}
         ELSE ${поле} || {:tail} END
       WHERE ${где} = {:chat}`)
      .bind({ one: "," + slug + ",", tail: slug + ",", chat: String(chat) }).execute();
  } catch (err) { console.log("markBot", err); }
}

// Витрина заказа: по ней и выбираем бота. В Телеграме номер собеседника у разных
// ботов одинаковый (это номер человека), поэтому «каким ботом отвечать» можно
// понять только из заказа, а не из номера.
function brandOfOrder(app, o) {
  const id = o && o.get("brand");
  if (!id) return null;
  try { return app.findRecordById("brands", String(id)); } catch (_) { return null; }
}

// Три уровня доступа в служебный бот:
//   bossIds    — полное управление: товары, цены, «Стоп заказов», ответы покупателям;
//   watcherIds — только уведомления: видит всё, менять не может ничего;
//   floristIds — только фото букетов, без телефонов и адресов покупателей.
// adminIds — это «кому шлём уведомления», то есть первые два вместе.
// Права проверяются по bossIds, а не по adminIds: иначе наблюдатель стал бы хозяином.
function idList(s, field) {
  return String(s.get(field) || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
}
function bossIds(s) { return idList(s, "tg_admins"); }
function watcherIds(s) { return idList(s, "tg_watchers"); }
function adminIds(s) {
  const boss = bossIds(s);
  return boss.concat(watcherIds(s).filter((x) => boss.indexOf(x) < 0));
}
// Флористы: в служебном боте им можно только отправлять фото готовых букетов
function floristIds(s) { return idList(s, "tg_florists"); }

function orderText(o) {
  const items = (jget(o, "items") || []).map((it) => `• ${it.name}${it.label_text ? " · " + it.label_text : ""} × ${it.qty} — ${rub(it.sum)}`).join("\n");
  return [
    `🧾 Заказ №${o.get("number")} — ${STATUS[o.get("status")] || o.get("status")}`,
    "",
    items,
    `Доставка: ${rub(o.get("delivery_price") || 0)}`,
`Итого: ${rub(o.get("total") || 0)}`,
o.get("payment_method") === "card" ? (o.get("payment_status") === "paid" ? "💳 Оплачено картой" : "💳 Ожидает оплаты картой") : "💵 Оплата при получении",
    "",
    `📅 ${dateRu(o.get("date"))}, ${o.get("interval") || "—"}`,
    o.get("delivery_type") === "pickup" ? `🏪 Самовывоз: ${o.get("address")}` :
      `📍 ${o.get("address")}${o.get("distance_km") ? ` (${o.get("distance_km")} км)` : ""}`,
    `👤 ${o.get("name")}, ${o.get("phone")}`,
    o.get("recipient") ? `🎁 Получатель: ${o.get("recipient")}` : "",
    o.get("note") ? `💌 Открытка: ${o.get("note")}` : "",
    o.get("delivery_note") ? `🚚 Курьеру: ${o.get("delivery_note")}` : "",
    o.get("tg_chat") ? "📱 Клиент подписан на статусы в Телеграме" : o.get("max_chat") ? "📱 Клиент подписан на статусы в MAX" : "",
    o.get("photo_status") === "approved" ? "👍 Клиент одобрил фото" : o.get("photo_status") === "rework" ? `👎 Клиент просит поправить: ${o.get("photo_comment") || "без комментария"}` : o.get("photo_status") === "waiting" ? "⏳ Ждём ответ клиента по фото" : "",
  ].filter((x) => x !== "").join("\n");
}

// Статус заказа меняется только в МоёмСкладе (ms-status.pb.js тянет его раз в минуту),
// поэтому кнопок смены статуса в боте нет — иначе бот и МойСклад перебивали бы друг друга.
function orderKeyboard(o) {
  return { inline_keyboard: [[{ text: "📷 Отправить фото букета клиенту", callback_data: `fo:${o.id}` }]] };
}

// Что видит флорист: что собрать и к какому времени. Ни телефона, ни адреса,
// ни имени — ему это не нужно, а персональные данные по чатам гулять не должны.
function floristText(o) {
  const items = (jget(o, "items") || []).map((it) => `• ${it.name}${it.label_text ? " · " + it.label_text : ""} × ${it.qty}`).join("\n");
  return `🌸 Заказ №${o.get("number")} — ${STATUS[o.get("status")] || o.get("status")}\n${items}\n\n${o.get("delivery_type") === "pickup" ? "Самовывоз" : "Доставка"}: ${whenText(o)}`
    + (o.get("note") ? `\nОткрытка: ${o.get("note")}` : "");
}

// Клавиатура флориста: внизу всегда висят номера заказов, по которым фото ещё не ушло.
// Нажал номер — бот ждёт фото именно для него. Ничего печатать не нужно.
function floristKeyboard(app) {
  let live = [];
  try {
    // только свежие: зависшие вчерашние заказы не должны загромождать клавиатуру
    const since = new Date(Date.now() - 2 * 864e5).toISOString().replace("T", " ").slice(0, 19);
    live = app.findRecordsByFilter("orders",
      `status != "done" && status != "cancelled" && photo_file_id = "" && created > {:since}`,
      "number", 12, 0, { since });
  } catch (_) {}
  const rows = [];
  for (let i = 0; i < live.length; i += 3) {
    rows.push(live.slice(i, i + 3).map((o) => ({ text: `№${o.get("number")}` })));
  }
  rows.push([{ text: "Обновить список" }]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true,
    input_field_placeholder: live.length ? "Нажмите номер заказа и пришлите фото" : "Заказов без фото нет" };
}

function notifyOrder(app, o) {
  const s = settings(app);
  const token = s.get("tg_token");
  adminIds(s).forEach((chat) => tg(token, "sendMessage", { chat_id: chat, text: orderText(o), reply_markup: orderKeyboard(o) }));
  floristIds(s).forEach((chat) => {
    tg(token, "sendMessage", { chat_id: chat, text: floristText(o), reply_markup: orderKeyboard(o) });
    tg(token, "sendMessage", { chat_id: chat, text: "Ждут фото — нажмите номер:", reply_markup: floristKeyboard(app) });
  });
}

// Сообщения покупателю в Телеграм (если он подписался)
const CUSTOMER_TEXT = {
  confirmed: (o) => `Заказ №${o.get("number")} подтверждён. Соберём и пришлём фото перед доставкой.`,
  assembling: (o) => `Заказ №${o.get("number")}: начали собирать ваш букет.`,
  photo: (o) => o.get("delivery_type") === "pickup"
    ? `Заказ №${o.get("number")}: букет готов, ждём вас ${whenText(o)}.`
    : `Заказ №${o.get("number")}: букет собран, скоро выезжаем.`,
  delivering: (o) => `Заказ №${o.get("number")} в пути. Доставим ${whenText(o)}.` +
    (o.get("comment") ? `\nКурьер: ${o.get("comment")}` : ""),
  done: (o) => o.get("delivery_type") === "pickup"
    ? `Заказ №${o.get("number")} выдан. Спасибо, что выбрали venikoff.net!`
    : `Заказ №${o.get("number")} доставлен. Спасибо, что выбрали venikoff.net!`,
  cancelled: (o) => `Заказ №${o.get("number")} отменён. Если это ошибка — позвоните нам.`,
};
// Покупатель мог подписаться в Телеграме или в MAX — пишем туда, где он есть.
function notifyCustomer(app, o, status) {
  const make = CUSTOMER_TEXT[status];
  if (!make) return;
  const tgChat = o.get("tg_chat"), maxChat = o.get("max_chat");
  if (!tgChat && !maxChat) return;
  const s = settings(app);
  const text = make(o);
  // Если сообщение не ушло — покупатель об этом не узнает, поэтому говорим владельцу.
  const failed = [];
  if (tgChat) {
    const r = tg(clientToken(s, brandOfOrder(app, o)), "sendMessage", { chat_id: tgChat, text });
    if (!r || !r.ok) failed.push(`Телеграм (${(r && r.description) || "нет ответа"})`);
  }
  if (maxChat) {
    // подключаем здесь, а не сверху: иначе два модуля требуют друг друга
    try {
      const r = require(`${__hooks}/lib/max.js`).send(s.get("max_token"), maxChat, text);
      if (!r || !r.ok) failed.push(`MAX (${(r && r.error) || "нет ответа"})`);
    } catch (err) { console.log("max notify", err); failed.push("MAX (ошибка)"); }
  }
  if (failed.length) {
    adminIds(s).forEach((chat) => tg(s.get("tg_token"), "sendMessage", { chat_id: chat,
      text: `⚠️ Заказ №${o.get("number")}: не удалось сообщить покупателю — ${failed.join(", ")}.\nПозвоните: ${o.get("name")}, ${o.get("phone")}` }));
  }
}

module.exports = {
  isMothersDayPreorder, mothersDayLengthProblem, STATUS, COUNTS, rub, jget, settings, role, can, claim, unclaim, moscowToday, fileUrl, labelText, estimateVariants, variantsOf, priceTables, ценаЗаШтуки, рамкиШтук, catalog, prepareOrder, invoicePrefix, invoiceOf, loadExtra, notifyCustomer, readyOf, fromMinOf, stockOf, stockOk, incomingOf, availAt,
  tg, tgPhoto, clientToken, markBot, siteName, siteUrl, brandOfOrder, adminIds, bossIds, watcherIds, floristIds, floristText, floristKeyboard, orderText, orderKeyboard, notifyOrder, dateRu, whenText, autoDelivery, slotRules, slotsFor, slotProblem, orderDayClosed,
};

