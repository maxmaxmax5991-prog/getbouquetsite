// Телеграм-бот магазина: добавление товаров фотографией, включение/выключение, заказы.
const shop = require(`${__hooks}/lib/shop.js`);

const menu = (accepting) => ({ keyboard: [[{ text: "Товары" }, { text: "Заказы" }], [{ text: "Добавить товар" }, { text: "Помощь" }], [{ text: accepting ? "Стоп заказов" : "Включить заказы" }, { text: "Нагрузка" }]], resize_keyboard: true });

// Сколько сейчас прибавлено к сборке — словами, для бота
function loadLine(s) {
  const shop2 = require(`${__hooks}/lib/shop.js`);
  const mins = shop2.loadExtra(s, false), pick = shop2.loadExtra(s, true);
  if (!mins && !pick) return "Сейчас обычный режим: собираем как всегда.";
  const until = String(s.get("load_until") || "");
  const hhmm = Date.parse(until) ? new Date(Date.parse(until) + 3 * 3600e3).toISOString().slice(11, 16) : "";
  return `🔥 Высокая нагрузка: доставка +${mins} мин, самовывоз +${pick} мин.${hhmm ? ` Само выключится в ${hhmm} по Москве.` : ""}`;
}
// ld:<минуты доставки>:<минуты самовывоза>; «-» значит «не трогать»
const loadKeys = { inline_keyboard: [
  [{ text: "Доставка +30", callback_data: "ld:30:-" }, { text: "+1 ч", callback_data: "ld:60:-" },
   { text: "+2 ч", callback_data: "ld:120:-" }, { text: "+3 ч", callback_data: "ld:180:-" }],
  [{ text: "Самовывоз +30", callback_data: "ld:-:30" }, { text: "+1 ч", callback_data: "ld:-:60" },
   { text: "+2 ч", callback_data: "ld:-:120" }, { text: "+3 ч", callback_data: "ld:-:180" }],
  [{ text: "✅ Обычный режим", callback_data: "ld:0:0" }],
] };
const PAGE = 8;
// метка товара в подсказке к ответу — по ней узнаём, к чему относится ответ
const TAG = (id) => `[id:${id}]`;
const idFromReply = (m) => (String(m && m.text || "").match(/\[id:([\w]+)\]/) || [])[1];
const orderFromReply = (m) => (String(m && m.text || "").match(/\[ord:([\w]+)\]/) || [])[1];

const HELP = [
  "Как добавить товар:",
  "отправьте фото букета и в подписи к фото напишите 2–3 строки:",
  "",
  "1) Название",
  "2) Цена или размеры",
  "3) Раздел (можно не писать — будет первый раздел)",
  "",
  "Пример — букет с размерами:",
  "Розы Кения красные",
  "25=2190, 51=3890, 101=6590",
  "Кенийские розы",
  "",
  "Пример — сорт одноголовых роз (цена по прайсу длина × количество):",
  "Маритим",
  "50, 60 см",
  "Одноголовые розы",
  "",
  "Пример — одна цена (размеры посчитаются сами, их можно поправить в админке):",
  "Гортензия белая",
  "4990",
  "",
  "«Товары» — список: ✅ на сайте, ⛔️ скрыт. Нажмите на товар — откроются кнопки:",
  "скрыть или показать, изменить цену, переименовать, заменить фото, удалить.",
  "Чтобы найти товар, просто напишите часть названия.",
  "",
  "«Заказы» — активные заказы. Статус меняется в МоёмСкладе и подтягивается сюда сам.",
  "«Стоп заказов» — сайт перестаёт принимать заказы (товары остаются видны). Включить обратно — той же кнопкой.",
  "«Нагрузка» — в запару прибавляет время на сборку всем заказам: сайт сам сдвигает ближайшие интервалы доставки вперёд. Вечером выключается само.",
].join("\n");

function listKeyboard(app, s, filter, params, page, query) {
  const all = app.findRecordsByFilter("products", filter, "sort,-created", 200, 0, params);
  const slice = all.slice(page * PAGE, page * PAGE + PAGE);
  const rows = slice.map((p) => {
    const v = shop.variantsOf(p, s);
    const price = v.length ? Math.min.apply(null, v.map((x) => x.price)) : p.get("price");
    return [{ text: `${p.get("active") ? "✅" : "⛔️"} ${p.get("name")} · ${v.length ? "от " : ""}${shop.rub(price)}`.slice(0, 60), callback_data: `t:${p.id}` }];
  });
  const nav = [];
  if (!query) {
    if (page > 0) nav.push({ text: "‹ Назад", callback_data: `p:${page - 1}` });
    if ((page + 1) * PAGE < all.length) nav.push({ text: "Дальше ›", callback_data: `p:${page + 1}` });
  }
  if (nav.length) rows.push(nav);
  return { total: all.length, markup: { inline_keyboard: rows } };
}

function sendList(app, s, chat, page, query, editMsg) {
  const token = s.get("tg_token");
  const filter = query ? "name ~ {:q}" : "id != ''";
  const { total, markup } = listKeyboard(app, s, filter, query ? { q: query } : {}, page, query);
  const text = query
    ? (total ? `Нашлось: ${total}${total > PAGE ? ` (показаны первые ${PAGE})` : ""}. Нажмите, чтобы скрыть или показать на сайте.` : `Ничего не нашлось по запросу «${query}».`)
    : `Товары (${total}). Нажмите, чтобы скрыть или показать на сайте.`;
  if (editMsg) shop.tg(token, "editMessageText", { chat_id: chat, message_id: editMsg, text, reply_markup: markup });
  else shop.tg(token, "sendMessage", { chat_id: chat, text, reply_markup: markup });
}

// Карточка товара с кнопками управления
function productCard(app, s, p) {
  const v = shop.variantsOf(p, s);
  const price = v.length ? v.map((x) => `${shop.labelText(x.label)} — ${shop.rub(x.price)}${x.estimated ? " (расчётная)" : ""}`).join("\n") : shop.rub(p.get("price"));
  const url = String(s.get("site_url") || "").replace(/\/$/, "");
  const text = `${p.get("active") ? "✅ На сайте" : "⛔️ Скрыт"}\n\n${p.get("name")}\n\n${price}${url ? `\n\n${url}/#/p/${p.id}` : ""}`;
  const markup = { inline_keyboard: [
    [{ text: p.get("active") ? "⛔️ Скрыть" : "✅ Показать", callback_data: `a:${p.id}` }, { text: "💰 Цена", callback_data: `pr:${p.id}` }],
    [{ text: "✏️ Название", callback_data: `nm:${p.id}` }, { text: "🖼 Фото", callback_data: `ph:${p.id}` }],
    [{ text: "🗑 Удалить", callback_data: `del:${p.id}` }, { text: "‹ К списку", callback_data: "p:0" }],
  ] };
  return { text, markup };
}

// Новая цена товара из текста: «3990», «25=2190, 51=3890» или «50, 60 см»
function applyPrice(app, p, line) {
  if (/см/i.test(line)) {
    const lengths = (line.match(/\d+/g) || []).map(Number).filter((n) => [40, 50, 60, 70, 80].indexOf(n) >= 0);
    if (!lengths.length) return "Не понял длины. Пример: 50, 60 см";
    p.set("lengths", lengths); p.set("variants", null); p.set("price", 0);
  } else if (line.indexOf("=") >= 0) {
    const variants = line.split(/[,;]/).map((part) => {
      const [l, v] = part.split("=").map((x) => x.trim());
      return { label: l, price: +String(v || "").replace(/\D/g, "") };
    }).filter((v) => v.label && v.price > 0);
    if (!variants.length) return "Не понял размеры. Пример: 25=2190, 51=3890";
    p.set("variants", variants); p.set("lengths", null); p.set("price", Math.min.apply(null, variants.map((v) => v.price)));
  } else {
    const price = +String(line).replace(/\D/g, "");
    if (!(price > 0)) return "Пришлите число, например 3990";
    const old = shop.variantsOf(p, app ? shop.settings(app) : null);
    if (old.length && !jsonLengths(p)) {
      // одна цена для товара с размерами — пересчитываем все размеры в той же пропорции
      const base = Math.min.apply(null, old.map((v) => v.price)) || price;
      p.set("variants", old.map((v) => ({ label: v.label, price: Math.max(10, Math.round(v.price * price / base / 10) * 10), photo: v.photo, estimated: v.estimated })));
      p.set("price", price);
    } else { p.set("price", price); p.set("variants", null); p.set("lengths", null); }
  }
  return null;
}
const jsonLengths = (p) => { try { const s = p.getString("lengths"); const v = s ? JSON.parse(s) : null; return Array.isArray(v) && v.length ? v : null; } catch (_) { return null; } };

