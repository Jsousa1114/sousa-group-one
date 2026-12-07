"use strict";
const PDFDocument = require("pdfkit");
const { SwissQRBill } = require("swissqrbill/pdf");
const D = require("./domain");
const fs = require("node:fs");
const path = require("node:path");
// The logo of a company on the PDFs and e-mails. SGO_LOGO_DIR replaces the folder of the logos
// (the trial spaces use neutral ones): a company without its own file there gets « default.png ».
function logoPath(id, sub = "") {
  if (!process.env.SGO_LOGO_DIR) return path.join(__dirname, "assets/logos", sub, id + ".png");
  const dir = path.resolve(process.env.SGO_LOGO_DIR),
    file = path.join(dir, sub, id + ".png");
  return fs.existsSync(file) ? file : path.join(dir, "default.png");
}
const labels = {
  fr: [
    "DEVIS",
    "FACTURE",
    "BROUILLON — NON ÉMIS",
    "Date",
    "Valable jusqu’au",
    "Échéance",
    "Description",
    "Quantité",
    "Prix HT",
    "Remise",
    "TVA",
    "Net HT",
    "Total TTC",
    "Payé",
    "Solde",
    "Conditions",
    "Date et signature",
    "Devis d’origine",
  ],
  de: [
    "ANGEBOT",
    "RECHNUNG",
    "ENTWURF — NICHT AUSGESTELLT",
    "Datum",
    "Gültig bis",
    "Fällig am",
    "Beschreibung",
    "Menge",
    "Nettopreis",
    "Rabatt",
    "MWST",
    "Netto",
    "Gesamtbetrag",
    "Bezahlt",
    "Restbetrag",
    "Bedingungen",
    "Datum und Unterschrift",
    "Ursprüngliches Angebot",
  ],
  it: [
    "PREVENTIVO",
    "FATTURA",
    "BOZZA — NON EMESSA",
    "Data",
    "Valido fino al",
    "Scadenza",
    "Descrizione",
    "Quantità",
    "Prezzo netto",
    "Sconto",
    "IVA",
    "Netto",
    "Totale",
    "Pagato",
    "Saldo",
    "Condizioni",
    "Data e firma",
    "Preventivo originale",
  ],
  en: [
    "QUOTE",
    "INVOICE",
    "DRAFT — NOT ISSUED",
    "Date",
    "Valid until",
    "Due date",
    "Description",
    "Quantity",
    "Net price",
    "Discount",
    "VAT",
    "Net",
    "Total",
    "Paid",
    "Balance",
    "Terms",
    "Date and signature",
    "Original quote",
  ],
};
// Plain-French explanations for the QR-bill validation errors a user can actually cause.
const QR_ERROR_MESSAGES = {
  ACCOUNT_IS_QR_IBAN_BUT_REFERENCE_IS_MISSING:
    "L’IBAN enregistré est un QR-IBAN : chaque facture doit alors porter une référence QR de 27 chiffres. Indiquez-la dans « Référence de paiement », ou enregistrez l’IBAN classique du compte dans les paramètres de facturation.",
  ACCOUNT_IS_QR_IBAN_BUT_REFERENCE_IS_REGULAR:
    "L’IBAN enregistré est un QR-IBAN : il exige une référence QR de 27 chiffres, pas une référence RF. Corrigez la référence de paiement, ou enregistrez l’IBAN classique du compte dans les paramètres de facturation.",
  ACCOUNT_IS_REGULAR_IBAN_BUT_REFERENCE_IS_QR:
    "Une référence QR de 27 chiffres n’est utilisable qu’avec un QR-IBAN. Utilisez une référence RF, ou laissez la référence de paiement vide.",
  QR_REFERENCE_IS_INVALID:
    "La référence QR est invalide : son chiffre de contrôle ne correspond pas. Vérifiez les 27 chiffres.",
  QR_REFERENCE_LENGTH_IS_INVALID: "La référence QR doit compter exactement 27 chiffres.",
  REGULAR_REFERENCE_LENGTH_IS_INVALID: "La référence de paiement est trop longue : 25 caractères au maximum.",
  CREDITOR_ACCOUNT_IS_INVALID: "L’IBAN de l’entreprise est invalide. Vérifiez-le dans les paramètres de facturation.",
  ACCOUNT_LENGTH_IS_INVALID: "L’IBAN de l’entreprise est invalide. Vérifiez-le dans les paramètres de facturation.",
  CREDITOR_ACCOUNT_COUNTRY_IS_INVALID:
    "Seuls les IBAN suisses (CH) et liechtensteinois (LI) sont acceptés sur une QR-facture.",
};
function qrErrorMessage(e) {
  return QR_ERROR_MESSAGES[e?.code] || "QR non généré : " + (e?.message || "données invalides.");
}
function qrData(r, issuer, customer, kind = "invoices") {
  const billing = issuer.billing || {};
  const quote = kind === "quotes";
  if (quote) {
    // A quote's slip asks for its deposit only (the rest comes with the invoice).
    if (r.status === "Brouillon") D.fail("Le bulletin QR de l’acompte est ajouté une fois le devis émis.");
    if (!(Number(r.depositPercent) > 0)) D.fail("Ce devis ne demande pas d’acompte : pas de bulletin QR. La facture portera le bulletin QR.");
    if (r.invoiceId) D.fail("Ce devis est facturé : le bulletin QR est sur la facture.");
    if (!["Émise", "Accepté"].includes(r.status)) D.fail("Ce devis n’est plus valable : pas de bulletin QR.");
    if (!(D.quoteDepositDue(r) > 0)) D.fail("L’acompte de ce devis est déjà reçu.");
  } else {
    if (r.status === "Brouillon") D.fail("Le bulletin QR est ajouté une fois la facture émise.");
    if (!r.due || r.amount <= (r.paid || 0)) D.fail("Cette facture est entièrement payée : plus de bulletin QR à payer.");
  }
  // The company's address is required on the slip; the client's is not (the box is left empty
  // for the payer to fill in when the client's address is incomplete).
  const missing = [["street", "la rue"], ["zip", "le code postal"], ["city", "la ville"]].filter(([k]) => !String(billing[k] || "").trim()).map(([, label]) => label);
  if (missing.length)
    D.fail(`Le bulletin QR a besoin de l’adresse de votre entreprise : indiquez ${missing.join(", ")} dans Factures → Paramètres de facturation.`);
  if (!billing.iban) D.fail("Le bulletin QR a besoin de l’IBAN de votre entreprise : indiquez-le dans Factures → Paramètres de facturation.");
  const cut = (v, n) => String(v ?? "").trim().slice(0, n) || undefined;
  const address = (a, name) => ({
    name: cut(name, 70),
    address: cut(a.street, 70),
    buildingNumber: cut(a.buildingNumber, 16),
    zip: cut(a.zip, 16),
    city: cut(a.city, 35),
    country: String(a.country || "CH").trim().toUpperCase().slice(0, 2),
  });
  const debtorKnown = customer && [customer.name, customer.street, customer.zip, customer.city].every((v) => String(v || "").trim());
  return {
    currency: "CHF",
    amount: quote ? D.quoteDepositDue(r) : require("./finance").paymentSummary(r).requested,
    creditor: { ...address(billing, issuer.name), account: D.cleanIban(billing.iban) },
    ...(debtorKnown ? { debtor: address(customer, customer.name) } : {}),
    message: quote ? `Acompte ${Number(r.depositPercent)} % - Devis ${r.id}`.slice(0, 140) : r.id,
    // The reference entered, or the one a QR-IBAN requires (made from the document's number).
    ...(quote
      ? D.quoteReferenceFor(r, issuer) ? { reference: D.quoteReferenceFor(r, issuer) } : {}
      : D.paymentReferenceFor(r, issuer) ? { reference: D.paymentReferenceFor(r, issuer) } : {}),
  };
}
// A payment reminder (1st, 2nd, last): its heading and the text above the invoice, by language.
const REMINDERS = {
  fr: {
    titles: ["1er RAPPEL", "2e RAPPEL", "DERNIER RAPPEL"],
    text: (v, level) =>
      `Sauf erreur de notre part, notre facture ${v.id} du ${v.date}, échue le ${v.due}, présente encore un solde de CHF ${v.rest}. ` +
      (level < 3
        ? "Nous vous remercions de bien vouloir le régler dans les 10 jours au moyen du bulletin QR joint. Si votre paiement a croisé ce rappel, merci de ne pas en tenir compte."
        : "Malgré nos rappels, ce montant reste impayé. Nous vous prions de le régler dans les 10 jours au moyen du bulletin QR joint ; à défaut, nous serons contraints d’engager une procédure de recouvrement."),
  },
  de: {
    titles: ["ZAHLUNGSERINNERUNG", "2. MAHNUNG", "LETZTE MAHNUNG"],
    text: (v, level) =>
      `Unsere Rechnung ${v.id} vom ${v.date}, fällig am ${v.due}, weist noch einen offenen Betrag von CHF ${v.rest} auf. ` +
      (level < 3
        ? "Wir bitten Sie, diesen innert 10 Tagen mit dem beiliegenden QR-Einzahlungsschein zu begleichen. Sollte sich Ihre Zahlung mit diesem Schreiben gekreuzt haben, betrachten Sie es bitte als gegenstandslos."
        : "Trotz unserer Erinnerungen ist dieser Betrag noch offen. Wir bitten Sie, ihn innert 10 Tagen mit dem beiliegenden QR-Einzahlungsschein zu begleichen; andernfalls sehen wir uns gezwungen, die Betreibung einzuleiten."),
  },
  it: {
    titles: ["1° SOLLECITO", "2° SOLLECITO", "ULTIMO SOLLECITO"],
    text: (v, level) =>
      `Salvo errore, la nostra fattura ${v.id} del ${v.date}, scaduta il ${v.due}, presenta ancora un saldo di CHF ${v.rest}. ` +
      (level < 3
        ? "Vi preghiamo di saldarla entro 10 giorni con la polizza di versamento QR allegata. Se il pagamento è già stato effettuato, non tenete conto di questo sollecito."
        : "Nonostante i nostri solleciti, l’importo resta aperto. Vi preghiamo di saldarlo entro 10 giorni con la polizza QR allegata; in caso contrario saremo costretti ad avviare una procedura di incasso."),
  },
  en: {
    titles: ["PAYMENT REMINDER", "SECOND REMINDER", "FINAL REMINDER"],
    text: (v, level) =>
      `According to our records, our invoice ${v.id} of ${v.date}, due on ${v.due}, still shows a balance of CHF ${v.rest}. ` +
      (level < 3
        ? "Please settle it within 10 days using the enclosed QR payment slip. If your payment has crossed this reminder, please disregard it."
        : "Despite our reminders, this amount remains unpaid. Please settle it within 10 days using the enclosed QR payment slip; otherwise we will have to start debt collection proceedings."),
  },
};
async function renderPDF(r, kind, issuer, customer, includeQR = false, options = {}) {
  const reminder = kind === "invoices" && [1, 2, 3].includes(Number(options.reminder)) ? Number(options.reminder) : 0;
  const reminderText = REMINDERS[r.language] || REMINDERS.fr;
  const t = labels[r.language] || labels.fr,
    quote = kind === "quotes";
  const extra = {
    fr: [
      "Non compris / options",
      "Acompte",
      "Montant de l’acompte",
      "Acompte restant",
      "Montant à payer",
      "Page",
      "de",
      "Qté",
      "Total",
      "Objet",
    ],
    de: [
      "Nicht enthalten / Optionen",
      "Anzahlung",
      "Anzahlungsbetrag",
      "Offene Anzahlung",
      "Zahlbetrag",
      "Seite",
      "von",
      "Menge",
      "Gesamt",
      "Betreff",
    ],
    it: [
      "Non incluso / opzioni",
      "Acconto",
      "Importo acconto",
      "Acconto residuo",
      "Importo da pagare",
      "Pagina",
      "di",
      "Qtà",
      "Totale",
      "Oggetto",
    ],
    en: [
      "Not included / options",
      "Deposit",
      "Deposit amount",
      "Remaining deposit",
      "Amount payable",
      "Page",
      "of",
      "Qty",
      "Total",
      "Subject",
    ],
  }[r.language] || [
    "Non compris / options",
    "Acompte",
    "Montant de l’acompte",
    "Acompte restant",
    "Montant à payer",
    "Page",
    "de",
    "Qté",
    "Total",
    "Objet",
  ];
  const payment = require("./finance").paymentSummary(r);
  let qr;
  if (includeQR) {
    const data = qrData(r, issuer, customer, kind);
    try {
      qr = new SwissQRBill(data, {
        fontName: "Liberation Sans",
        language: (r.language || "fr").toUpperCase(),
      });
    } catch (e) {
      D.fail(qrErrorMessage(e));
    }
  }
  const pdf = new PDFDocument({
    size: "A4",
    margins: { top: 40, left: 40, right: 40, bottom: 30 },
    bufferPages: true,
    info: { Title: r.id, Author: issuer.name },
  });
  const path = require("node:path");
  pdf.registerFont(
    "Liberation Sans",
    path.join(__dirname, "assets/fonts/LiberationSans-Regular.ttf"),
  );
  pdf.registerFont(
    "Liberation Sans-Bold",
    path.join(__dirname, "assets/fonts/LiberationSans-Bold.ttf"),
  );
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    pdf.on("data", (c) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  const regular = "Liberation Sans",
    bold = "Liberation Sans-Bold";
  const left = 40,
    right = 555,
    bottom = 775;
  const accent =
    {
      home: "#147D64",
      electricite: "#C2631C",
      tech: "#2476A2",
      moving: "#B83E46",
      solar: "#9C7516",
      events: "#7656A4",
    }[require("./finance").companyBrand(r.company, issuer)] || "#525D68";
  const ink = "#202A31",
    muted = "#64717A",
    pale = "#F3F6F7";
  let y = 40;
  const money = (n) =>
    Number(n || 0)
      .toFixed(2)
      .replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  const date = (v) => (v ? v.split("-").reverse().join(".") : "");
  function font(size = 10.5, heavy = false) {
    pdf
      .font(heavy ? bold : regular)
      .fontSize(size)
      .fillColor(ink);
  }
  function wrap(value, width, size = 10.5, heavy = false) {
    font(size, heavy);
    const out = [];
    for (const paragraph of String(value || "")
      .replace(/\r/g, "")
      .split("\n")) {
      let current = "";
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const candidate = current ? current + " " + word : word;
        if (pdf.widthOfString(candidate) <= width) {
          current = candidate;
          continue;
        }
        if (current) out.push(current);
        current = "";
        for (const char of word) {
          if (current && pdf.widthOfString(current + char) > width) {
            out.push(current);
            current = "";
          }
          current += char;
        }
      }
      out.push(current);
    }
    return out;
  }
  function draw(
    value,
    x,
    yy,
    width,
    size = 10.5,
    heavy = false,
    align = "left",
    color = ink,
  ) {
    font(size, heavy);
    pdf.fillColor(color);
    pdf.text(String(value || ""), x, yy, { width, align, lineBreak: false });
  }
  function newPage(table = false) {
    pdf.addPage();
    pdf.save().rect(40, 28, 515, 2).fill(accent).restore();
    draw(r.id, 40, 40, 240, 8.5, false, "left", muted);
    draw(t[quote ? 0 : 1], 315, 40, 240, 8.5, true, "right", muted);
    y = 68;
    if (table) tableHeader();
  }
  function ensure(height, table = false) {
    if (y + height > bottom) newPage(table);
  }
  function paragraph(
    value,
    { width = 515, size = 10.5, heavy = false, gap = 12 } = {},
  ) {
    if (!value) return;
    for (const line of wrap(value, width, size, heavy)) {
      ensure(16);
      draw(line, left, y, width, size, heavy);
      y += 16;
    }
    y += gap;
  }
  function section(title, value) {
    if (!value) return;
    ensure(48);
    pdf.save().rect(30, y, 3, 13).fill(accent).restore();
    paragraph(title, { size: 11, heavy: true, gap: 4 });
    paragraph(value, { gap: 20 });
  }
  function tableHeader() {
    pdf
      .save()
      .roundedRect(30, y - 9, 535, 32, 4)
      .fill(ink)
      .restore();
    draw(t[6], 40, y, 295, 10, true, "left", "#FFFFFF");
    draw(extra[7], 350, y, 42, 9.5, true, "left", "#FFFFFF");
    draw(
      r.tax > 0 ? t[8] : r.language === "fr" ? "Prix" : t[8],
      404,
      y,
      65,
      10,
      true,
      "left",
      "#FFFFFF",
    );
    draw(extra[8], 482, y, 73, 10, true, "right", "#FFFFFF");
    y += 36;
  }
  function rule(x = 40) {
    pdf
      .save()
      .strokeColor("#E0E6E9")
      .lineWidth(0.5)
      .moveTo(x, y)
      .lineTo(right, y)
      .stroke()
      .restore();
  }
  const logoId = require("./finance").companyBrand(r.company, issuer);
  const logo = logoPath(logoId);
  pdf
    .save()
    .rect(0, 0, 595.28, 118)
    .fill("#151D23")
    .rect(0, 118, 595.28, 4)
    .fill(accent)
    .restore();
  pdf.image(logo, 40, 4, {
    fit: [110, 110],
    align: "center",
    valign: "center",
  });
  if (reminder) draw(reminderText.titles[reminder - 1], 220, 38, 335, 21, true, "right", "#FFFFFF");
  else draw(t[quote ? 0 : 1], 300, 35, 255, 25, true, "right", "#FFFFFF");
  draw(Number(r.version) > 1 ? `${r.id} · version ${r.version}` : r.id, 280, 70, 275, 10, false, "right", "#CFD8DE");
  if (r.status === "Brouillon")
    draw(t[2], 270, 93, 285, 8, true, "right", "#F2CC80");
  const billing = issuer.billing || {};
  const issuerLines = [
    issuer.name,
    [billing.street, billing.buildingNumber].filter(Boolean).join(" "),
    [billing.zip, billing.city].filter(Boolean).join(" "),
    billing.country === "CH" ? "" : billing.country,
    billing.vatNumber,
    [billing.phone, billing.email].filter(Boolean).join(" · "),
    String(billing.website || "").replace(/^https?:\/\//, ""),
  ].filter(Boolean);
  let sy = 151;
  issuerLines.forEach((v, i) => {
    for (const line of wrap(v, 250, 10.5, i === 0)) {
      draw(line, 40, sy, 250, 10.5, i === 0);
      sy += 15;
    }
  });
  let cy = 151;
  const customerLines = [
    customer.name,
    [customer.street, customer.buildingNumber].filter(Boolean).join(" "),
    [customer.zip, customer.city].filter(Boolean).join(" "),
    customer.country === "CH" ? "" : customer.country,
  ].filter(Boolean);
  const customerHeight = customerLines.reduce(
    (sum, v, i) => sum + wrap(v, 197, 10.5, i === 0).length * 15,
    0,
  );
  pdf
    .save()
    .roundedRect(323, 137, 242, customerHeight + 30, 5)
    .fill(pale)
    .restore();
  customerLines.forEach((v, i) => {
    for (const line of wrap(v, 197, 10.5, i === 0)) {
      draw(line, 338, cy, 197, 10.5, i === 0);
      cy += 15;
    }
  });
  y = Math.max(sy, cy) + 30;
  for (const [key, value] of [
    [t[quote ? 0 : 1] + " N°", r.id],
    [t[3], date(r.date)],
    [t[quote ? 4 : 5], date(r.valid || r.due)],
    ...(r.quoteId ? [[t[17], r.quoteId]] : []),
    // Where the work is done, when it is not the billing address.
    ...(r.site
      ? [[{ fr: "Lieu d’intervention", de: "Einsatzort", it: "Luogo dell’intervento", en: "Work site" }[r.language || "fr"] || "Lieu d’intervention", r.site]]
      : []),
  ]) {
    const a = wrap(key, 100, 10),
      b = wrap(value, 300, 10.5);
    ensure(Math.max(a.length, b.length) * 16);
    a.forEach((v, i) =>
      draw(v, 40, y + i * 16, 100, 9.5, false, "left", muted),
    );
    b.forEach((v, i) => draw(v, 145, y + i * 16, 300, 10.5));
    y += Math.max(a.length, b.length) * 16 + 3;
  }
  y += 14;
  if (reminder) {
    const rest = Math.max(0, Math.round(((Number(r.amount) || 0) - (Number(r.paid) || 0)) * 100) / 100);
    paragraph(reminderText.text({ id: r.id, date: date(r.date), due: date(r.due), rest: money(rest) }, reminder), { heavy: true, gap: 18 });
  } else if (r.message) paragraph(r.message);
  if (payment.depositPercent)
    paragraph(extra[1] + " : " + payment.depositPercent + " %", { gap: 12 });
  paragraph(extra[9] + " : " + r.title, {
    size: 12,
    heavy: true,
    gap: r.scope ? 6 : 24,
  });
  if (r.scope) paragraph(r.scope, { gap: 24 });
  if (r.workSummary)
    section(
      {
        fr: "Récapitulatif du chantier",
        de: "Projektübersicht",
        it: "Riepilogo del progetto",
        en: "Project summary",
      }[r.language || "fr"] || "Récapitulatif du chantier",
      r.workSummary,
    );
  ensure(65);
  tableHeader();
  for (const l of r.lines || [
    { description: r.title, quantity: 1, unitPrice: r.amount },
  ]) {
    const lines = [
      ...wrap(l.description, 295, 10.5, true).map((v) => ({
        value: v,
        heavy: true,
      })),
      ...(l.details
        ? wrap(l.details, 295).map((v) => ({ value: v, heavy: false }))
        : []),
      ...(l.discount || l.vatRate
        ? wrap(
            (l.discount ? t[9] + " : " + l.discount + " %   " : "") +
              (l.vatRate ? t[10] + " : " + l.vatRate + " %" : ""),
            295,
            9,
          ).map((v) => ({ value: v, size: 9 }))
        : []),
    ];
    const height = lines.length * 15 + 18;
    if (height <= bottom - 80) ensure(height, true);
    let first = true;
    for (const line of lines) {
      ensure(18, true);
      if (first) {
        draw(
          String(l.quantity) + (l.unit && l.unit !== "pcs" ? " " + l.unit : ""),
          350,
          y,
          42,
          9.5,
        );
        draw(money(l.unitPrice), 402, y, 67, 10.5);
        draw(
          money(l.total ?? Math.round(l.quantity * l.unitPrice * 100) / 100),
          482,
          y,
          73,
          10.5,
          false,
          "right",
        );
        first = false;
      }
      draw(
        line.value,
        40,
        y,
        295,
        line.size || 10.5,
        line.heavy,
        "left",
        line.heavy ? ink : muted,
      );
      y += 15;
    }
    y += 3;
    rule();
    y += 12;
  }
  y += 12;
  section(extra[0], r.exclusions);
  section(t[15], r.terms);
  // Keep the monetary summary intact; payment instructions can span pages before it.
  paragraph(r.paymentNote, { gap: 18 });
  const totals = [];
  if (r.discountAmount) totals.push([t[9], money(r.discountAmount)]);
  if (r.tax > 0) {
    totals.push([t[11], money(r.net)]);
    for (const g of r.taxGroups || [])
      if (g.tax) totals.push([t[10] + " " + g.rate + " %", money(g.tax)]);
  }
  totals.push([extra[8] + " (CHF)", money(r.amount)]);
  if (payment.depositPercent)
    totals.push(
      [extra[1], payment.depositPercent + " %"],
      [extra[2], money(payment.depositAmount)],
    );
  if (!quote && r.paid)
    totals.push([t[13], money(r.paid)], [t[14], money(payment.balance)]);
  if (!quote && payment.depositPercent)
    totals.push([
      payment.isDeposit ? extra[3] : extra[4],
      money(payment.requested),
    ]);
  ensure(totals.length * 22 + 30);
  pdf
    .save()
    .roundedRect(332, y, 233, totals.length * 22 + 22, 5)
    .fill(pale)
    .restore();
  y += 12;
  totals.forEach(([key, value], i) => {
    const last = i === totals.length - 1;
    if (last)
      pdf
        .save()
        .rect(332, y - 6, 233, 30)
        .fill(accent)
        .restore();
    draw(key, 344, y, 141, 9.5, last, "left", last ? "#FFFFFF" : ink);
    draw(value, 486, y, 69, 11, last, "right", last ? "#FFFFFF" : ink);
    y += 22;
  });
  if (!qr && billing.iban) {
    y += 12;
    paragraph("IBAN : " + billing.iban, { size: 9 });
  }
  const shownReference = kind === "invoices" ? D.paymentReferenceFor(r, issuer) : qr ? D.quoteReferenceFor(r, issuer) : r.paymentReference;
  if (shownReference) paragraph("Reference : " + shownReference, { size: 9 });
  if (quote && r.signature !== false) {
    ensure(65);
    y += 25;
    paragraph(t[16] + " : __________________________________");
  }
  // Swiss QR-bill standard: the payment part (A6, 105 mm high) sits at the very bottom of an A4 page,
  // on the last invoice page when there is room, otherwise on a page of its own.
  const slipTop = pdf.page.height - 297.64;
  let qrPage = -1;
  if (qr) {
    if (y > slipTop - 50) newPage();
    pdf.fillColor("#000000");
    qr.attachTo(pdf, 0, slipTop);
    const pages = pdf.bufferedPageRange();
    qrPage = pages.start + pages.count - 1;
  }
  const range = pdf.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    const savedBottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    // On the page holding the payment part, the page number sits just above the cut line.
    const onQrPage = range.start + i === qrPage;
    if (!onQrPage)
      pdf
        .save()
        .undash()
        .lineWidth(0.5)
        .strokeColor("#E0E6E9")
        .moveTo(40, 799)
        .lineTo(555, 799)
        .stroke()
        .restore();
    draw(
      extra[5] + " " + (i + 1) + " " + extra[6] + " " + range.count,
      40,
      onQrPage ? slipTop - 22 : 815,
      515,
      9,
      false,
      "center",
    );
    pdf.page.margins.bottom = savedBottom;
  }
  pdf.end();
  return done;
}
module.exports = { renderPDF, qrData, qrErrorMessage, logoPath };
