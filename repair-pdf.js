"use strict";
// The repair report (« bon de dépannage »): who sent us, where, what was done, the times and
// material, and the resident's signature drawn on the phone. Without a signature, it is printed
// with an empty box to sign on paper.
const path = require("node:path");
const PDFDocument = require("pdfkit");
const Finance = require("./finance");

const ACCENTS = { home: "#147D64", electricite: "#C2631C", tech: "#2476A2", moving: "#B83E46", solar: "#9C7516", events: "#7656A4" };
const swissDate = (v) => (v ? String(v).slice(0, 10).split("-").reverse().join(".") : "");
function duration(from, to) {
  if (!from || !to) return "";
  const [a, b] = [from, to].map((v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)));
  const m = b - a;
  if (!(m > 0)) return "";
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

// project: the chantier (kind « repair »); requester: the client record (the régie);
// issuer: the company; technicians: names; signature: { image (PNG buffer), name, at } or null.
function renderRepairPDF({ project, requester, issuer, technicians = [], signature = null }) {
  const r = project.repair || {};
  const pdf = new PDFDocument({ size: "A4", margins: { top: 40, left: 40, right: 40, bottom: 30 }, bufferPages: true, info: { Title: `Bon de dépannage ${project.id}`, Author: issuer?.name || "" } });
  pdf.registerFont("Regular", path.join(__dirname, "assets/fonts/LiberationSans-Regular.ttf"));
  pdf.registerFont("Bold", path.join(__dirname, "assets/fonts/LiberationSans-Bold.ttf"));
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    pdf.on("data", (c) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  const brand = Finance.companyBrand(project.company, issuer || {});
  const accent = ACCENTS[brand] || "#525D68",
    ink = "#202A31",
    muted = "#64717A",
    pale = "#F3F6F7";
  const left = 40,
    width = 515,
    bottom = 812;
  let y = 0;
  const font = (size = 10.5, heavy = false, color = ink) => pdf.font(heavy ? "Bold" : "Regular").fontSize(size).fillColor(color);
  const lines = (value, w, size = 10.5, heavy = false) => {
    font(size, heavy);
    const out = [];
    for (const para of String(value || "").replace(/\r/g, "").split("\n")) {
      let cur = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = cur ? cur + " " + word : word;
        if (pdf.widthOfString(next) <= w) cur = next;
        else {
          if (cur) out.push(cur);
          cur = word;
          while (pdf.widthOfString(cur) > w && cur.length > 1) {
            let cut = cur.length - 1;
            while (cut > 1 && pdf.widthOfString(cur.slice(0, cut)) > w) cut--;
            out.push(cur.slice(0, cut));
            cur = cur.slice(cut);
          }
        }
      }
      out.push(cur);
    }
    return out;
  };
  const text = (value, x, yy, w, size = 10.5, heavy = false, color = ink, align = "left") => {
    font(size, heavy, color);
    pdf.text(String(value ?? ""), x, yy, { width: w, align, lineBreak: false });
  };
  const newPage = () => {
    pdf.addPage();
    pdf.save().rect(left, 28, width, 2).fill(accent).restore();
    text(`Bon de dépannage ${project.id}`, left, 38, 300, 8.5, false, muted);
    y = 62;
  };
  const ensure = (h) => {
    if (y + h > bottom) newPage();
  };

  // Header band with the logo.
  pdf.save().rect(0, 0, 595.28, 104).fill("#151D23").rect(0, 104, 595.28, 4).fill(accent).restore();
  try {
    pdf.image(path.join(__dirname, `assets/logos/${brand}.png`), left, 4, { fit: [96, 96], align: "center", valign: "center" });
  } catch {
    /* no logo for this company */
  }
  text("Bon de dépannage", 260, 30, 295, 24, true, "#FFFFFF", "right");
  text(`N° ${project.id}`, 260, 64, 295, 10, false, "#CFD8DE", "right");
  text(r.date ? `Intervention du ${swissDate(r.date)}` : "", 260, 80, 295, 10, false, "#CFD8DE", "right");
  const billing = issuer?.billing || {};
  const issuerLine = [issuer?.name, [billing.street, billing.buildingNumber].filter(Boolean).join(" "), [billing.zip, billing.city].filter(Boolean).join(" "), billing.phone, billing.email].filter(Boolean).join(" · ");
  text(issuerLine, left, 118, width, 8.5, false, muted);
  y = 140;

  // Who sent us, and where.
  const box = (x, title, rows) => {
    const content = rows.filter((row) => row[1]).flatMap(([label, value, heavy]) => lines(label ? `${label} : ${value}` : value, 222, 10, heavy).map((l, i) => [l, heavy && i === 0]));
    return { x, title, content, h: 30 + content.length * 14 + 8 };
  };
  const req = box(left, "Donneur d’ordre", [
    ["", requester?.name || "—", true],
    ["", [requester?.street, requester?.buildingNumber].filter(Boolean).join(" ")],
    ["", [requester?.zip, requester?.city].filter(Boolean).join(" ")],
    ["Contact", r.requesterContact],
    ["Tél.", requester?.phone],
    ["E-mail", requester?.email],
    ["Référence", r.requesterReference],
  ]);
  const site = box(left + 263, "Lieu d’intervention", [
    ["", project.address || "—", true],
    ["", r.unit],
    ["Résident", r.residentName],
    ["Tél.", r.residentPhone],
  ]);
  const h = Math.max(req.h, site.h);
  for (const b of [req, site]) {
    pdf.save().roundedRect(b.x, y, 252, h, 5).fill(pale).restore();
    pdf.save().rect(b.x, y + 10, 3, 13).fill(accent).restore();
    text(b.title, b.x + 14, y + 10, 222, 10.5, true);
    b.content.forEach(([l, heavy], i) => text(l, b.x + 14, y + 30 + i * 14, 222, 10, heavy));
  }
  y += h + 16;

  // The times.
  const cells = [
    ["Date", swissDate(r.date) || "—"],
    ["Arrivée", r.arrival || "—"],
    ["Départ", r.departure || "—"],
    ["Durée", duration(r.arrival, r.departure) || "—"],
    ["Technicien", technicians.join(", ") || "—"],
  ];
  const widths = [88, 70, 70, 70, 217];
  pdf.save().roundedRect(left, y, width, 44, 5).lineWidth(0.6).stroke("#D5DCE0").restore();
  let x = left + 12;
  cells.forEach(([label, value], i) => {
    text(label, x, y + 9, widths[i] - 10, 8.5, false, muted);
    text(lines(value, widths[i] - 10, 10.5, true)[0], x, y + 23, widths[i] - 10, 10.5, true);
    x += widths[i];
  });
  y += 60;

  // Without a text, a report to sign on paper gets lines to write on.
  const section = (title, value, ruled = 0) => {
    if (!value && !ruled) return;
    ensure(value ? 46 : 36 + ruled * 20);
    pdf.save().rect(left - 10, y, 3, 13).fill(accent).restore();
    text(title, left, y, width, 11, true);
    y += 20;
    if (!value) {
      for (let i = 0; i < ruled; i++) {
        y += 20;
        pdf.save().moveTo(left, y).lineTo(left + width, y).lineWidth(0.5).stroke("#C9D1D6").restore();
      }
      y += 16;
      return;
    }
    for (const l of lines(value, width, 10.5)) {
      ensure(16);
      text(l, left, y, width, 10.5);
      y += 15;
    }
    y += 12;
  };
  const paper = !signature;
  section("Problème signalé", r.problem);
  section("Travail effectué", r.work, paper ? 4 : 1);
  // The material recorded (from the stock or bought), then what was written by hand.
  const qty = (n) => Number(n).toLocaleString("fr-CH", { maximumFractionDigits: 3 });
  const used = [...(r.items || []).map((it) => `${qty(it.quantity)} ${it.unit || "pce"} — ${it.name}`), r.materials].filter((v) => String(v || "").trim()).join("\n");
  section("Matériel utilisé", used, paper ? 2 : 0);
  section("Remarques / suite à donner", r.remarks, paper ? 1 : 0);

  // The signature.
  ensure(158);
  y += 4;
  pdf.save().roundedRect(left, y, width, 154, 6).lineWidth(0.8).stroke(accent).restore();
  text("Confirmation de l’intervention", left + 16, y + 14, 300, 11, true);
  text(lines("Le/la soussigné(e) confirme que l’intervention décrite ci-dessus a été effectuée à l’adresse indiquée.", width - 32, 9)[0], left + 16, y + 32, width - 32, 9, false, muted);
  const sy = y + 54;
  text("Nom", left + 16, sy, 200, 8.5, false, muted);
  text(signature?.name || r.residentName || "", left + 16, sy + 12, 228, 11, true);
  text("Date et heure", left + 16, sy + 32, 200, 8.5, false, muted);
  text(
    signature?.at ? new Date(signature.at).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "",
    left + 16,
    sy + 44,
    228,
    11,
    true,
  );
  // How it was signed (inside the box: no extra page for one line).
  const foot = signature?.at
    ? "Signature tracée sur l’écran de l’appareil du technicien. Le document, la date et l’heure sont conservés dans l’application."
    : "À signer par le résident ou la personne présente.";
  lines(foot, 228, 7.5).slice(0, 2).forEach((l, i) => text(l, left + 16, sy + 66 + i * 9, 228, 7.5, false, muted));
  const sigX = left + 260,
    sigY = y + 50,
    sigW = 240,
    sigH = 96;
  pdf.save().roundedRect(sigX, sigY, sigW, sigH, 4).fill("#FFFFFF").restore();
  pdf.save().moveTo(sigX + 12, sigY + sigH - 20).lineTo(sigX + sigW - 12, sigY + sigH - 20).lineWidth(0.6).dash(3, { space: 3 }).stroke("#9AA6AE").undash().restore();
  text("Signature", sigX + 12, sigY + sigH - 14, sigW - 24, 8.5, false, muted);
  if (signature?.image) pdf.image(signature.image, sigX + 10, sigY + 4, { fit: [sigW - 20, sigH - 28], align: "center", valign: "center" });
  y += 162;
  pdf.end();
  return done;
}

module.exports = { renderRepairPDF, duration };
