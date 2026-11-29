"use strict";
// An issued quote put back to draft to change it (it keeps its number, as « version 2 »), and a
// quote asking for a deposit: its PDF carries the QR slip of the deposit, the deposit received
// is recorded on the quote (by hand or from the bank statement) and becomes the first payment of
// its invoice.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const D = require("../domain");
const Finance = require("../finance");
const { database } = require("./database");
const { migrate } = require("../db");
const { createApp } = require("../server");

process.env.JWT_SECRET = process.env.JWT_SECRET || "quote-revision-tests-secret-at-least-32-chars";
const QR_IBAN = "CH4431999123000889012";
const admin = { id: 1, role: "admin", company: "group" };
const lines = [{ description: "Tableau électrique", quantity: 1, unitPrice: 2000, vatRate: 8.1 }];
function fixture(iban = "CH9300762011623852957") {
  const d = D.emptyState();
  d.companies.find((c) => c.id === "home").billing = { street: "Route de Berne", buildingNumber: "10", zip: "1010", city: "Lausanne", country: "CH", iban, email: "info@sousa.test" };
  d.clients = [{ id: "c1", company: "home", name: "Famille Dubois", street: "Chemin des Vignes", buildingNumber: "5", zip: "1009", city: "Pully", country: "CH", email: "dubois@test.invalid", status: "Actif" }];
  return d;
}
function issuedQuote(d, extra = {}) {
  const q = D.applyCommand(d, admin, { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Cuisine", date: "2026-11-20", valid: "2026-12-20", lines, ...extra } }).result;
  D.applyCommand(d, admin, { action: "quote.issue", payload: { id: q.id } });
  return q;
}

test("an issued quote goes back to draft, is changed and issued again as version 2", () => {
  const d = fixture();
  const q = issuedQuote(d);
  const client = { id: 9, role: "client", company: "home", client_id: "c1" };
  assert.equal(D.viewState(d, client).quotes.length, 1);
  D.applyCommand(d, admin, { action: "quote.reopen", payload: { id: q.id } });
  assert.equal(q.status, "Brouillon");
  assert.equal(q.version, 2);
  assert.equal(q.issuer, undefined, "issued again with the details of that day");
  assert.equal(q.history.at(-1).action, "Remis en brouillon");
  // The client does not see the draft meanwhile.
  assert.equal(D.viewState(d, client).quotes.length, 0);
  D.applyCommand(d, admin, { action: "finance.update", payload: { kind: "quotes", id: q.id, company: "home", clientId: "c1", title: "Cuisine (modifiée)", date: "2026-11-21", valid: "2026-12-21", lines: [{ ...lines[0], unitPrice: 2400 }] } });
  assert.equal(d.quotes[0].title, "Cuisine (modifiée)");
  assert.equal(d.quotes[0].id, q.id, "the number is kept");
  assert.equal(d.quotes[0].version, 2);
  D.applyCommand(d, admin, { action: "quote.issue", payload: { id: q.id } });
  assert.equal(d.quotes[0].status, "Émise");
  assert.equal(D.viewState(d, client).quotes[0].title, "Cuisine (modifiée)");
});

test("an accepted, invoiced or paid-deposit quote cannot go back; the client and the manager cannot", () => {
  const d = fixture();
  const q = issuedQuote(d);
  assert.throws(() => D.applyCommand(d, { id: 2, role: "manager", company: "home" }, { action: "quote.reopen", payload: { id: q.id } }), /Accès refusé/);
  assert.throws(() => D.applyCommand(d, { id: 9, role: "client", company: "home", client_id: "c1" }, { action: "quote.reopen", payload: { id: q.id } }), /Accès refusé/);
  D.applyCommand(d, admin, { action: "quote.decide", payload: { id: q.id, status: "Accepté", note: "Signé" } });
  assert.throws(() => D.applyCommand(d, admin, { action: "quote.reopen", payload: { id: q.id } }), /accepté/);
  const draft = D.applyCommand(d, admin, { action: "create", collection: "quotes", payload: { company: "home", clientId: "c1", title: "Autre", date: "2026-11-20", valid: "2026-12-20", lines } }).result;
  assert.throws(() => D.applyCommand(d, admin, { action: "quote.reopen", payload: { id: draft.id } }), /émis ou refusé/);
  const withDeposit = issuedQuote(d, { depositPercent: 30 });
  D.applyCommand(d, admin, { action: "quote.deposit", payload: { id: withDeposit.id, amount: 100, date: "2026-11-25" } });
  assert.throws(() => D.applyCommand(d, admin, { action: "quote.reopen", payload: { id: withDeposit.id } }), /acompte a déjà été reçu/);
  // A refused quote may be reworked.
  const refused = issuedQuote(d);
  D.applyCommand(d, admin, { action: "quote.decide", payload: { id: refused.id, status: "Refusé", note: "Trop cher" } });
  D.applyCommand(d, admin, { action: "quote.reopen", payload: { id: refused.id } });
  assert.equal(refused.status, "Brouillon");
  assert.equal(refused.decisionNote, undefined);
});

test("a quote with a 30 % deposit: QR slip of the deposit, with its own reference", () => {
  const { qrData } = require("../finance-pdf");
  const d = fixture(QR_IBAN);
  const q = issuedQuote(d, { depositPercent: 30 });
  const issuer = D.issuerFor(d, q);
  const deposit = Finance.paymentSummary(q).depositAmount;
  assert.equal(D.quoteDepositDue(q), deposit);
  const data = qrData(q, issuer, D.customerFor(d, q), "quotes");
  assert.equal(data.amount, deposit);
  assert.match(data.message, /Acompte 30 % - Devis D-2026-0001/);
  assert.equal(data.reference, D.quoteReferenceFor(q, issuer));
  // Never the reference of the invoice with the same number.
  const inv = D.applyCommand(d, admin, { action: "create", collection: "invoices", payload: { company: "home", clientId: "c1", title: "X", date: "2026-11-20", due: "2026-12-20", lines } }).result;
  assert.equal(inv.id.replace(/\D/g, ""), q.id.replace(/\D/g, ""));
  assert.notEqual(data.reference, D.qrReferenceFor(inv.id));
  // Partly received: the slip asks for the rest of the deposit.
  D.applyCommand(d, admin, { action: "quote.deposit", payload: { id: q.id, amount: 200, date: "2026-11-25", method: "Twint" } });
  assert.equal(qrData(q, issuer, D.customerFor(d, q), "quotes").amount, Math.round((deposit - 200) * 100) / 100);
  // Without a deposit, or once paid: no slip, and the reason.
  const plain = issuedQuote(d);
  assert.throws(() => qrData(plain, issuer, D.customerFor(d, plain), "quotes"), /ne demande pas d’acompte/);
  D.applyCommand(d, admin, { action: "quote.deposit", payload: { id: q.id, amount: Math.round((deposit - 200) * 100) / 100, date: "2026-11-26" } });
  assert.equal(D.quoteDepositDue(q), 0);
  assert.throws(() => qrData(q, issuer, D.customerFor(d, q), "quotes"), /déjà reçu/);
  assert.throws(() => D.applyCommand(d, admin, { action: "quote.deposit", payload: { id: q.id, amount: 99999, date: "2026-11-26" } }), /dépasse/);
});

test("the quote's PDF carries the slip; the deposit received becomes the invoice's first payment", async () => {
  const { renderPDF } = require("../finance-pdf");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = fixture();
  const q = issuedQuote(d, { depositPercent: 30 });
  const pdf = await renderPDF(q, "quotes", D.issuerFor(d, q), D.customerFor(d, q), true);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join(" ") + " ";
  assert.match(text, /Récépissé/);
  assert.match(text, /Acompte 30 % - Devis D-2026-0001/);
  assert.match(text, /648\.60/, "30 % of 2162.00");
  D.applyCommand(d, admin, { action: "quote.deposit", payload: { id: q.id, amount: 648.6, date: "2026-11-25", method: "Virement" } });
  D.applyCommand(d, admin, { action: "quote.decide", payload: { id: q.id, status: "Accepté", note: "Signé" } });
  const inv = D.applyCommand(d, admin, { action: "quote.convert", payload: { id: q.id, date: "2026-11-29", due: "2026-12-29" } }).result;
  assert.equal(inv.paid || 0, 0, "not yet: the invoice is a draft");
  D.applyCommand(d, admin, { action: "invoice.issue", payload: { id: inv.id } });
  assert.equal(inv.paid, 648.6);
  assert.equal(inv.status, "Partiellement payée");
  assert.equal(d.payments.length, 1);
  assert.match(d.payments[0].method, /acompte reçu sur le devis D-2026-0001/);
  assert.equal(Finance.paymentSummary(inv).requested, Math.round((inv.amount - 648.6) * 100) / 100, "the invoice asks for the rest");
  // Issued once only.
  assert.throws(() => D.applyCommand(d, admin, { action: "invoice.issue", payload: { id: inv.id } }), /déjà émis/);
  assert.equal(d.payments.length, 1);
});

let db, server, url;
const tokens = {};
async function get(path, who) {
  const res = await fetch(url + "/api/" + path, { headers: { Authorization: "Bearer " + tokens[who] } });
  return res;
}
async function post(path, who, body) {
  const res = await fetch(url + "/api/" + path, { method: "POST", headers: { Authorization: "Bearer " + tokens[who], "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const camt = (iban, amount, ref, text) => `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.054.001.08"><BkToCstmrDbtCdtNtfctn><GrpHdr><MsgId>M1</MsgId></GrpHdr>
<Ntfctn><Id>N1</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct><Ntry><NtryRef>E1</NtryRef><Amt Ccy="CHF">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
<BookgDt><Dt>2026-11-27</Dt></BookgDt><ValDt><Dt>2026-11-27</Dt></ValDt><AcctSvcrRef>E1</AcctSvcrRef><NtryDtls><TxDtls><Refs><AcctSvcrRef>T1</AcctSvcrRef><EndToEndId>NOTPROVIDED</EndToEndId></Refs>
<Amt Ccy="CHF">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><RltdPties><Dbtr><Pty><Nm>Famille Dubois</Nm></Pty></Dbtr></RltdPties>
<RmtInf><Ustrd>${text}</Ustrd><Strd><CdtrRefInf><Tp><CdOrPrtry><Prtry>QRR</Prtry></CdOrPrtry></Tp><Ref>${ref}</Ref></CdtrRefInf></Strd></RmtInf></TxDtls></NtryDtls></Ntry></Ntfctn></BkToCstmrDbtCdtNtfctn></Document>`;

test("API: the quote PDF comes with its deposit slip, and the bank statement recognises the deposit", async () => {
  db = await database();
  await migrate(db);
  const hash = await bcrypt.hash("A-Strong-Test-Password", 4);
  for (const [who, role, company, clientId] of [["admin", "admin", "group", null], ["client", "client", "home", "c1"]])
    await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,client_id) VALUES($1,$2,$3,$4,'',$5,$6)", [`qr-${who}@test.invalid`, hash, role, "QR " + who, company, clientId]);
  const d = fixture(QR_IBAN);
  const q = issuedQuote(d, { depositPercent: 30 });
  const plain = issuedQuote(d);
  await db.query("UPDATE app_state SET data=$1 WHERE id=1", [JSON.stringify(d)]);
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
  try {
    for (const who of ["admin", "client"]) {
      const r = await fetch(url + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: `qr-${who}@test.invalid`, password: "A-Strong-Test-Password" }) });
      tokens[who] = (await r.json()).token;
    }
    for (const who of ["admin", "client"]) {
      const res = await get(`state/finance/quotes/${q.id}.pdf?qr=auto`, who);
      assert.equal(res.status, 200, who);
      assert.equal(res.headers.get("x-qr-problem"), null, who + ": the slip is there");
    }
    const without = await get(`state/finance/quotes/${plain.id}.pdf?qr=auto`, "admin");
    assert.match(decodeURIComponent(without.headers.get("x-qr-problem") || ""), /ne demande pas d’acompte/);
    // The deposit paid with the slip's reference is recognised and recorded on the quote.
    const deposit = D.quoteDepositDue(q);
    const reference = D.quoteReferenceFor(q, D.issuerFor(d, q));
    const file = Buffer.from(camt(QR_IBAN, deposit.toFixed(2), reference, "Acompte devis")).toString("base64");
    const preview = await post("bank/preview", "admin", { file });
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    const line = preview.data.lines[0];
    assert.equal(line.status, "sure", JSON.stringify(line));
    assert.equal(line.invoice, q.id);
    const confirm = await post("bank/confirm", "admin", { file, items: [{ key: line.key, invoice: q.id }] });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
    assert.equal(confirm.data.created.length, 1);
    const saved = (await db.query("SELECT data FROM app_state WHERE id=1")).rows[0].data.quotes.find((x) => x.id === q.id);
    assert.equal(saved.depositPaid, deposit);
    assert.equal(saved.depositPayments[0].method, "Virement bancaire (relevé)");
    // Imported once only.
    const again = await post("bank/preview", "admin", { file });
    assert.equal(again.data.lines[0].status, "done");
    const after = await get(`state/finance/quotes/${q.id}.pdf?qr=auto`, "admin");
    assert.match(decodeURIComponent(after.headers.get("x-qr-problem") || ""), /déjà reçu/);
  } finally {
    server?.close();
    await db?.end?.();
  }
});
