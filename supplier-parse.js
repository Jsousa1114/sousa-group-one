"use strict";
// Reading the article files the wholesalers give their customers (Excel, CSV, Datanorm 4,
// BMEcat) into one shape: reference, designation, ean, numero_e, unite, prix_chf_ht,
// prix_pour, conditionnement, type_prix, valable_jusquau, image_url, produit_url.
// Runs in the browser (big files never travel whole) and in Node for the tests.
(function (root) {
  const FIELDS = ["reference", "designation", "designation2", "ean", "numero_e", "prix_chf_ht", "prix_pour", "unite", "conditionnement", "type_prix", "date_prix", "valable_jusquau", "image_url", "produit_url"];
  const LABELS = {
    reference: "Référence",
    designation: "Désignation",
    designation2: "Désignation (suite)",
    ean: "EAN / GTIN",
    numero_e: "Numéro E",
    prix_chf_ht: "Prix CHF HT",
    prix_pour: "Prix pour (quantité)",
    unite: "Unité",
    conditionnement: "Conditionnement",
    type_prix: "Type de prix (net / public)",
    date_prix: "Date du prix",
    valable_jusquau: "Valable jusqu’au",
    image_url: "Lien de l’image",
    produit_url: "Lien de l’article",
  };
  // Column names seen in German, French, Italian and English exports, compared without
  // accents, spaces or punctuation.
  const SYNONYMS = {
    reference: ["reference", "ref", "refarticle", "referencearticle", "artikelnummer", "artikelnr", "artnr", "artikel", "artikelno", "lieferantenartikelnummer", "lieferantenartnr", "noarticle", "numeroarticle", "numarticle", "narticle", "articleno", "articlenumber", "articlenr", "itemnumber", "itemno", "sku", "codearticle", "code", "articolo", "numeroarticolo", "supplierpid", "supplieraid", "materialnummer", "matnr"],
    designation: ["designation", "designationarticle", "libelle", "description", "descriptif", "descriptioncourte", "bezeichnung", "artikelbezeichnung", "bezeichnung1", "kurztext", "kurztext1", "beschreibung", "text", "texte", "name", "nom", "produkt", "produit", "produktname", "nomproduit", "descrizione", "denominazione", "articlename", "descriptionshort"],
    designation2: ["kurztext2", "bezeichnung2", "designation2", "zusatz", "zusatztext", "complement", "texte2", "libelle2"],
    ean: ["ean", "gtin", "eancode", "ean13", "gtin13", "eannummer", "eannr", "barcode", "codebarre", "codebarres", "codeean", "internationalpid"],
    numero_e: ["enr", "enummer", "enumero", "numeroe", "eno", "noe", "elektronummer", "enummerch", "numeroeldas", "eldasnummer", "eldasnr", "eldas", "nre"],
    prix_chf_ht: ["prixnet", "nettopreis", "netto", "ihrpreis", "ihrnettopreis", "prixnetchf", "nettopreischf", "netprice", "prix", "prixunitaire", "prixht", "prixchf", "prixchfht", "preis", "preischf", "price", "unitprice", "einzelpreis", "prezzo", "prezzonetto", "bruttopreis", "listenpreis", "prixbrut", "prixpublic", "prixcatalogue", "katalogpreis", "vkpreis", "prixdevente", "priceamount"],
    prix_pour: ["prixpour", "preiseinheit", "pe", "priceunit", "pricequantity", "preisbasis", "pour", "unitedeprix", "par", "per", "quantiteprix", "prezzoper"],
    unite: ["unite", "mengeneinheit", "me", "einheit", "unit", "uom", "ue", "uniteventee", "unitedemesure", "orderunit", "unita", "verkaufseinheit"],
    conditionnement: ["conditionnement", "vpe", "verpackungseinheit", "verpackungsmenge", "verpackung", "colisage", "packaging", "pack", "emballage", "gebinde", "nocuperou", "quantiteparcolis", "minimumcommande", "mindestmenge"],
    type_prix: ["typeprix", "pricetype", "preistyp", "preisart", "typedeprix"],
    date_prix: ["dateprix", "preisdatum", "pricedate", "datedeprix", "gultigab", "gueltigab", "validfrom"],
    valable_jusquau: ["valablejusqua", "valablejusquau", "gultigbis", "gueltigbis", "validuntil", "validto", "dateexpiration", "validoal"],
    image_url: ["image", "imageurl", "bild", "bildurl", "photo", "lienimage", "picture"],
    produit_url: ["url", "lien", "link", "produkturl", "produiturl", "lienarticle", "productlink", "productpage", "deeplink"],
  };
  const key = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");

  // ---- Text: UTF-8, else Windows-1252 or the old DOS code page (CP850) of Datanorm files ----
  const CP850 =
    "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ";
  function decodeCp850(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 65536) {
      let part = "";
      for (const b of bytes.subarray(i, i + 65536)) part += b < 128 ? String.fromCharCode(b) : CP850[b - 128];
      out += part;
    }
    return out;
  }
  // Letters really used in product texts (German, French, Italian), and signs like ² or °.
  const PLAUSIBLE = new Set("äöüÄÖÜßéèêëàâçîïôûùÉÈÊÀÂÇÎÔÛœ²³°µ±×½¼¾".split(""));
  function plausibility(text) {
    let good = 0,
      bad = 0;
    for (const ch of text) if (ch.charCodeAt(0) > 127) PLAUSIBLE.has(ch) ? good++ : bad++;
    return good - bad;
  }
  function decode(bytes) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
    } catch {}
    // Windows-1252 (Excel « CSV ») or the DOS code page of Datanorm files: the one whose
    // accented characters look like real words.
    const sample = bytes.subarray(0, 400000);
    const ansi = new TextDecoder("windows-1252").decode(sample);
    return plausibility(decodeCp850(sample)) > plausibility(ansi) ? decodeCp850(bytes) : new TextDecoder("windows-1252").decode(bytes);
  }

  // ---- Numbers written the Swiss, German or French way: 1'234.50 · 1.234,50 · 1 234,50 ----
  function number(v) {
    let s = String(v ?? "").trim().replace(/[\s'’ ]|CHF|Fr\.?|SFr\.?/gi, "");
    if (!s) return NaN;
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
    else if (/^-?\d+,\d+$/.test(s)) s = s.replace(",", ".");
    else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }
  function isoDate(v) {
    const s = String(v ?? "").trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
    if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return "";
  }

  // ---- CSV / text tables ----
  function splitTable(text) {
    const first = text.split(/\r?\n/, 1)[0] || "";
    const counts = [";", "\t", ",", "|"].map((c) => [c, first.split(c).length - 1]);
    const sep = counts.sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [],
      field = "",
      quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') {
          field += '"';
          i++;
        } else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"' && !field.trim()) {
        quoted = true;
        field = "";
      } else if (c === sep) {
        row.push(field);
        field = "";
      } else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field);
        field = "";
        if (row.some((x) => String(x).trim())) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some((x) => String(x).trim())) rows.push(row);
    return rows;
  }
  // The header row: the first of the first ten rows that names at least two known columns.
  function findHeader(rows) {
    let best = { index: -1, hits: 0 };
    rows.slice(0, 10).forEach((r, index) => {
      const hits = r.filter((c) => Object.values(SYNONYMS).some((list) => list.includes(key(c)))).length;
      if (hits > best.hits) best = { index, hits };
    });
    return best.hits >= 2 ? best.index : -1;
  }
  // Which column holds which field. Net prices are preferred to list prices.
  function guessMapping(header) {
    const keys = header.map(key);
    const mapping = {};
    const taken = (i) => Object.values(mapping).includes(i);
    const known = (k) => Object.values(SYNONYMS).some((list) => list.includes(k));
    // Exact names first, then names that start like a known one (« Nettopreis CHF »).
    for (const field of FIELDS)
      for (const name of SYNONYMS[field]) {
        const found = keys.findIndex((k, i) => k === name && !taken(i));
        if (found >= 0) {
          mapping[field] = found;
          break;
        }
      }
    for (const field of FIELDS) {
      if (mapping[field] !== undefined) continue;
      const found = keys.findIndex((k, i) => k && !taken(i) && !known(k) && SYNONYMS[field].some((name) => name.length >= 4 && k.startsWith(name)));
      if (found >= 0) mapping[field] = found;
    }
    const priceKey = mapping.prix_chf_ht === undefined ? "" : keys[mapping.prix_chf_ht];
    const listPrice = /brut|liste|public|catalogue|katalog|vk|vente/.test(priceKey);
    return { mapping, priceType: listPrice ? "public" : "net" };
  }
  function fromTable(rows, mapping, priceType = "net") {
    const get = (r, f) => (mapping[f] === undefined || mapping[f] === "" ? "" : String(r[Number(mapping[f])] ?? "").trim());
    return rows.map((r, i) => ({
      line: i + 2,
      reference: get(r, "reference"),
      designation: [get(r, "designation"), get(r, "designation2")].filter(Boolean).join(" "),
      ean: get(r, "ean").replace(/\D/g, ""),
      numero_e: get(r, "numero_e"),
      unite: get(r, "unite"),
      prix_chf_ht: number(get(r, "prix_chf_ht")),
      prix_pour: number(get(r, "prix_pour")),
      conditionnement: number(get(r, "conditionnement")),
      type_prix: mapping.type_prix !== undefined && mapping.type_prix !== "" ? (/pub|brut|list|vk|vente/i.test(get(r, "type_prix")) ? "public" : "net") : priceType,
      date_prix: isoDate(get(r, "date_prix")),
      valable_jusquau: isoDate(get(r, "valable_jusquau")),
      image_url: get(r, "image_url"),
      produit_url: get(r, "produit_url"),
    }));
  }

  // ---- Datanorm 4: A (article), B (EAN, pack), P (prices) records separated by « ; » ----
  const DN_UNIT = { 0: 1, 1: 10, 2: 100, 3: 1000 };
  const cents = (v) => {
    const s = String(v || "").trim();
    if (!/^-?\d+$/.test(s)) return number(s);
    return Number(s) / 100;
  };
  const validGtin = (s) => {
    if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(s)) return false;
    const d = s.split("").map(Number),
      check = d.pop();
    return (10 - (d.reverse().reduce((t, n, k) => t + n * (k % 2 ? 1 : 3), 0) % 10)) % 10 === check;
  };
  function isDatanorm(text) {
    const lines = text.split(/\r?\n/, 40);
    return lines.filter((l) => /^[ABPV](;|\s)/.test(l)).length >= Math.min(3, lines.filter(Boolean).length) && lines.some((l) => /^A;/.test(l));
  }
  function fromDatanorm(texts) {
    const items = new Map();
    const prices = new Map();
    const order = [];
    for (const text of texts)
      for (const raw of text.split(/\r?\n/)) {
        const f = raw.split(";");
        if (f[0] === "A" && f[2]) {
          const ref = f[2].trim();
          if (f[1] === "L") {
            items.delete(ref);
            continue;
          }
          if (!items.has(ref)) order.push(ref);
          const a = items.get(ref) || {};
          Object.assign(a, {
            reference: ref,
            designation: [f[4], f[5]].map((x) => String(x || "").trim()).filter(Boolean).join(" "),
            type_prix: f[6] === "2" ? "net" : "public",
            prix_pour: DN_UNIT[String(f[7]).trim()] || 1,
            unite: String(f[8] || "").trim(),
            prix_chf_ht: cents(f[9]),
          });
          items.set(ref, a);
        } else if (f[0] === "B" && f[2]) {
          const ref = f[2].trim();
          if (!items.has(ref)) {
            items.set(ref, { reference: ref });
            order.push(ref);
          }
          const a = items.get(ref);
          const ean = f.slice(6, 13).map((x) => String(x || "").trim()).find(validGtin);
          if (ean) a.ean = ean;
          const pack = number(f[12]);
          if (pack > 0) a.conditionnement = pack;
        } else if (f[0] === "P" && f[1] === "A") {
          // Up to three articles per line: number, price mark, price, discount mark, 3 discounts.
          for (let i = 2; i + 2 < f.length; i += 9) {
            const ref = String(f[i] || "").trim();
            if (!ref) continue;
            prices.set(ref, { type_prix: f[i + 1] === "2" ? "net" : "public", prix_chf_ht: cents(f[i + 2]) });
          }
        }
      }
    return order
      .filter((ref) => items.has(ref))
      .map((ref, i) => {
        const a = { line: i + 1, ean: "", numero_e: "", conditionnement: NaN, valable_jusquau: "", image_url: "", produit_url: "", ...items.get(ref) };
        // A Swiss E number is sometimes given as the article number itself.
        if (/^\d{9}$/.test(a.reference)) a.numero_e = a.reference;
        if (prices.has(ref)) Object.assign(a, prices.get(ref));
        return a;
      });
  }

  // ---- BMEcat (XML): <PRODUCT> or <ARTICLE> blocks ----
  const xmlText = (s, trim = true) => {
    const out = String(s || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&amp;/g, "&");
    return trim ? out.trim() : out;
  };
  const tag = (block, name) => {
    const m = block.match(new RegExp(`<(?:[a-z]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-z]+:)?${name}>`, "i"));
    return m ? xmlText(m[1]) : "";
  };
  function fromBmecat(text) {
    const out = [];
    const blocks = text.match(/<(PRODUCT|ARTICLE)\b[^>]*>[\s\S]*?<\/\1>/g) || [];
    blocks.forEach((block, i) => {
      const prices = [...block.matchAll(/<(?:PRODUCT|ARTICLE)_PRICE\b([^>]*)>([\s\S]*?)<\/(?:PRODUCT|ARTICLE)_PRICE>/g)].map((m) => ({
        type: (m[1].match(/price_type="([^"]+)"/i) || [])[1] || "",
        amount: number(tag(m[2], "PRICE_AMOUNT")),
      }));
      const rank = (t) => ["net_customer", "net_list", "nrp", "gros_list"].indexOf(t);
      const price = prices.filter((p) => p.amount > 0).sort((a, b) => (rank(a.type) < 0 ? 9 : rank(a.type)) - (rank(b.type) < 0 ? 9 : rank(b.type)))[0];
      const gtin = (block.match(/<INTERNATIONAL_PID[^>]*>([^<]+)</i) || block.match(/<EAN>([^<]+)</i) || [])[1] || "";
      out.push({
        line: i + 1,
        reference: tag(block, "SUPPLIER_PID") || tag(block, "SUPPLIER_AID"),
        designation: tag(block, "DESCRIPTION_SHORT"),
        ean: gtin.replace(/\D/g, ""),
        numero_e: "",
        unite: tag(block, "ORDER_UNIT"),
        prix_chf_ht: price ? price.amount : NaN,
        prix_pour: number(tag(block, "PRICE_QUANTITY")),
        conditionnement: number(tag(block, "NO_CU_PER_OU")),
        type_prix: price && /^net/.test(price.type) ? "net" : "public",
        valable_jusquau: "",
        image_url: "",
        produit_url: "",
      });
    });
    return out;
  }

  // ---- Excel (.xlsx): a zip of XML files, read with the browser's own decompression ----
  async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function unzip(buffer, wanted) {
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    let end = -1;
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66000); i--)
      if (view.getUint32(i, true) === 0x06054b50) {
        end = i;
        break;
      }
    if (end < 0) throw new Error("Fichier Excel illisible.");
    const count = view.getUint16(end + 10, true);
    let p = view.getUint32(end + 16, true);
    const files = {};
    const names = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (view.getUint32(p, true) !== 0x02014b50) break;
      const method = view.getUint16(p + 10, true),
        size = view.getUint32(p + 20, true),
        nameLen = view.getUint16(p + 28, true),
        extraLen = view.getUint16(p + 30, true),
        commentLen = view.getUint16(p + 32, true),
        local = view.getUint32(p + 42, true);
      const name = names.decode(buffer.subarray(p + 46, p + 46 + nameLen));
      if (wanted(name)) {
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = buffer.subarray(start, start + size);
        files[name] = new TextDecoder().decode(method === 8 ? await inflate(data) : data);
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }
  async function fromXlsx(buffer) {
    if (typeof DecompressionStream === "undefined") throw new Error("Ce navigateur ne sait pas lire les fichiers Excel : enregistrez le fichier en CSV.");
    const files = await unzip(buffer, (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(n));
    const shared = [...(files["xl/sharedStrings.xml"] || "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1], false)).join("").trim());
    // The first sheet of the workbook (its file is named in the relations).
    const firstId = ((files["xl/workbook.xml"] || "").match(/<sheet\b[^>]*r:id="([^"]+)"/) || [])[1];
    const target = firstId ? ((files["xl/_rels/workbook.xml.rels"] || "").match(new RegExp(`Id="${firstId}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${firstId}"`)) || []).slice(1).find(Boolean) : "";
    const sheetName = target ? "xl/" + target.replace(/^\/?xl\//, "").replace(/^\//, "") : Object.keys(files).filter((n) => n.includes("worksheets/")).sort()[0];
    const sheet = files[sheetName] || files[Object.keys(files).find((n) => n.includes("worksheets/"))];
    if (!sheet) throw new Error("Aucune feuille trouvée dans le fichier Excel.");
    const col = (ref) => {
      let n = 0;
      for (const ch of ref.replace(/\d/g, "")) n = n * 26 + ch.charCodeAt(0) - 64;
      return n - 1;
    };
    const rows = [];
    for (const m of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const c of m[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1],
          body = c[2] || "";
        const ref = (attrs.match(/\br="([A-Z]+)\d+"/) || [])[1];
        const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || "";
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        const value = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? xmlText((body.match(/<is>([\s\S]*?)<\/is>/) || [])[1]) : xmlText(v ?? "");
        row[ref ? col(ref) : row.length] = value;
      }
      if (row.some((x) => String(x ?? "").trim())) rows.push(Array.from(row, (x) => x ?? ""));
    }
    return rows;
  }

  // ---- One entry point: files in, a table to map or articles out ----
  async function readFiles(files) {
    const list = [...files];
    if (!list.length) throw new Error("Choisissez un fichier.");
    const buffers = await Promise.all(list.map(async (f) => new Uint8Array(await f.arrayBuffer())));
    // Excel
    if (buffers[0][0] === 0x50 && buffers[0][1] === 0x4b) {
      const rows = await fromXlsx(buffers[0]);
      return table("Excel", rows, list[0].name);
    }
    const texts = buffers.map(decode);
    if (/<BMECAT\b/i.test(texts[0].slice(0, 5000))) return { format: "BMEcat", articles: fromBmecat(texts[0]) };
    if (texts.some(isDatanorm)) return { format: "Datanorm", articles: fromDatanorm(texts) };
    return table("CSV", splitTable(texts[0]), list[0].name);
  }
  function table(format, rows, name) {
    if (!rows.length) throw new Error(`« ${name} » est vide.`);
    const index = findHeader(rows);
    const header = index >= 0 ? rows[index].map((x) => String(x).trim()) : rows[0].map((_, i) => `Colonne ${i + 1}`);
    const body = rows.slice(index >= 0 ? index + 1 : 0);
    const guess = guessMapping(header);
    return { format, header, rows: body, mapping: guess.mapping, priceType: guess.priceType, needsMapping: true };
  }

  const api = { FIELDS, LABELS, SYNONYMS, decode, number, isoDate, splitTable, findHeader, guessMapping, fromTable, isDatanorm, fromDatanorm, fromBmecat, fromXlsx, unzip, readFiles, validGtin };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SGOSupplierParse = api;
})(typeof window !== "undefined" ? window : globalThis);
