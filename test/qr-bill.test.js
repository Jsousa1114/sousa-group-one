"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SwissQRBill } = require("swissqrbill/pdf");
const { renderPDF } = require("../finance-pdf");

const A4_HEIGHT = 841.89;
const PAYMENT_PART_HEIGHT = 297.64; // 105 mm
const billing = (iban) => ({ street: "Avenue de la Gare", buildingNumber: "12", zip: "1003", city: "Lausanne", country: "CH", iban });
const issuer = (iban) => ({ name: "Sousa Home Service", billing: billing(iban) });
const customer = { name: "Sophie Bernard", street: "Chemin des Vignes", buildingNumber: "4", zip: "1800", city: "Vevey", country: "CH" };
const invoice = (lines = 1, extra = {}) => ({
  id: "F-2026-900",
  title: "Travaux",
  status: "Émise",
  language: "fr",
  date: "2026-11-20",
  due: "2026-12-20",
  amount: 1081 * lines,
  paid: 0,
  lines: Array.from({ length: lines }, (_, i) => ({ description: "Travaux " + (i + 1), quantity: 1, unitPrice: 1000 })),
  ...extra,
});

// Records where the payment part is drawn and on which page, without changing the rendering.
async function placement(r, iban) {
  const original = SwissQRBill.prototype.attachTo;
  const calls = [];
  SwissQRBill.prototype.attachTo = function (doc, x, y) {
    calls.push({ x, y, height: doc.page.height, page: doc.bufferedPageRange().count });
    return original.call(this, doc, x, y);
  };
  try {
    const pdf = await renderPDF(r, "invoices", issuer(iban), customer, true);
    return { pdf, calls };
  } finally {
    SwissQRBill.prototype.attachTo = original;
  }
}

test("QR payment part sits at the bottom of an A4 page, on the invoice page when it fits", async () => {
  const short = await placement(invoice(1), "CH9300762011623852957");
  assert.equal(short.calls.length, 1);
  assert.equal(short.calls[0].x, 0);
  assert.ok(Math.abs(short.calls[0].height - A4_HEIGHT) < 1);
  assert.ok(Math.abs(short.calls[0].y - (A4_HEIGHT - PAYMENT_PART_HEIGHT)) < 1);
  assert.equal(short.calls[0].page, 1, "a short invoice keeps the payment part on its single page");

  const long = await placement(invoice(14), "CH9300762011623852957");
  assert.ok(Math.abs(long.calls[0].y - (A4_HEIGHT - PAYMENT_PART_HEIGHT)) < 1);
  assert.ok(long.calls[0].page >= 2, "a long invoice moves the payment part to the bottom of a new page");
  assert.equal(long.pdf.subarray(0, 4).toString(), "%PDF");
});

test("QR-bill errors are explained in French", async () => {
  await assert.rejects(
    () =>
      renderPDF(invoice(1, { paymentReference: "210000000003139471430009017" }), "invoices", issuer("CH9300762011623852957"), customer, true),
    /n’est utilisable qu’avec un QR-IBAN/,
  );
  const ok = await renderPDF(invoice(1, { paymentReference: "210000000003139471430009017" }), "invoices", issuer("CH4431999123000889012"), customer, true);
  assert.equal(ok.subarray(0, 4).toString(), "%PDF");
});

test("a QR-IBAN gets its QR reference from the invoice number; an IBAN pasted with spaces or dashes works", async () => {
  const D = require("../domain");
  const { qrData } = require("../finance-pdf");
  const { isQRReferenceValid } = require("swissqrbill/utils");
  // No reference entered: the one a QR-IBAN requires is made from the number (27 digits, valid).
  const data = qrData(invoice(1), issuer("CH44 3199 9123 0008 8901 2"), customer);
  assert.equal(data.creditor.account, "CH4431999123000889012");
  assert.match(data.reference, /^0+2026900\d$/, "the invoice number, then the check digit");
  assert.equal(data.reference.length, 27);
  assert.ok(isQRReferenceValid(data.reference));
  assert.equal(data.reference, D.qrReferenceFor("F-2026-900"));
  const pdf = await renderPDF(invoice(1), "invoices", issuer("CH4431999123000889012"), customer, true);
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  // A regular IBAN: no reference is invented; one made for a former QR-IBAN is dropped.
  assert.equal(qrData(invoice(1), issuer("CH93-0076-2011-6238-5295-7"), customer).reference, undefined);
  assert.equal(qrData(invoice(1, { paymentReference: D.qrReferenceFor("F-2026-900"), paymentReferenceAuto: true }), issuer("CH9300762011623852957"), customer).reference, undefined);
  // A reference typed by hand is kept.
  assert.equal(qrData(invoice(1, { paymentReference: "RF18 5390 0754 7034" }), issuer("CH9300762011623852957"), customer).reference, "RF18539007547034");
});