// Кладём фото к себе на сервер и отдаём клиентскому боту свою ссылку:
// файл другого бота Телеграм скачать не может («failed to get HTTP URL content»).
function photoUrl(app, s, token, fileId, orderId) {
  const info = shop.tg(token, "getFile", { file_id: fileId });
  if (!info || !info.ok) return null;
  try {
    const file = $filesystem.fileFromURL(`https://api.telegram.org/file/bot${token}/${info.result.file_path}`, 60);
    file.name = "bouquet.jpg";
    const rec = new Record(app.findCollectionByNameOrId("order_photos"));
    rec.set("order", orderId);
    rec.set("photo", file);
    app.save(rec);
    const site = String(s.get("site_url") || "").replace(/\/$/, "");
    return {
      url: `${site}/api/files/order_photos/${rec.id}/${rec.get("photo")}`,
      path: `${app.dataDir()}/storage/${rec.collection().id}/${rec.id}/${rec.get("photo")}`,
    };
  } catch (err) {
    console.log("photoUrl", err);
    return null;
  }
}

// Фото готового букета клиенту. Зовём из двух мест: ответ на сообщение бота
// и фото с подписью-номером заказа — флористу так быстрее, карточку искать не надо.
// кто — msg.from того, кто прислал фото. Именно отправитель, а не чат: в группе
// флористов чат один на всех, и по нему все букеты оказались бы одного человека.