test("the IBAN in the billing settings: pasted forms accepted, clear messages, issued invoices completed", () => {
  const D = require("../domain");
  const admin = { id: 1, role: "admin", company: "group" };
  const settings = (iban) => ({ company: "home", street: "Rue Test", zip: "1000", city: "Lausanne", country: "CH", iban, paymentDays: 30 });
  const save = (d, iban) => D.applyCommand(d, admin, { action: "finance.settings", payload: settings(iban) });
  let d = D.emptyState();
  for (const pasted of ["ch93 0076 2011 6238 5295 7", "IBAN: CH93\u00a00076\u200b2011-6238-5295.7", "CH9300762011623852957"])
    assert.equal(save(d, pasted).result.billing.iban, "CH9300762011623852957", pasted);
  assert.throws(() => save(d, "DE89 3704 0044 0532 0130 00"), /compte étranger \(DE…\)/);
  assert.throws(() => save(d, "CH93 0076 2011 6238 5295"), /21 caractères.*en compte 20/);
  assert.throws(() => save(d, "CH94 0076 2011 6238 5295 7"), /chiffre de contrôle/);
  assert.equal(save(d, "").result.billing.iban, "");
  // An invoice issued before the IBAN was entered: its QR takes today's IBAN.
  d = D.emptyState();
  d.clients = [{ id: "c1", company: "home", name: "Client", street: "Rue", zip: "1000", city: "Lausanne", country: "CH", email: "c@x.test" }];
  const inv = D.applyCommand(d, admin, { action: "create", collection: "invoices", payload: { company: "home", clientId: "c1", title: "T", date: "2026-11-20", due: "2026-12-20", lines: [{ description: "x", quantity: 1, unitPrice: 100, vatRate: 0 }] } }).result;
  D.applyCommand(d, admin, { action: "invoice.issue", payload: { id: inv.id } });
  assert.equal(inv.issuer.billing?.iban || "", "");
  save(d, "CH44 3199 9123 0008 8901 2");
  const issuer = D.issuerFor(d, inv);
  assert.equal(issuer.billing.iban, "CH4431999123000889012");
  assert.equal(D.paymentReferenceFor(inv, issuer), D.qrReferenceFor(inv.id));
  // Issued with a QR-IBAN: the reference is kept on the invoice (to recognise the payment).
  const second = D.applyCommand(d, admin, { action: "create", collection: "invoices", payload: { company: "home", clientId: "c1", title: "T2", date: "2026-11-20", due: "2026-12-20", lines: [{ description: "x", quantity: 1, unitPrice: 100, vatRate: 0 }] } }).result;
  D.applyCommand(d, admin, { action: "invoice.issue", payload: { id: second.id } });
  assert.equal(second.paymentReference, D.qrReferenceFor(second.id));
  assert.equal(second.paymentReferenceAuto, true);
});

test("the QR slip: client address optional, company address explained, details completed after the issue", async () => {
  const D = require("../domain");
  const { qrData } = require("../finance-pdf");
  // A client without street or postcode: the slip is made, « Payable par » left to fill in by hand.
  const partial = { name: "Régie du Lac SA", city: "Lausanne", country: "CH" };
  const data = qrData(invoice(1), issuer("CH9300762011623852957"), partial);
  assert.equal(data.debtor, undefined);
  const pdf = await renderPDF(invoice(1), "invoices", issuer("CH9300762011623852957"), partial, true);
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  // A complete client is printed; long names are cut to what the slip accepts.
  const long = { ...customer, name: "X".repeat(90) };
  assert.equal(qrData(invoice(1), issuer("CH9300762011623852957"), long).debtor.name.length, 70);
  // The company's address is required: the message says what is missing and where.
  const noStreet = { name: "Sousa Home Service", billing: { ...billing("CH9300762011623852957"), street: "", zip: "" } };
  assert.throws(() => qrData(invoice(1), noStreet, customer), /adresse de votre entreprise : indiquez la rue, le code postal dans Factures → Paramètres de facturation/);
  assert.throws(() => qrData(invoice(1, { status: "Brouillon" }), issuer("CH9300762011623852957"), customer), /une fois la facture émise/);
  assert.throws(() => qrData(invoice(1, { paid: 1081 }), issuer("CH9300762011623852957"), customer), /entièrement payée/);
  // An address entered on the client's card after the issue completes the issued invoice.
  const state = { clients: [{ id: "c1", name: "Régie du Lac SA", street: "Rue de Bourg", buildingNumber: "8", zip: "1003", city: "Lausanne", country: "CH" }] };
  const issued = { clientId: "c1", customer: { name: "Régie du Lac SA", city: "Lausanne", country: "CH" } };
  assert.deepEqual(D.customerFor(state, issued), { name: "Régie du Lac SA", street: "Rue de Bourg", buildingNumber: "8", zip: "1003", city: "Lausanne", country: "CH" });
});