function photoOrderRef(caption){
 const m=String(caption||'').trim().match(/^(?:№|#)?\s*([vg])?\s*(\d{3,7}?)(?=(?:\s*(?:vaza|[2-9]\d*buk))*(?:$|[\s.,:;!?]))/i);
 return m?{number:+m[2],prefix:(m[1]||'').toLowerCase(),text:(m[1]||'').toUpperCase()+m[2]}:null;
}
function findPhotoOrder(app,ref){
 if(!ref)return null;
 let order;try{order=app.findFirstRecordByFilter('orders','number = {:n}',{n:ref.number});}catch(_){return null;}
 if(ref.prefix&&String(shop.invoiceOf(order)).toLowerCase()!==ref.prefix+ref.number)return null;
 return order;
}
function photoOrderLabel(order){return String(shop.invoiceOf(order)).replace(/^[vg]/i,x=>x.toUpperCase());}

function sendBouquet(app, s, chat, ord, fileId, brief, кто) {
  const token = s.get("tg_token");
  // В группе флористов нельзя называть имя и телефон покупателя — там посторонние глаза
  const done = (where) => shop.tg(token, "sendMessage", { chat_id: chat,
    text: brief ? `✅ Фото по заказу №${photoOrderLabel(ord)} отправлено клиенту${where}.`
                : `Фото отправлено клиенту${where}: ${ord.get("name")}, ${ord.get("phone")}.` });
    ord.set("photo_file_id", fileId);
    if (кто && кто.id) {
      ord.set("photo_by", String(кто.id));
      // Имя в Телеграме бывает в одну букву («ми»), поэтому рядом @ник: по нему
      // человека всегда можно опознать, а переименовать его можно в админке.
      const имя = [кто.first_name, кто.last_name].filter(Boolean).join(" ");
      ord.set("photo_by_name", (имя && кто.username ? `${имя} (@${кто.username})`
        : имя || (кто.username ? "@" + кто.username : "")).slice(0, 80));
      ord.set("photo_at", new Date().toISOString());
    }
    // Статус меняет только МойСклад. Раньше отправка фото сама ставила «Фото отправлено»,
    // и покупатель получал «букет собран, фото отправим следом», а следом — то же самое фото.
    const st = ord.get("status");
    if (!s.get("ms_enabled") && (st === "new" || st === "confirmed" || st === "assembling")) ord.set("status", "photo");
    // Сохраняем ОДИН раз. Два сохранения подряд присылали клиенту «букет собран» дважды:
    // хук уведомления сравнивает статус с тем, каким запись была при загрузке, и на втором
    // сохранении снова считал статус только что изменившимся.
    if (ord.get("tg_chat") || ord.get("max_chat")) ord.set("photo_status", "waiting");
    app.save(ord);
    if (ord.get("tg_chat")) {
      const saved = photoUrl(app, s, token, fileId, ord.id);
      const caption = `Ваш букет по заказу №${photoOrderLabel(ord)} готов. ${ord.get("delivery_type") === "pickup" ? "Ждём вас" : "Везём"} ${shop.whenText(ord)}.\n\nНравится?`;
      const keys = { inline_keyboard: [[{ text: "👍", callback_data: `ap:${ord.id}` }, { text: "👎", callback_data: `rw:${ord.id}` }]] };
      // файлом, а не ссылкой: до нашего сервера Телеграм не достукивается
      const sent = saved && saved.path
        ? shop.tgPhoto(shop.clientToken(s, shop.brandOfOrder(app, ord)), ord.get("tg_chat"), saved.path, caption, keys)
        : null;
      if (!sent || !sent.ok) {
        return shop.tg(token, "sendMessage", { chat_id: chat, text: `Фото не ушло клиенту — попробуйте отправить ещё раз. Если повторится, скажите мне.` });
      }
      return done("");
    }
    if (ord.get("max_chat")) {
      // в MAX кнопок под фото нет — покупатель отвечает сообщением, ответ разбирает lib/max.js
      const mx = require(`${__hooks}/lib/max.js`);
      const saved = photoUrl(app, s, token, fileId, ord.id);
      const caption = `Ваш букет по заказу №${photoOrderLabel(ord)} готов. ${ord.get("delivery_type") === "pickup" ? "Ждём вас" : "Везём"} ${shop.whenText(ord)}.\n\nНравится?`;
      // картинкой, а не ссылкой: файл кладём в MAX и отправляем вложением
      const keys = [[mx.btn("👍 Нравится", `ap:${ord.id}`), mx.btn("👎 Поправить", `rw:${ord.id}`)]];
      const res = saved && saved.path ? mx.sendPhoto(s.get("max_token"), ord.get("max_chat"), saved.path, caption, keys) : null;
      if (!res || !res.ok) {
        // запасной путь: хотя бы ссылка на фото, чтобы клиент не остался без него
        if (saved && saved.url) mx.send(s.get("max_token"), ord.get("max_chat"), `${caption}\n\n${saved.url}`, keys);
        return shop.tg(token, "sendMessage", { chat_id: chat, text: `Фото ушло клиенту в MAX ссылкой, картинкой не вышло (${(res && res.error) || "нет файла"}). Если повторится, скажите мне.` });
      }
      return done(" в MAX");
    }
    return shop.tg(token, "sendMessage", { chat_id: chat, text: brief
      ? `Фото по заказу №${photoOrderLabel(ord)} сохранено, но клиент не подписан на бота — отправьте ему сами.`
      : `Фото сохранено. Клиент ${ord.get("name")}, ${ord.get("phone")} не подписан на бота — отправьте фото сами.` });
}

function photoFile(token, msg) {
  const photo = msg.photo[msg.photo.length - 1];
  const info = shop.tg(token, "getFile", { file_id: photo.file_id });
  if (!info || !info.ok) return null;
  const file = $filesystem.fileFromURL(`https://api.telegram.org/file/bot${token}/${info.result.file_path}`, 60);
  file.name = "photo.jpg";
  return file;
}

function parseCaption(app, caption) {
  const lines = String(caption || "").split("\n").map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return { error: "Добавьте подпись к фото: название и цену. Напишите «Помощь», чтобы увидеть пример." };
  const name = lines[0].slice(0, 120);
  const priceLine = lines[1] || "";
  const catLine = (lines[2] || "").toLowerCase();
  const cats = app.findRecordsByFilter("categories", "id != ''", "sort", 100, 0);
  let cat = cats.find((c) => !c.get("addon"));
  if (catLine) {
    const found = cats.find((c) => c.get("name").toLowerCase() === catLine || c.get("slug") === catLine) ||
                  cats.find((c) => c.get("name").toLowerCase().indexOf(catLine) >= 0 || catLine.indexOf(c.get("name").toLowerCase()) >= 0);
    if (!found) return { error: `Не нашёл раздел «${lines[2]}». Разделы: ${cats.map((c) => c.get("name")).join(", ")}.` };
    cat = found;
  }
  const out = { name, category: cat.id, addon: cat.get("addon"), lengths: null, variants: null, price: 0 };
  if (/см/i.test(priceLine)) {
    out.lengths = (priceLine.match(/\d+/g) || []).map(Number).filter((n) => [40, 50, 60, 70, 80].indexOf(n) >= 0);
    if (!out.lengths.length) return { error: "Не понял длины. Пример: 50, 60 см" };
  } else if (priceLine.indexOf("=") >= 0) {
    out.variants = priceLine.split(/[,;]/).map((part) => {
      const [l, p] = part.split("=").map((x) => x.trim());
      return { label: l, price: +String(p || "").replace(/\D/g, "") };
    }).filter((v) => v.label && v.price > 0);
    if (!out.variants.length) return { error: "Не понял размеры. Пример: 25=2190, 51=3890, 101=6590" };
    out.price = Math.min.apply(null, out.variants.map((v) => v.price));
  } else {
    out.price = +priceLine.replace(/\D/g, "");
    if (!(out.price > 0)) return { error: "Во второй строке подписи укажите цену, например: 4990" };
    if (!out.addon) out.variants = shop.estimateVariants(name, out.price);
  }
  return out;
}

function addProduct(app, s, chat, msg) {
  const token = s.get("tg_token");
  const parsed = parseCaption(app, msg.caption);
  if (parsed.error) return shop.tg(token, "sendMessage", { chat_id: chat, text: parsed.error });

  const file = photoFile(token, msg);
  if (!file) return shop.tg(token, "sendMessage", { chat_id: chat, text: "Не получилось скачать фото. Попробуйте ещё раз." });

  const col = app.findCollectionByNameOrId("products");
  const p = new Record(col);
  p.set("name", parsed.name);
  p.set("category", parsed.category);
  p.set("price", parsed.price || 0);
  p.set("photo", [file]);
  if (parsed.lengths) p.set("lengths", parsed.lengths);
  if (parsed.variants) p.set("variants", parsed.variants);
  p.set("active", true);
  p.set("sort", 0);
  app.save(p);

  const v = shop.variantsOf(p, s);
  const priceText = v.length ? v.map((x) => `${x.label}: ${shop.rub(x.price)}${x.estimated ? " (расчётная)" : ""}`).join("\n") : shop.rub(p.get("price"));
  const url = String(s.get("site_url") || "").replace(/\/$/, "");
  shop.tg(token, "sendMessage", {
    chat_id: chat,
    text: `Добавлено на сайт: ${p.get("name")}\n\n${priceText}${url ? `\n\n${url}/#/p/${p.id}` : ""}`,
    reply_markup: { inline_keyboard: [[{ text: "⛔️ Скрыть с сайта", callback_data: `t:${p.id}` }]] },
  });
}

// Клиентский бот: только вход в кабинет, подписка на заказ и приветствие
// brand — витрина, чьим ботом пришло сообщение: им же и отвечаем
function handleClient(app, upd, brand) {
  const s = shop.settings(app);
  const token = shop.clientToken(s, brand);

  // Запоминаем, в чьём боте человек написал: от этого зависит, кому витрина
  // вправе слать рассылку (писать первым бот может только своим подписчикам).
  try {
    const кто = (upd.callback_query && upd.callback_query.message && upd.callback_query.message.chat)
      || (upd.message && upd.message.chat);
    if (кто && кто.id && brand) shop.markBot(app, "tg", кто.id, brand);
  } catch (_) {}

  // клиент оценил фото букета
  if (upd.callback_query) {
    const cb = upd.callback_query, cbChat = cb.message.chat.id;
    const parts = String(cb.data || "").split(":");

    // Оценка после вручения: rv:<id ОПРОСА>:<шаг>:<оценка>. Разбираем её ДО поиска
    // заказа: у остальных кнопок во второй части id заказа, а тут — id опроса,
    // и общая проверка «нашёлся ли заказ» глотала каждое нажатие. Из 120 опросов
    // не дошло ни одного ответа: человек жал звезду, и ничего не происходило.
    if (parts[0] === "rv") {
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Спасибо!" });
      try { require(`${__hooks}/lib/review.js`).answer(app, parts[1], parts[2], parts[3]); } catch (err) { console.log("оценка", err); }
      return;
    }

    let ord = null;
    try { ord = app.findRecordById("orders", parts[1]); } catch (_) {}
    if (!ord) return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
    if (parts[0] === "ap") {
      // то же нажатие может прийти дважды (перезапуск сервера, двойной тап) —
      // второй раз молчим, иначе владельцу дублируется «клиент одобрил фото»
      if (ord.get("photo_status") === "approved") {
        shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Уже передали, спасибо!" });
        return;
      }
      ord.set("photo_status", "approved");
      app.save(ord);
      shop.adminIds(s).forEach((adm) => shop.tg(s.get("tg_token"), "sendMessage", { chat_id: adm, text: `👍 Клиент одобрил фото по заказу №${ord.get("number")}` }));
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Спасибо!" });
      return shop.tg(token, "sendMessage", { chat_id: cbChat, text: "Спасибо! Везём ваш букет." });
    }
    if (parts[0] === "rw") {
      ord.set("photo_status", "rework");
      app.save(ord);
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
      return shop.tg(token, "sendMessage", { chat_id: cbChat, text: "Что поправить?", reply_markup: { inline_keyboard: [
        [{ text: "🎨 Не те цвета", callback_data: `rr:${ord.id}:1` }, { text: "🌸 Не те цветы", callback_data: `rr:${ord.id}:2` }],
        [{ text: "📏 Маловат букет", callback_data: `rr:${ord.id}:3` }, { text: "🎁 Другая упаковка", callback_data: `rr:${ord.id}:4` }],
        [{ text: "✍️ Напишу сам", callback_data: `rr:${ord.id}:0` }],
      ] } });
    }
    if (parts[0] === "rr") {
      const REASONS = { "1": "не те цвета", "2": "не те цветы", "3": "маловат букет", "4": "другая упаковка" };
      const reason = REASONS[parts[2]];
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
      if (reason && ord.get("photo_status") === "rework" && ord.get("photo_comment") === reason) return;   // повтор
      if (!reason) {
        return shop.tg(token, "sendMessage", { chat_id: cbChat, text: `Напишите, что поправить в букете по заказу №${ord.get("number")} [ord:${ord.id}]`, reply_markup: { force_reply: true } });
      }
      ord.set("photo_comment", reason);
      ord.set("photo_status", "rework");
      app.save(ord);
      shop.adminIds(s).forEach((adm) => shop.tg(s.get("tg_token"), "sendMessage", { chat_id: adm, text: `👎 Заказ №${ord.get("number")}: клиенту не подошло — ${reason}` }));
      return shop.tg(token, "sendMessage", { chat_id: cbChat, text: "Передали флористу. Пришлём новое фото." });
    }
    return;
  }

  const msg = upd.message;
  if (!msg) return;
  const chat = msg.chat.id, text = String(msg.text || "").trim();
  const acc = require(`${__hooks}/lib/account.js`);

  // клиент написал, что поправить
  const wish = msg.reply_to_message && (String(msg.reply_to_message.text || "").match(/\[ord:([\w]+)\]/) || [])[1];
  if (wish && text) {
    let ord = null;
    try { ord = app.findRecordById("orders", wish); } catch (_) {}
    if (ord) {
      ord.set("photo_comment", text.slice(0, 1000));
      ord.set("photo_status", "rework");
      app.save(ord);
      shop.adminIds(s).forEach((adm) => shop.tg(s.get("tg_token"), "sendMessage", { chat_id: adm, text: `👎 Заказ №${ord.get("number")}: клиент просит поправить букет\n\n«${text.slice(0, 500)}»` }));
      return shop.tg(token, "sendMessage", { chat_id: chat, text: "Передали флористу. Пришлём новое фото." });
    }
  }

  const login = (text.match(/^\/start\s+l([A-Za-z0-9]+)$/) || [])[1];
  if (login) {
    let rec = null;
    try { rec = app.findFirstRecordByFilter("logins", "code = {:c}", { c: login }); } catch (_) {}
    if (!rec) return shop.tg(token, "sendMessage", { chat_id: chat, text: "Ссылка устарела. Нажмите «Войти» на сайте ещё раз." });
    const who = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ");
    const c = acc.byChat(app, chat, who);
    rec.set("customer", c.id);
    app.save(rec);
    const сайт = shop.siteName(app, rec.get("brand"));
    shop.tg(token, "sendMessage", { chat_id: chat, text: `Готово, ${who || "вы"} вошли на сайте ${сайт}.\n\nЗдесь будут статусы заказов и фото букета перед доставкой.` });
    // Номер берём у самого Телеграма, а не из формы: только такой номер пускает
    // к прошлым заказам. Набранному в форме доверять нельзя — вписать можно любой.
    if (!c.get("phone_ok")) {
      return shop.tg(token, "sendMessage", { chat_id: chat,
        text: "Чтобы в кабинете были и прошлые заказы, подтвердите номер — нажмите кнопку внизу. Мы увидим тот же номер, что привязан к вашему Телеграму.",
        reply_markup: { keyboard: [[{ text: "📱 Подтвердить номер", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } });
    }
    return;
  }

  // Телеграм прислал номер по кнопке. Свой номер — только если contact.user_id совпадает
  // с отправителем: пересланную чужую визитку так не подсунуть.
  if (msg.contact) {
    if (String(msg.contact.user_id || "") !== String(msg.from.id)) {
      return shop.tg(token, "sendMessage", { chat_id: chat, text: "Это чужой номер. Нажмите кнопку «Подтвердить номер» — Телеграм пришлёт ваш собственный." });
    }
    const who = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ");
    const c = acc.byChat(app, chat, who);
    c.set("phone_ok", String(msg.contact.phone_number || ""));
    if (!c.get("phone")) c.set("phone", String(msg.contact.phone_number || ""));
    app.save(c);
    return shop.tg(token, "sendMessage", { chat_id: chat,
      text: "Номер подтверждён. Теперь в кабинете видно все ваши заказы, даже сделанные без входа.",
      reply_markup: { remove_keyboard: true } });
  }

  const sub = (text.match(/^\/start\s+o([A-Za-z0-9]+)$/) || [])[1];
  if (sub) {
    let order = null;
    try { order = app.findFirstRecordByFilter("orders", "tg_code = {:c}", { c: sub }); } catch (_) {}
    // ссылка могла устареть: заказ выполнен и убран или её открыли повторно
    if (!order) {
      const site = shop.siteUrl(app, brand ? brand.id : "");
      return shop.tg(token, "sendMessage", { chat_id: chat,
        text: `Этого заказа уже нет — похоже, ссылка старая.\n\nВы всё равно подключены: сюда придут статусы и фото букета по новым заказам.${site ? `\n\nКаталог: ${site}` : ""}` });
    }
    order.set("tg_chat", String(chat));
    app.save(order);
    shop.adminIds(s).forEach((adm) => shop.tg(s.get("tg_token"), "sendMessage", { chat_id: adm, text: `📱 ${order.get("name")} (${order.get("phone")}) подписался на статусы заказа №${order.get("number")}` }));
    // ссылка на страницу заказа: по ней всегда видно, оплачен он и что с ним сейчас
    const site1 = shop.siteUrl(app, brand ? brand.id : "");
    return shop.tg(token, "sendMessage", { chat_id: chat, text: `Заказ №${order.get("number")} на ${shop.rub(order.get("total"))} принят.\n${order.get("delivery_type") === "pickup" ? "Самовывоз" : "Доставка"}: ${shop.whenText(order)}.\n\nБудем присылать сюда статусы и фото букета.${site1 ? `\n\nСтраница заказа: ${site1}/order/${order.get("tg_code")}` : ""}` });
  }

  // Ждём свободный отзыв после оценок — он важнее, чем обращение в чат
  if (text) {
    try {
      const rv = require(`${__hooks}/lib/review.js`);
      const w = rv.waiting(app, "tg_chat", String(chat));
      if (w) {
        // цифра — оценка, остальное — свободный отзыв; ответить покупателю
        // review.js умеет сам, в том числе ссылкой на Яндекс.Карты
        rv.reply(app, w, text);
        return;
      }
    } catch (err) { console.log("отзыв", err); }
  }

  // Покупатель прислал фото: часто он не описывает, а показывает — пятно, не тот оттенок.
  // Кладём картинку в общую ленту чата и сразу шлём менеджеру.
  if (msg.photo && msg.photo.length) {
    let cust = null;
    try { cust = app.findFirstRecordByFilter("customers", "tg_chat = {:c}", { c: String(chat) }); } catch (_) {}
    if (cust) {
      try {
        const info = shop.tg(token, "getFile", { file_id: msg.photo[msg.photo.length - 1].file_id });
        let file = null;
        if (info && info.ok) {
          file = $filesystem.fileFromURL(`https://api.telegram.org/file/bot${token}/${info.result.file_path}`, 60);
          file.name = "photo.jpg";
        }
        require(`${__hooks}/lib/chat.js`).fromClient(app, cust, String(msg.caption || ""), "tg", file, brand);
        return shop.tg(token, "sendMessage", { chat_id: chat, text: "Спасибо, фото получили — сейчас посмотрим." });
      } catch (err) {
        console.log("фото из чата", err);
        require(`${__hooks}/lib/err.js`).note(app, "Чат", String(err), "фото от покупателя");
      }
    }
  }

  // Обычное сообщение — это вопрос живому человеку. Кладём его в общую ленту чата,
  // менеджер ответит из админки, и ответ вернётся сюда же. Автоответ не шлём:
  // «Заказ №N — Подтверждён» на вопрос «а можно к 18?» выглядит глухо.
  const site = shop.siteUrl(app, brand ? brand.id : "");
  if (text) {
    let cust = null;
    try { cust = app.findFirstRecordByFilter("customers", "tg_chat = {:c}", { c: String(chat) }); } catch (_) {}
    if (cust) {
      try {
        require(`${__hooks}/lib/chat.js`).fromClient(app, cust, text, "tg", null, brand);
        return;
      } catch (err) { console.log("чат из Телеграма", err); }
    }
  }
  let last = null;
  try { last = app.findFirstRecordByFilter("orders", "tg_chat = {:c}", { c: String(chat) }); } catch (_) {}
  if (last) {
    return shop.tg(token, "sendMessage", { chat_id: chat,
      text: `Заказ №${last.get("number")} — ${shop.STATUS[last.get("status")] || last.get("status")}\n${last.get("delivery_type") === "pickup" ? "Самовывоз" : "Доставка"}: ${shop.whenText(last)}\nСумма: ${shop.rub(last.get("total"))}${last.get("payment_status") === "paid" ? " (оплачено)" : ""}${site ? `\n\nВсе заказы: ${site}/me/` : ""}` });
  }
  return shop.tg(token, "sendMessage", { chat_id: chat,
    text: `Здравствуйте! Это бот магазина ${shop.siteName(app, brand ? brand.id : "")}.\n\nЗдесь приходят статусы заказа и фото букета перед доставкой.${site ? `\n\nКаталог и личный кабинет: ${site}` : ""}` });
}

function handle(app, secret, upd) {
  const s = shop.settings(app);
  if (!s.get("tg_secret") || secret !== s.get("tg_secret")) return;
  const token = s.get("tg_token");
  // Права — по bossIds: adminIds это «кому идут уведомления», туда входят и
  // наблюдатели, которым менять ничего нельзя.
  const admins = shop.bossIds(s);

  if (upd.callback_query) {
    const cb = upd.callback_query, chat = cb.message.chat.id;
    const isAdmin = admins.indexOf(String(cb.from.id)) >= 0;
    const isFlorist = shop.floristIds(s).indexOf(String(cb.from.id)) >= 0;
    // флористу — только кнопка «отправить фото букета»
    if (!isAdmin && !(isFlorist && String(cb.data).indexOf("fo:") === 0)) {
      return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет доступа" });
    }
    const [kind, a, b] = String(cb.data).split(":");
    const ask = (title, hint) => {
      const p = app.findRecordById("products", a);
      shop.tg(token, "sendMessage", { chat_id: chat, text: `${title} «${p.get("name")}» ${TAG(p.id)}${hint ? "\n\n" + hint : ""}`, reply_markup: { force_reply: true } });
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
    };
    // Судьба денег по отменённому оплаченному заказу: a — id заказа, b — что
    // с деньгами. Чек возврата бьём ТОЛЬКО на «вернули»: фискальный возврат
    // по деньгам, оставшимся у нас, — враньё в отчётности.
    if (kind === "rf") {
      let ord = null;
      try { ord = app.findRecordById("orders", a); } catch (_) {}
      if (!ord) return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
      if (String(ord.get("refund") || "")) {
        return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Уже записано" });
      }
      const вернули = b === "back";
      try {
        app.db().newQuery("UPDATE orders SET refund = {:r}, refund_at = {:t} WHERE id = {:id}")
          .bind({ r: вернули ? "returned" : "kept", t: new Date().toISOString(), id: ord.id }).execute();
      } catch (err) { console.log("судьба денег", err); }
      let хвост = вернули ? "деньги вернули" : "деньги остались у нас";
      if (вернули) {
        try {
          const ч = require(`${__hooks}/lib/receipt.js`).возврат(app, s, ord, shop.brandOfOrder(app, ord));
          хвост += ч.ok ? ", чек возврата пробит" : (ч.выкл ? "" : `, но чек возврата не пробился: ${ч.error}`);
        } catch (err) { console.log("чек возврата", err); }
      }
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: вернули ? "Записал: вернули" : "Записал: остались" });
      shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id,
        text: `${cb.message.text}\n\n— ${хвост}` });
      return;
    }
    // Итог звонка по неоплаченному заказу — кнопки под сигналом «позвоните сейчас»
    if (kind === "pc") {
      const r = require(`${__hooks}/lib/callnow.js`).итогЗвонка(app, b, a, cb.from.first_name || cb.from.username || "");
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: r ? r.подпись : "Не записал" });
      if (r) {
        shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id,
          text: `${cb.message.text}\n\n— записано: ${r.подпись}${a === "promised" ? "\nДержим букет ещё 3 часа." : ""}` });
      }
      return;
    }
    if (kind === "t" || kind === "a") {
      const p = app.findRecordById("products", a);
      if (kind === "a") { p.set("active", !p.get("active")); app.save(p); }
      const card = productCard(app, s, p);
      if (kind === "a") shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id, text: card.text, reply_markup: card.markup });
      else shop.tg(token, "sendMessage", { chat_id: chat, text: card.text, reply_markup: card.markup });
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: kind === "a" ? (p.get("active") ? "Показан на сайте" : "Скрыт с сайта") : "" });
    } else if (kind === "pr") {
      ask("Новая цена для", "Можно так:\n3990 — одна цена\n25=2190, 51=3890 — размеры\n50, 60 см — длины для одноголовых роз");
    } else if (kind === "nm") {
      ask("Новое название для");
    } else if (kind === "ph") {
      ask("Пришлите новое фото для", "Ответьте на это сообщение фотографией — она заменит текущую.");
    } else if (kind === "del") {
      const p = app.findRecordById("products", a);
      shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id, text: `Удалить «${p.get("name")}» насовсем?\n\nЕсли нужно временно убрать с сайта — лучше «Скрыть».`,
        reply_markup: { inline_keyboard: [[{ text: "🗑 Да, удалить", callback_data: `dy:${p.id}` }, { text: "Отмена", callback_data: `t:${p.id}` }]] } });
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
    } else if (kind === "dy") {
      const p = app.findRecordById("products", a);
      const name = p.get("name");
      app.delete(p);
      shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id, text: `Удалено: ${name}` });
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Удалено" });
    } else if (kind === "p") {
      sendList(app, s, chat, +a || 0, "", cb.message.message_id);
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
    } else if (kind === "rh") {
      // «Взял в работу» по недовольному клиенту
      if (!isAdmin) return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет доступа" });
      try {
        const rv = app.findRecordById("reviews", a);
        rv.set("handled", true);
        rv.set("handled_by", String(cb.from.first_name || "").slice(0, 120));
        app.save(rv);
        shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Отмечено" });
        shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id,
          text: `${cb.message.text}\n\n✅ Взял в работу: ${cb.from.first_name || "менеджер"}` });
      } catch (_) { shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Не нашёл" }); }
    } else if (kind === "ms") {
      // Склад с телефона: «что со складом» и «отправить сейчас».
      //
      // 25.10 МойСклад закрыл доступ к API, и заказы не уезжали 10 часов.
      // Тревога в бот приходила, но сделать по ней с телефона было нечего:
      // причину видно только в журнале сервера, а кнопка «Отправить все»
      // живёт в админке. Теперь и причина, и кнопка здесь.
      if (!isAdmin) return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет доступа" });
      const msl = require(`${__hooks}/lib/ms.js`);
      const set = shop.settings(app);
      const ждут = () => {
        try {
          return app.findRecordsByFilter("orders",
            `ms_id = "" && status != "cancelled" && (delivery_type = "pickup" || payment_status = "paid")`,
            "created", 30, 0);
        } catch (_) { return []; }
      };
      if (String(a) === "check") {
        shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Спрашиваю склад…" });
        const r = msl.ms(set, "GET", "/context/employee");
        const список = ждут();
        const строки = список.slice(0, 10).map((o) => `№${o.get("number")} — ${o.get("ms_error") || "ещё не пробовали"}`);
        return shop.tg(token, "sendMessage", { chat_id: chat,
          text: (r.ok ? `✅ Склад отвечает, доступ есть.` : `🛑 Склад не пускает: ${r.error}`)
            + `\n\nНе уехало заказов: ${список.length}.`
            + (строки.length ? `\n\n${строки.join("\n")}` : "")
            + (r.ok ? "" : `\n\nЕсли написано про доступ к API — это чинится только в кабинете МоегоСклада: права сотрудника или оплата тарифа.`),
          reply_markup: { inline_keyboard: [[{ text: "🚚 Отправить сейчас", callback_data: "ms:push" }, { text: "🔌 Проверить ещё раз", callback_data: "ms:check" }]] } });
      }
      if (String(a) === "push") {
        shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Отправляю…" });
        // снимаем паузу, которую сервер ставит себе после отказа склада
        try { app.db().newQuery("UPDATE settings SET ms_denied_until = 0 WHERE id = {:id}").bind({ id: set.id }).execute(); } catch (_) {}
        const список = ждут().slice(0, 5);
        let ушло = 0; const беды = [];
        список.forEach((o, i) => {
          if (i) { try { require(`${__hooks}/lib/bc.js`).pause(2500); } catch (_) {} }
          try {
            const r = msl.pushOrder(app, o);
            if (r.ok) ушло++; else беды.push(`№${o.get("number")} — ${r.error}`);
          } catch (err) { беды.push(`№${o.get("number")} — ${String(err).slice(0, 120)}`); }
        });
        const осталось = ждут().length;
        return shop.tg(token, "sendMessage", { chat_id: chat,
          text: `Отправил: ${ушло} из ${список.length}. Осталось не уехавших: ${осталось}.`
            + (беды.length ? `\n\n${беды.join("\n")}` : "")
            + (осталось ? `\n\nОстальные сервер добирает сам, по пять в минуту.` : ""),
          reply_markup: осталось ? { inline_keyboard: [[{ text: "🚚 Ещё раз", callback_data: "ms:push" }, { text: "🔌 Проверить склад", callback_data: "ms:check" }]] } : undefined });
      }
      return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
    } else if (kind === "ga") {
      if (!isAdmin) return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет доступа" });
      const gid = String(a), set = shop.settings(app);
      const list = String(set.get("tg_groups") || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
      let said;
      if (String(b) === "y") { if (list.indexOf(gid) < 0) list.push(gid); said = "Буду забирать фото из этой группы"; }
      else { const i = list.indexOf(gid); if (i >= 0) list.splice(i, 1); said = "Группу не слушаю"; }
      set.set("tg_groups", list.join(", "));
      app.save(set);
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: said });
      shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id, text: `${cb.message.text}\n\n✅ ${said}` });
    } else if (kind === "gr") {
      // выдача доступа: a — управление, f — только фото, n — отказ
      if (!isAdmin) return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет доступа" });
      const uid = String(a), what = String(b || "n");
      // Полное управление — это все заказы, телефоны и адреса покупателей.
      // Случайно нажатая кнопка не должна их открывать, поэтому переспрашиваем.
      if (what === "a?") {
        shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
        return shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id,
          text: `${cb.message.text}\n\n⚠️ Полное управление откроет этому человеку все заказы, телефоны и адреса покупателей, переписку и цены. Точно выдаём?`,
          reply_markup: { inline_keyboard: [
            [{ text: "Да, полное управление", callback_data: `gr:${uid}:a` }],
            [{ text: "🔔 Лучше только уведомления", callback_data: `gr:${uid}:w` }],
            [{ text: "📷 Лучше только фото", callback_data: `gr:${uid}:f` }],
            [{ text: "Отмена", callback_data: `gr:${uid}:n` }],
          ] } });
      }
      const set = shop.settings(app);
      const add = (field, id) => {
        const list = String(set.get(field) || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
        if (list.indexOf(id) < 0) list.push(id);
        set.set(field, list.join(", "));
      };
      const drop = (field, id) => {
        set.set(field, String(set.get(field) || "").split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x && x !== id).join(", "));
      };
      let said = "Отказано";
      if (what === "a") { drop("tg_florists", uid); drop("tg_watchers", uid); add("tg_admins", uid); said = "Выдано полное управление"; }
      else if (what === "f") { drop("tg_admins", uid); drop("tg_watchers", uid); add("tg_florists", uid); said = "Выдан доступ: только фото"; }
      else if (what === "w") { drop("tg_admins", uid); drop("tg_florists", uid); add("tg_watchers", uid); said = "Выдан доступ: только уведомления"; }
      else { drop("tg_admins", uid); drop("tg_florists", uid); drop("tg_watchers", uid); }
      app.save(set);
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: said });
      shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id, text: `${cb.message.text}\n\n✅ ${said}` });
      if (what !== "n") {
        shop.tg(token, "sendMessage", { chat_id: uid, text:
          what === "f" ? "Доступ открыт. Присылайте сюда фото готовых букетов: ответом на карточку заказа или с подписью-номером, например 3026."
          : what === "w" ? "Доступ открыт. Сюда будут приходить новые заказы, оплаты, сообщения покупателей и сбои сайта.\n\nЭто только просмотр: менять цены и товары, останавливать приём заказов и отвечать покупателям отсюда нельзя."
          : "Доступ открыт. Напишите «Помощь», чтобы увидеть, что умеет бот." });
      }
    } else if (kind === "ld") {
      if (!isAdmin) return shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет доступа" });
      const set = shop.settings(app);
      const cur = (f) => Math.max(0, Math.min(600, +set.get(f) || 0));
      // «-» значит «оставить как было»: кнопки правят доставку и самовывоз по отдельности
      const num = (v, was) => (String(v) === "-" ? was : Math.max(0, Math.min(600, +v || 0)));
      const mins = num(a, cur("load_extra"));
      const pick = num(b, cur("load_extra_pickup"));
      set.set("load_extra", mins);
      set.set("load_extra_pickup", pick);
      // до конца рабочего дня по Москве, иначе забытый режим испортит утро
      let until = "";
      if (mins > 0 || pick > 0) {
        const now = new Date(Date.now() + 3 * 3600e3);
        const [hh, mm] = String(set.get("delivery_to") || set.get("work_to") || "23:00").split(":");
        const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), +hh || 23, +mm || 0) - 3 * 3600e3;
        until = new Date(end > Date.now() ? end : Date.now() + 3 * 3600e3).toISOString();
      }
      set.set("load_until", until);
      app.save(set);
      const said = (mins || pick) ? `Доставка +${mins}, самовывоз +${pick}` : "Обычный режим";
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: said });
      shop.tg(token, "editMessageText", { chat_id: chat, message_id: cb.message.message_id,
        text: `${loadLine(shop.settings(app))}\n\nПрибавка идёт ко всем заказам: сайт сам сдвинет ближайшие интервалы доставки вперёд.`,
        reply_markup: loadKeys });
      // остальным — чтобы все на смене знали, в каком режиме работаем
      const who = [cb.from.first_name, cb.from.last_name].filter(Boolean).join(" ");
      shop.adminIds(set).filter((x) => x !== String(cb.from.id)).forEach((adm) => shop.tg(token, "sendMessage", {
        chat_id: adm, text: (mins || pick) ? `🔥 ${who || "Кто-то"} включил(а) высокую нагрузку: доставка +${mins} мин, самовывоз +${pick} мин.` : `✅ ${who || "Кто-то"} вернул(а) обычный режим.` }));
    } else if (kind === "fo") {
      const ord = app.findRecordById("orders", a);
      shop.tg(token, "sendMessage", { chat_id: chat,
        text: `Пришлите фото букета для заказа №${ord.get("number")} [ord:${ord.id}]\n\nОтветьте на это сообщение фотографией — отправим её клиенту${ord.get("tg_chat") ? "" : " (клиент пока не подписан на бота, тогда просто сохраним фото)"}.`,
        reply_markup: { force_reply: true } });
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id });
    } else if (kind === "o") {
      // старые сообщения могли остаться с кнопками статусов — статус теперь только из МоегоСклада
      shop.tg(token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Статус меняется в МоёмСкладе" });
    }
    return;
  }

  const msg = upd.message;
  if (!msg) return;
  const chat = msg.chat.id, text = String(msg.text || "").trim();
  // покупатель входит в личный кабинет: /start l<код>
  const login = (text.match(/^\/start\s+l([A-Za-z0-9]+)$/) || [])[1];
  if (login) {
    const acc = require(`${__hooks}/lib/account.js`);
    let rec = null;
    try { rec = app.findFirstRecordByFilter("logins", "code = {:c}", { c: login }); } catch (_) {}
    if (!rec) return shop.tg(token, "sendMessage", { chat_id: chat, text: "Ссылка устарела. Нажмите «Войти» на сайте ещё раз." });
    const who = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ");
    const c = acc.byChat(app, chat, who);
    rec.set("customer", c.id);
    app.save(rec);
    return shop.tg(token, "sendMessage", { chat_id: chat, text: `Готово, ${who || "вы"} вошли на сайте ${shop.siteName(app, rec.get("brand"))}.\n\nЗдесь будут статусы заказов и фото букета перед доставкой.` });
  }

  // покупатель пришёл по ссылке из сайта: /start o<код>
  const payload = (text.match(/^\/start\s+o([A-Za-z0-9]+)$/) || [])[1];
  if (payload) {
    let order = null;
    try { order = app.findFirstRecordByFilter("orders", "tg_code = {:c}", { c: payload }); } catch (_) {}
    if (order) {
      order.set("tg_chat", String(chat));
      app.save(order);
      const when = `${shop.whenText(order)}`;
      admins.forEach((adm) => shop.tg(token, "sendMessage", { chat_id: adm, text: `📱 ${order.get("name")} (${order.get("phone")}) подписался на статусы заказа №${order.get("number")}` }));
      return shop.tg(token, "sendMessage", { chat_id: chat,
        text: `Заказ №${order.get("number")} на ${shop.rub(order.get("total"))} принят.\n${order.get("delivery_type") === "pickup" ? "Самовывоз" : "Доставка"}: ${when}.\n\nБудем присылать сюда статусы: подтверждение, фото букета, отправку и доставку.${shop.siteUrl(app, (shop.brandOfOrder(app, order) || {}).id) ? `\n\nСтраница заказа: ${shop.siteUrl(app, (shop.brandOfOrder(app, order) || {}).id)}/order/${order.get("tg_code")}/` : ""}` });
    }
    return shop.tg(token, "sendMessage", { chat_id: chat, text: "Не нашёл такой заказ. Проверьте ссылку с сайта." });
  }

  // ГРУППА ФЛОРИСТОВ. Бот сидит в чате, куда и так кидают фото с номерами заказов,
  // и забирает оттуда нужные. Работает только в группах, которые разрешил владелец.
  const chatType = String((msg.chat && msg.chat.type) || "private");
  if (chatType === "group" || chatType === "supergroup") {
    const gid = String(msg.chat.id);
    const allowed = String(s.get("tg_groups") || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (allowed.indexOf(gid) < 0) {
      // просим разрешения у владельца, не чаще раза в 10 минут на группу
      let ask = true;
      try {
        const row = new DynamicModel({ value: "" });
        app.db().newQuery("SELECT value FROM watchdog_state WHERE key = {:k}").bind({ k: "group:" + gid }).one(row);
        if (String(row.value || "") > new Date(Date.now() - 10 * 60000).toISOString()) ask = false;
      } catch (_) {}
      if (ask) {
        try {
          app.db().newQuery(`INSERT INTO watchdog_state (key, value, at) VALUES ({:k}, {:v}, {:v})
            ON CONFLICT(key) DO UPDATE SET value = {:v}, at = {:v}`)
            .bind({ k: "group:" + gid, v: new Date().toISOString() }).execute();
        } catch (_) {}
        admins.forEach((adm) => shop.tg(s.get("tg_token"), "sendMessage", { chat_id: adm,
          text: `👥 Бот в группе «${(msg.chat.title || "без названия")}».\nЗабирать оттуда фото с номерами заказов?`,
          reply_markup: { inline_keyboard: [[
            { text: "Да, забирать", callback_data: `ga:${gid}:y` },
            { text: "Нет", callback_data: `ga:${gid}:n` },
          ]] } }));
      }
      return;
    }
    // Разрешённая группа: берём только фото, подписанные номером заказа.
    // Всё остальное молча пропускаем — это рабочая переписка, не наше дело.
    if (!msg.photo || !msg.photo.length) return;
    const pref = photoOrderRef(msg.caption);
    if (!pref) return;
    const gord = findPhotoOrder(app, pref);
    if (!gord) {
      if(pref.prefix)return shop.tg(token,"sendMessage",{chat_id:chat,reply_to_message_id:msg.message_id,text:`Заказа №${pref.text} не нашёл. Проверьте букву витрины и номер.`});
      return;
    }
    const gnum = photoOrderLabel(gord);
    if (gord.get("photo_file_id")) {
      return shop.tg(token, "sendMessage", { chat_id: chat, reply_to_message_id: msg.message_id,
        text: `По заказу №${gnum} фото клиенту уже отправляли. Если нужно заменить — напишите мне в личку.` });
    }
    sendBouquet(app, s, chat, gord, msg.photo[msg.photo.length - 1].file_id, true, msg.from);
    return;
  }

  // Наблюдатель: уведомления получает все, но ничего не меняет. Заявку владельцу
  // за него не шлём — доступ у него уже есть, просто такой.
  if (admins.indexOf(String(msg.from.id)) < 0 && shop.watcherIds(s).indexOf(String(msg.from.id)) >= 0) {
    return shop.tg(token, "sendMessage", { chat_id: chat,
      text: "Сюда приходят новые заказы, оплаты, сообщения покупателей и сбои сайта.\n\nМенять отсюда ничего нельзя: ни цены и товары, ни «Стоп заказов», ни ответы покупателям. Если нужны такие права — скажите владельцу, он откроет." });
  }

  // Флорист: ему можно только прислать фото готового букета — ответом на карточку
  // или фото с подписью-номером заказа. Ни цен, ни чужих адресов он не видит.
  const florists = shop.floristIds(s);
  if (admins.indexOf(String(msg.from.id)) < 0 && florists.indexOf(String(msg.from.id)) >= 0) {
    // Какой заказ сейчас ждёт фото от этого человека (нажал номер на клавиатуре)
    const waitKey = "wait:" + chat;
    const pending = () => {
      try {
        const row = new DynamicModel({ value: "" });
        app.db().newQuery("SELECT value FROM watchdog_state WHERE key = {:k}").bind({ k: waitKey }).one(row);
        const [id, at] = String(row.value || "").split("|");
        return (id && at > new Date(Date.now() - 30 * 60000).toISOString()) ? id : "";
      } catch (_) { return ""; }
    };
    const setPending = (id) => {
      try {
        app.db().newQuery(`INSERT INTO watchdog_state (key, value, at) VALUES ({:k}, {:v}, {:t})
          ON CONFLICT(key) DO UPDATE SET value = {:v}, at = {:t}`)
          .bind({ k: waitKey, v: id ? `${id}|${new Date().toISOString()}` : "", t: new Date().toISOString() }).execute();
      } catch (_) {}
    };

    if (msg.photo && msg.photo.length) {
      const byReply = msg.reply_to_message && orderFromReply(msg.reply_to_message);
      const photoRef = /^(?:№|#)?\s*[vg]?\s*\d{3,7}(?:\s*(?:vaza|[2-9]\d*buk))*\s*$/i.test(String(msg.caption||"").trim()) ? photoOrderRef(msg.caption) : null;
      const num = photoRef && photoRef.text;
      let ord = null;
      if (byReply) { try { ord = app.findRecordById("orders", byReply); } catch (_) {} if(photoRef && (!ord || ord.id !== (findPhotoOrder(app,photoRef)||{}).id)) ord=null; }
      else if (num) { ord = findPhotoOrder(app, photoRef); }
      else { const w = pending(); if (w) { try { ord = app.findRecordById("orders", w); } catch (_) {} } }
      if (!ord) {
        return shop.tg(token, "sendMessage", { chat_id: chat,
          text: "Не понял, для какого заказа фото. Нажмите номер заказа внизу и пришлите фото.",
          reply_markup: shop.floristKeyboard(app) });
      }
      setPending("");
      sendBouquet(app, s, chat, ord, msg.photo[msg.photo.length - 1].file_id, false, msg.from);
      return shop.tg(token, "sendMessage", { chat_id: chat, text: "Ждут фото — нажмите номер:", reply_markup: shop.floristKeyboard(app) });
    }

    // Нажал номер на клавиатуре — запоминаем, что фото пойдёт в этот заказ
    const pick = (text.match(/^(?:№|#)?\s*(\d{3,7})$/) || [])[1];
    if (pick) {
      let ord = null;
      try { ord = app.findFirstRecordByFilter("orders", "number = {:n}", { n: +pick }); } catch (_) {}
      if (!ord) return shop.tg(token, "sendMessage", { chat_id: chat, text: `Заказа №${pick} не нашёл.`, reply_markup: shop.floristKeyboard(app) });
      setPending(ord.id);
      return shop.tg(token, "sendMessage", { chat_id: chat,
        text: `${shop.floristText(ord)}\n\n📷 Пришлите фото этого букета — оно уйдёт клиенту.` });
    }
    // Любое другое сообщение — показываем клавиатуру с номерами. Одним сообщением,
    // а не пачкой карточек: пачка шла долго и выглядела как задвоение.
    const since2 = new Date(Date.now() - 2 * 864e5).toISOString().replace("T", " ").slice(0, 19);
    const live = app.findRecordsByFilter("orders",
      `status != "done" && status != "cancelled" && photo_file_id = "" && created > {:since}`,
      "number", 12, 0, { since: since2 });
    return shop.tg(token, "sendMessage", { chat_id: chat,
      text: live.length
        ? `Ждут фото — ${live.length}:\n\n${live.map((o) => shop.floristText(o)).join("\n\n")}\n\nНажмите номер внизу и пришлите фото.`
        : "Сейчас всё отснято. Как появится новый заказ — пришлю сюда.",
      reply_markup: shop.floristKeyboard(app) });
  }

  if (admins.indexOf(String(msg.from.id)) < 0) {
    // Ни одно сообщение не пропадает молча. Раньше бот игнорировал посторонних,
    // и фото букетов от флориста, которого ещё не завели, уходили в никуда —
    // так по заказу №3026 клиент остался без фото, а никто об этом не узнал.
    const uid = String(msg.from.id);
    const who = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ")
      + (msg.from.username ? ` (@${msg.from.username})` : "");
    // просьбу о доступе шлём владельцу не чаще раза в 10 минут на человека
    let ask = true;
    try {
      const row = new DynamicModel({ value: "" });
      app.db().newQuery("SELECT value FROM watchdog_state WHERE key = {:k}").bind({ k: "access:" + uid }).one(row);
      if (String(row.value || "") > new Date(Date.now() - 10 * 60000).toISOString()) ask = false;
    } catch (_) {}
    if (ask) {
      try {
        app.db().newQuery(`INSERT INTO watchdog_state (key, value, at) VALUES ({:k}, {:v}, {:v})
          ON CONFLICT(key) DO UPDATE SET value = {:v}, at = {:v}`)
          .bind({ k: "access:" + uid, v: new Date().toISOString() }).execute();
      } catch (_) {}
      admins.forEach((adm) => shop.tg(token, "sendMessage", { chat_id: adm,
        text: `👤 ${who || "Кто-то"} пишет в бот, но доступа у него нет.${msg.photo ? "\n\n⚠️ Он прислал фото — оно не ушло клиенту." : ""}\nНомер: ${uid}\n\nДоступ не выдаётся сам: пока вы не нажмёте кнопку, человек не видит ничего. Если не узнаёте его — «Отказать».`,
        reply_markup: { inline_keyboard: [
          [{ text: "🔔 Только уведомления", callback_data: `gr:${uid}:w` }],
          [{ text: "📷 Только фото букетов", callback_data: `gr:${uid}:f` }],
          [{ text: "🛠 Полное управление", callback_data: `gr:${uid}:a?` }],
          [{ text: "Отказать", callback_data: `gr:${uid}:n` }],
        ] } }));
    }
    shop.tg(token, "sendMessage", { chat_id: chat, text: msg.photo
      ? "Фото не отправлено: у вас пока нет доступа к этому боту. Я запросил его у владельца — как откроют, пришлите фото ещё раз."
      : "Здравствуйте! Доступа к этому боту у вас пока нет — я запросил его у владельца." });
    return;
  }
  // ответ в чат на сайте: реплай на сообщение с меткой [chat:<id>]
  const chatId = msg.reply_to_message && (String(msg.reply_to_message.text || "").match(/\[chat:([\w]+)\]/) || [])[1];
  if (chatId && text) {
    let c;
    try { c = app.findRecordById("chats", chatId); } catch (_) { return shop.tg(token, "sendMessage", { chat_id: chat, text: "Этот диалог уже удалён." }); }
    const m = new Record(app.findCollectionByNameOrId("chat_messages"));
    m.set("chat", c.id); m.set("side", "shop"); m.set("text", text.slice(0, 2000));
    m.set("author", String(msg.from.first_name || "").slice(0, 120));
    app.save(m);
    c.set("last_text", text.slice(0, 300));
    c.set("last_at", new Date().toISOString());
    c.set("answered", true);
    c.set("unread", 0);
    app.save(c);
    let sent = { ok: true };
    try { sent = require(`${__hooks}/lib/chat.js`).deliver(app, c, text); } catch (_) {}
    const where = c.get("last_from") === "tg" ? "в Телеграм" : c.get("last_from") === "max" ? "в MAX" : "в чат на сайте";
    return shop.tg(token, "sendMessage", { chat_id: chat, text: sent.ok ? `Ответ отправлен ${where}.` : `Записал, но доставить не вышло: ${sent.error}` });
  }

  // фото готового букета для клиента
  const ordId = msg.reply_to_message && orderFromReply(msg.reply_to_message);
  if (ordId) {
    if (!msg.photo || !msg.photo.length) return shop.tg(token, "sendMessage", { chat_id: chat, text: "Пришлите именно фотографию в ответ на то сообщение." });
    let ord;
    try { ord = app.findRecordById("orders", ordId); } catch (_) { return shop.tg(token, "sendMessage", { chat_id: chat, text: "Заказ не найден." }); }
    return sendBouquet(app, s, chat, ord, msg.photo[msg.photo.length - 1].file_id, false, msg.from);
  }

  // ответ на вопрос бота: новая цена, название или фото
  const replyId = msg.reply_to_message && idFromReply(msg.reply_to_message);
  if (replyId) {
    let p;
    try { p = app.findRecordById("products", replyId); } catch (_) { return shop.tg(token, "sendMessage", { chat_id: chat, text: "Этот товар уже удалён." }); }
    const what = String(msg.reply_to_message.text || "");
    if (msg.photo && msg.photo.length) {
      const file = photoFile(token, msg);
      if (!file) return shop.tg(token, "sendMessage", { chat_id: chat, text: "Не получилось скачать фото. Попробуйте ещё раз." });
      p.set("photo", [file]);
    } else if (what.indexOf("Новая цена") === 0) {
      const err = applyPrice(app, p, text);
      if (err) return shop.tg(token, "sendMessage", { chat_id: chat, text: err });
    } else if (what.indexOf("Новое название") === 0) {
      if (text.length < 2) return shop.tg(token, "sendMessage", { chat_id: chat, text: "Слишком короткое название." });
      p.set("name", text.slice(0, 120));
    } else if (what.indexOf("Пришлите новое фото") === 0) {
      return shop.tg(token, "sendMessage", { chat_id: chat, text: "Пришлите именно фотографию в ответ на то сообщение." });
    }
    app.save(p);
    const card = productCard(app, s, p);
    return shop.tg(token, "sendMessage", { chat_id: chat, text: "Сохранено.\n\n" + card.text, reply_markup: card.markup });
  }

  if (msg.photo && msg.photo.length) {
    // Подпись — только номер заказа: фото уходит клиенту, карточку искать не нужно.
    // Строго «3026» или «№3026», чтобы не спутать с подписью нового товара.
    const photoRef = /^(?:№|#)?\s*[vg]?\s*\d{3,7}(?:\s*(?:vaza|[2-9]\d*buk))*\s*$/i.test(String(msg.caption||"").trim()) ? photoOrderRef(msg.caption) : null;
      const num = photoRef && photoRef.text;
    if (num) {
      let ord = null;
      ord = findPhotoOrder(app, photoRef);
      if (!ord) return shop.tg(token, "sendMessage", { chat_id: chat, text: `Заказа №${num} не нашёл. Проверьте номер.` });
      return sendBouquet(app, s, chat, ord, msg.photo[msg.photo.length - 1].file_id, false, msg.from);
    }
    return addProduct(app, s, chat, msg);
  }
  if (text === "/start" || text === "Меню") return shop.tg(token, "sendMessage", { chat_id: chat, text: "Готово! Меню внизу. Чтобы добавить товар, пришлите фото с подписью.", reply_markup: menu(s.get("accepting")) });
  if (text === "Помощь" || text === "/help" || text === "Добавить товар") return shop.tg(token, "sendMessage", { chat_id: chat, text: HELP, reply_markup: menu(s.get("accepting")) });
  if (text === "Нагрузка" || text === "/load") {
    return shop.tg(token, "sendMessage", { chat_id: chat,
      text: `${loadLine(s)}\n\nПрибавка идёт ко всем заказам: сайт сам сдвинет ближайшие интервалы доставки вперёд.`,
      reply_markup: loadKeys });
  }
  if (text === "Стоп заказов" || text === "Включить заказы" || text === "/stop" || text === "/go") {
    const on = text === "Включить заказы" || text === "/go";
    s.set("accepting", on);
    app.save(s);
    return shop.tg(token, "sendMessage", { chat_id: chat,
      text: on ? "Сайт снова принимает заказы ✅" : "Приём заказов на сайте выключен ⛔️\nТовары остаются видны, но оформить заказ нельзя.",
      reply_markup: menu(on) });
  }
  if (text === "Товары" || text === "/products") return sendList(app, s, chat, 0, "");
  if (text === "Заказы" || text === "/orders") {
    const orders = app.findRecordsByFilter("orders", "status != 'done' && status != 'cancelled'", "-created", 10, 0);
    if (!orders.length) return shop.tg(token, "sendMessage", { chat_id: chat, text: "Активных заказов нет." });
    orders.reverse().forEach((o) => shop.tg(token, "sendMessage", { chat_id: chat, text: shop.orderText(o), reply_markup: shop.orderKeyboard(o) }));
    return;
  }
  if (text && text[0] !== "/") return sendList(app, s, chat, 0, text.slice(0, 60));
}

// Сообщения забирает задание tg-poll (сервер сам опрашивает Телеграм), webhook не используется.
function setup(app, s) {
  // имя бота нужно сайту для ссылки подписки
  const token = s.get("tg_token");
  if (!token) return { ok: false, error: "Укажите ключ бота." };
  shop.tg(token, "deleteWebhook", { drop_pending_updates: false });
  const me = shop.tg(token, "getMe", {});
  if (me && me.ok && me.result && me.result.username) { s.set("tg_bot", me.result.username); app.save(s); }
  shop.tg(token, "setMyCommands", { commands: [
    { command: "start", description: "Меню" }, { command: "products", description: "Товары" },
    { command: "orders", description: "Заказы" }, { command: "help", description: "Как добавить товар" }] });
  return { ok: true };
}

module.exports = { handle, handleClient, setup };
