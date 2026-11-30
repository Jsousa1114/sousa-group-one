const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs");
const { JSDOM } = require("jsdom"),
  D = require("../domain");
const html = fs.readFileSync(require.resolve("../index.html"), "utf8"),
  script = fs.readFileSync(require.resolve("../app.js"), "utf8");
const flush = () => new Promise((r) => setTimeout(r, 0));
async function setup(
  role = "admin",
  empty = false,
  generatedCompanyIds = false,
  configure = () => {},
) {
  const dom = new JSDOM(html, {
      url: "http://localhost",
      runScripts: "outside-only",
    }),
    w = dom.window;
  let d = D.emptyState(),
    revision = 0;
  if (generatedCompanyIds) {
    for (const c of d.companies) {
      if (["events", "moving", "solar"].includes(c.id))
        c.id = "company-" + c.id + "-123";
    }
  }
  const profile = {
    id: 1,
    role,
    name: "Test User",
    company: role === "admin" ? "group" : "home",
    employee_id: role === "employee" ? "e1" : null,
    client_id: role === "client" ? "c1" : null,
  };
  if (!empty) {
    d.employees = [
      {
        id: "e1",
        name: "Employee",
        email: "employee@test.invalid",
        company: "home",
        vacation: 20,
      },
    ];
    d.clients = [{ id: "c1", name: "Client", company: "home" }];
    d.projects = [
      {
        id: "p1",
        title: "Project",
        clientId: "c1",
        company: "home",
        team: ["e1"],
        progress: 0,
      },
    ];
  }
  // An employee account must have a linked active record, even with no activity.
  if (empty && role === "employee") d.employees = [{id:"e1",name:"Employee",company:"home",status:"Actif",vacation:20}];
  configure(d);
  const h = {
    dom,
    w,
    requests: [],
    failure: null,
    contacts: [{ id: 2, name: "Contact", role: "manager" }],
  };
  w.sessionStorage.setItem("sgo_session", "unit-test-session");
  w.setInterval = () => 0;
  w.confirm = () => true;
  w.fetch = async (url, opts = {}) => {
    h.requests.push({ url, opts });
    if (opts.method === "POST") {
      if (h.failure)
        return {
          ok: false,
          status: h.failure,
          json: async () => ({ error: "Test save failure" }),
        };
      const body = JSON.parse(opts.body);
      if (url.endsWith("/layout")) return { ok: true, json: async () => ({ ok: true, home: body.scope === "home" ? body.layout : undefined }) };
      if (url.endsWith("/messages")) {
        return {
          ok: true,
          json: async () => ({ ok: true, result: { id: "sent-test" } }),
        };
      }
      if (url.endsWith("/command")) {
        const out = D.applyCommand(d, profile, body);
        d = out.data;
        revision++;
        return {
          ok: true,
          json: async () => ({ ok: true, revision, result: out.result }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (url.endsWith("/users"))
      return { ok: true, json: async () => ({ users: [] }) };
    if (url.endsWith("/audit"))
      return { ok: true, json: async () => ({ rows: [] }) };
    return {
      ok: true,
      json: async () => ({
        data: D.viewState(d, profile),
        revision,
        profile,
        contacts: h.contacts,
      }),
    };
  };
  w.eval(fs.readFileSync(require.resolve("../finance.js"), "utf8"));
  w.eval(fs.readFileSync(require.resolve("../contacts.js"), "utf8"));
  w.eval(script);
  w.eval(fs.readFileSync(require.resolve("../time-suite.js"), "utf8"));
  await flush();
  h.close = () => w.close();
  return h;
}
// The menu shows seven sections; the pages of the open section are its tabs. A page is
// reached as a person would: its section first, then its tab.
const SECTION_OF = {
  dashboard: "home", messages: "communication", mailbox: "communication", whatsapp: "communication", phone: "communication",
  projects: "work", clients: "work", surveys: "work", maintenance: "work", documents: "work",
  planning: "team", time: "team", absences: "team", employees: "team",
  quotes: "money", invoices: "money", payments: "money", expenses: "money",
  inventory: "stock", tools: "stock", vehicles: "stock", suppliers: "stock",
  pro: "manage", pilotage: "manage", reports: "manage", advanced: "manage", settings: "manage",
  companies: "admin", users: "admin", audit: "admin",
};
function click(h, selector) {
  const d = h.w.document;
  let e = d.querySelector(selector);
  const m = !e && selector.match(/^\[data-page="([^"]+)"\]$/);
  if (m) {
    d.querySelector(`#nav [data-section="${SECTION_OF[m[1]]}"]`)?.click();
    e = d.querySelector(selector);
    if (!e && d.body.dataset.view === m[1]) return;
  }
  assert.ok(e, "Missing " + selector);
  e.click();
}
// Every page the person can open: each section, then each of its tabs.
function reachablePages(h) {
  const d = h.w.document;
  const pages = [];
  for (const id of [...d.querySelectorAll("#nav [data-section]")].map((x) => x.dataset.section)) {
    d.querySelector(`#nav [data-section="${id}"]`).click();
    const tabs = [...d.querySelectorAll("#sectionTabs [data-page]")].map((t) => t.dataset.page);
    pages.push(...(tabs.length ? tabs : [d.body.dataset.view]));
  }
  return [...new Set(pages)];
}
function fill(h, name, value) {
  const e = h.w.document.querySelector(`#entityForm [name="${name}"]`);
  assert.ok(e, "Missing input " + name);
  e.value = value;
}
function submit(h) {
  h.w.document
    .getElementById("entityForm")
    .dispatchEvent(
      new h.w.Event("submit", { bubbles: true, cancelable: true }),
    );
}
test("company logos resolve generated IDs in navigation and company rows", async () => {
  const h = await setup("admin", false, true);
  try {
    const d = h.w.document;
    assert.ok(d.querySelector('.login-logo[src="/assets/logos/group.png"]'));
    click(h, '[data-page="companies"]');
    for (const id of [
      "home",
      "electricite",
      "tech",
      "moving",
      "solar",
      "events",
    ]) {
      assert.ok(
        d.querySelector(`.company-row-logo[src="/assets/logos/${id}.png"]`),
        id,
      );
      d.getElementById("companyFilter").value = [
        "events",
        "moving",
        "solar",
      ].includes(id)
        ? "company-" + id + "-123"
        : id;
      d.getElementById("companyFilter").dispatchEvent(new h.w.Event("change"));
      assert.equal(d.body.dataset.brand, id);
      click(h, '[data-action="theme"]');
      assert.equal(d.body.dataset.brand, id);
      assert.ok(
        d
          .getElementById("activeCompanyLogo")
          .src.endsWith(`/assets/logos/${id}.png`),
      );
      d.getElementById("companyFilter").value = "";
      d.getElementById("companyFilter").dispatchEvent(new h.w.Event("change"));
      assert.equal(d.body.dataset.brand, "group");
    }
    assert.equal(
      d.getElementById("activeCompanyLogo").getAttribute("src"),
      "/assets/logos/group.png",
    );
  } finally {
    h.close();
  }
});
test("the menu follows the chosen arrangement: order, names, pages moved or hidden, phone bar, home buttons", async () => {
  const h = await setup();
  try {
    const d = h.w.document;
    const sections = () => [...d.querySelectorAll("#nav [data-section]")].map((b) => b.textContent.trim());
    assert.equal(sections()[0], "Accueil");
    h.w.SGOMenu.setLayouts({
      mine: {
        sections: [
          { id: "work", label: "Terrain", pages: ["surveys", "projects", "clients"] },
          { id: "c1", custom: true, label: "Mes favoris", pages: ["quotes", "invoices"] },
          { id: "home", pages: ["dashboard"] },
        ],
        hidden: ["maintenance", "documents", "dashboard"],
        bottom: ["c1", "work", "home"],
        quick: { order: ["Nouvelle facture", "Nouveau devis"], hidden: ["Planifier"] },
      },
      shared: null,
    });
    // Sections: the chosen ones first, in order, renamed; the others after, as usual.
    assert.deepEqual(sections().slice(0, 4), ["Terrain", "Mes favoris", "Accueil", "Communication"]);
    // The tabs of « Terrain »: in the chosen order; the hidden pages are not there; pages not
    // placed (added since) keep their usual section.
    d.querySelector('#nav [data-section="work"]').click();
    const tabs = [...d.querySelectorAll("#sectionTabs [data-page]")].map((t) => t.dataset.page);
    assert.deepEqual(tabs.slice(0, 3), ["surveys", "projects", "clients"]);
    assert.ok(!tabs.includes("maintenance") && !tabs.includes("documents"));
    assert.equal(d.body.dataset.view, "surveys", "the section opens on its first page");
    // A page moved to another section is not in its old one any more.
    d.querySelector('#nav [data-section="money"]').click();
    assert.deepEqual([...d.querySelectorAll("#sectionTabs [data-page]")].map((t) => t.dataset.page), ["payments", "expenses"]);
    d.querySelector('#nav [data-section="c1"]').click();
    assert.equal(d.body.dataset.view, "quotes");
    // The home page cannot be hidden; the phone bar shows the chosen sections.
    assert.ok(d.querySelector('#nav [data-section="home"]'));
    assert.deepEqual([...d.querySelectorAll("#bottomNav [data-section]")].map((b) => b.dataset.section), ["c1", "work", "home"]);
    // The home buttons: chosen order, the hidden one gone.
    d.querySelector('#nav [data-section="home"]').click();
    const quick = [...d.querySelectorAll(".home-action")].map((b) => b.textContent.trim());
    assert.deepEqual(quick.slice(0, 2), ["Nouvelle facture", "Nouveau devis"]);
    assert.ok(!quick.includes("Planifier"));
    // Back to the usual menu.
    h.w.SGOMenu.setLayouts({ mine: null, shared: null });
    assert.deepEqual(sections().slice(0, 3), ["Accueil", "Communication", "Chantiers"]);
  } finally {
    h.close();
  }
});
test("quote lines are put in the chosen order: arrows, keyboard, a line added just below", async () => {
  const h = await setup();
  try {
    const d = h.w.document;
    const rows = () => [...d.querySelectorAll("#lines > .invoice-line")];
    const names = () => rows().map((r) => r.querySelector('[name="lineDescription"]').value);
    const tool = (i, action) => rows()[i].querySelector(`[data-action="${action}"]`);
    click(h, '[data-page="quotes"]');
    click(h, '[data-action="new"]');
    fill(h, "title", "Cuisine");
    fill(h, "valid", "2099-10-17");
    // One line: nothing to move.
    assert.ok(d.getElementById("lines").classList.contains("single-line"));
    for (const [i, [name, price]] of [["Matériel", "640"], ["Main-d’œuvre", "95"], ["Déplacement", "45"]].entries()) {
      if (i) click(h, '[data-action="add-line"]');
      rows()[i].querySelector('[name="lineDescription"]').value = name;
      rows()[i].querySelector('[name="linePrice"]').value = price;
    }
    assert.ok(!d.getElementById("lines").classList.contains("single-line"));
    assert.deepEqual(rows().map((r) => r.querySelector(".line-no").textContent), ["Ligne 1", "Ligne 2", "Ligne 3"]);
    assert.ok(tool(0, "line-up").disabled && tool(2, "line-down").disabled && !tool(1, "line-up").disabled);
    // « Déplacement » up, then « Matériel » down with the keyboard on its handle.
    tool(2, "line-up").click();
    assert.deepEqual(names(), ["Matériel", "Déplacement", "Main-d’œuvre"]);
    rows()[0].querySelector(".line-grip").dispatchEvent(new h.w.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.deepEqual(names(), ["Déplacement", "Matériel", "Main-d’œuvre"]);
    assert.match(d.getElementById("linesLive").textContent, /position 2 sur 3/);
    // A line added just below the first one, ready to type.
    tool(0, "line-add-below").click();
    assert.equal(d.activeElement, rows()[1].querySelector('[name="lineDescription"]'));
    rows()[1].querySelector('[name="lineDescription"]').value = "Tableau électrique";
    rows()[1].querySelector('[name="linePrice"]').value = "1450";
    // Removing a line renumbers the others.
    tool(3, "remove-line").click();
    assert.deepEqual(rows().map((r) => r.querySelector(".line-no").textContent), ["Ligne 1", "Ligne 2", "Ligne 3"]);
    submit(h);
    await flush();
    await flush();
    const sent = h.requests.filter((r) => r.opts.method === "POST" && r.url.endsWith("/command")).map((r) => JSON.parse(r.opts.body)).at(-1);
    assert.deepEqual(sent.payload.lines.map((l) => l.description), ["Déplacement", "Tableau électrique", "Matériel"]);
  } finally {
    h.close();
  }
});
test("quote UI preview edit issue acceptance conversion and invoice payment work together", async () => {
  const h = await setup();
  const settle = async () => {
    await flush();
    await flush();
  };
  try {
    click(h, '[data-page="quotes"]');
    click(h, '[data-action="new"]');
    fill(h, "title", "Entretien");
    fill(h, "valid", "2099-10-17");
    fill(h, "lineDescription", "Service");
    fill(h, "linePrice", "100");
    fill(h, "lineVat", "8.1");
    fill(h, "lineDiscount", "10");
    h.w.document
      .querySelector('[name="linePrice"]')
      .dispatchEvent(new h.w.Event("input", { bubbles: true }));
    assert.match(
      h.w.document.getElementById("financeTotals").textContent,
      /97[.,]29/,
    );
    submit(h);
    await settle();
    click(h, '[data-action="quote"]');
    click(h, '[data-action="finance-edit"]');
    assert.equal(h.w.document.querySelector('[name="lineVat"]').value, "8.1");
    fill(h, "title", "Entretien corrigé");
    submit(h);
    await settle();
    click(h, '[data-action="quote"]');
    click(h, '[data-action="quote.issue"]');
    await settle();
    click(h, '[data-action="quote"]');
    click(h, '[data-action="quote-decision"]');
    fill(h, "note", "Accord fictif");
    submit(h);
    await settle();
    click(h, '[data-action="quote"]');
    click(h, '[data-action="quote-convert"]');
    submit(h);
    await settle();
    click(h, '[data-page="invoices"]');
    click(h, '[data-action="invoice"]');
    assert.match(
      h.w.document.getElementById("modalBody").textContent,
      /97[.,]29/,
    );
    click(h, '[data-action="invoice.issue"]');
    await settle();
    click(h, '[data-action="invoice"]');
    click(h, '[data-action="invoice-payment"]');
    fill(h, "amount", "50");
    submit(h);
    await settle();
    assert.match(
      h.w.document.getElementById("content").textContent,
      /47[.,]29/,
    );
  } finally {
    h.close();
  }
});
test("creating a client inside a quote returns to the unsaved lines", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="quotes"]');
    click(h, '[data-action="new"]');
    fill(h, "title", "Brouillon conservé");
    fill(h, "lineDescription", "Nettoyage");
    fill(h, "linePrice", "150");
    click(h, '[data-action="finance-client"]');
    fill(h, "name", "Nouveau client");
    fill(h, "city", "Lausanne");
    h.w.document.querySelector('.contact-list[data-contact-kind="emails"] .contact-value').value = "new@example.com";
    submit(h);
    await flush();
    await flush();
    assert.ok(
      h.w.document.querySelector('[name="linePrice"]'),
      h.w.document.getElementById("formError")?.textContent ||
        h.w.document.getElementById("notice").textContent,
    );
    assert.equal(h.w.document.querySelector('[name="linePrice"]').value, "150");
    assert.equal(
      h.w.document.querySelector('[name="title"]').value,
      "Brouillon conservé",
    );
    assert.equal(
      h.w.document.querySelector('[name="clientId"]').selectedOptions[0]
        .textContent,
      "Nouveau client",
    );
  } finally {
    h.close();
  }
});
test("all role navigation and empty dashboards render without errors", async () => {
  for (const role of D.ROLES) {
    const h = await setup(role, true);
    try {
      assert.equal(
        h.w.document.getElementById("app").classList.contains("hidden"),
        false,
      );
      const buttons = reachablePages(h);
      for (const p of buttons) {
        click(h, `[data-page="${p}"]`);
        await flush();
        assert.ok(h.w.document.getElementById("content").textContent.trim(), role + ":" + p);
        assert.equal(
          h.w.document
            .getElementById("content")
            .textContent.includes("undefined"),
          false,
          role + ":" + p,
        );
      }
    } finally {
      h.close();
    }
  }
});
test("planning creation through form renders saved appointment and closes dialog", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="planning"]');
    h.w.document.getElementById("planningDate").value = "2026-09-20";
    h.w.document
      .getElementById("planningDate")
      .dispatchEvent(new h.w.Event("change"));
    click(h, '[data-action="new"]');
    fill(h, "date", "2026-09-20");
    fill(h, "start", "08:00");
    fill(h, "end", "12:00");
    fill(h, "location", "Test location");
    submit(h);
    await flush();
    await flush();
    assert.ok(
      h.w.document
        .getElementById("content")
        .textContent.includes("Test location"),
    );
    assert.equal(
      h.w.document.getElementById("modalWrap").classList.contains("hidden"),
      true,
    );
  } finally {
    h.close();
  }
});
test("weekly calendar handles year boundaries, slot creation, copy and employee read-only access", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="planning"]');
    const d = h.w.document;
    d.getElementById("planningDate").value = "2027-01-01";
    d.getElementById("planningDate").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.match(
      d.querySelector(".planning-calendar caption").textContent,
      /28.12.2026.*03.01.2027/,
    );
    click(h, '[data-action="planning-slot"][data-date="2027-01-01"]');
    assert.equal(d.getElementById("f_employeeId").value, "e1");
    assert.equal(d.getElementById("f_date").value, "2027-01-01");
    submit(h);
    await flush();
    await flush();
    assert.equal(d.querySelectorAll(".planning-shift").length, 1);
    assert.match(
      d.querySelector(".planning-shift").textContent,
      /08:00–12:00.*Project/,
    );
    assert.match(
      d.querySelector(".planning-calendar tbody th").textContent,
      /4 h/,
    );
    click(h, '[data-action="planning-detail"]');
    click(h, '[data-action="planning-copy"]');
    assert.equal(d.getElementById("f_date").value, "2027-01-02");
    submit(h);
    await flush();
    await flush();
    assert.equal(d.querySelectorAll(".planning-shift").length, 2);
    click(h, '[data-action="planning-mode"][data-id="list"]');
    assert.match(d.getElementById("content").textContent, /02.01.2027/);
    click(h, '[data-action="planning-nav"][data-id="7"]');
    assert.equal(
      d.querySelectorAll('[data-action="planning-detail"]').length,
      0,
    );
  } finally {
    h.close();
  }
  const employee = await setup("employee");
  try {
    click(employee, '[data-page="planning"]');
    assert.equal(
      employee.w.document.querySelectorAll('[data-action="planning-slot"]')
        .length,
      0,
    );
    assert.equal(
      employee.w.document.querySelectorAll(".planning-calendar tbody tr")
        .length,
      1,
    );
  } finally {
    employee.close();
  }
});
test("calendar separates employees and blocks approved absence slots", async () => {
  const h = await setup("admin", false, false, (d) => {
    d.employees.push({ id: "e2", name: "Second employee", company: "home" });
    d.absences.push({
      id: "a1",
      employeeId: "e2",
      from: "2027-01-01",
      to: "2027-01-01",
      status: "Approuvée",
      company: "home",
    });
  });
  try {
    click(h, '[data-page="planning"]');
    const d = h.w.document;
    d.getElementById("planningDate").value = "2027-01-01";
    d.getElementById("planningDate").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.querySelectorAll(".planning-calendar tbody tr").length, 2);
    assert.equal(d.querySelectorAll(".planning-absence").length, 1);
    assert.equal(
      d.querySelectorAll('[data-employee="e2"][data-date="2027-01-01"]').length,
      0,
    );
    d.getElementById("planningEmployee").value = "e2";
    d.getElementById("planningEmployee").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.querySelectorAll(".planning-calendar tbody tr").length, 1);
    assert.match(
      d.querySelector(".planning-calendar tbody th").textContent,
      /Second employee/,
    );
  } finally {
    h.close();
  }
});
test("HR can select multiple companies and remove employee from active screens", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="employees"]');
    click(h, '[data-action="employee-companies"]');
    h.w.document.querySelector(
      'input[name="companies"][value="moving"]',
    ).checked = true;
    submit(h);
    await flush();
    await flush();
    assert.match(
      h.w.document.getElementById("content").textContent,
      /Sousa Moving/,
    );
    h.w.document.getElementById("companyFilter").value = "moving";
    h.w.document
      .getElementById("companyFilter")
      .dispatchEvent(new h.w.Event("change"));
    assert.match(
      h.w.document.getElementById("content").textContent,
      /Employee/,
    );
    click(h, '[data-action="employee-delete"]');
    await flush();
    await flush();
    assert.equal(
      h.w.document.querySelectorAll('[data-action="employee-delete"]').length,
      0,
    );
    click(h, '[data-page="planning"]');
    assert.equal(
      h.w.document.querySelectorAll(".planning-calendar tbody tr").length,
      0,
    );
  } finally {
    h.close();
  }
});
test("manual hours can be added by an administrator without a linked employee account", async () => {
  const h = await setup();
  try {
    const d = h.w.document;
    click(h, '[data-page="time"]');
    click(h, '[data-action="time-add"]');
    const f = d.getElementById("tmDayForm");
    assert.ok(f, "the day form");
    const set = (sel, v) => {
      const el = f.querySelector(sel);
      el.value = v;
      el.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    };
    set("#tmDate", "2026-01-15");
    set('.tm-period [name="start"]', "08:00");
    set('.tm-period [name="end"]', "12:00");
    set('.tm-period [name="break"]', "30");
    assert.match(d.getElementById("tmTotal").textContent, /3 h 30/);
    // A second period on the same job, then removed again.
    f.querySelector('[data-tm="period-add"]').click();
    assert.equal(f.querySelectorAll(".tm-period").length, 2);
    f.querySelectorAll('[data-tm="period-remove"]')[1].click();
    assert.equal(f.querySelectorAll(".tm-period").length, 1);
    f.dispatchEvent(new h.w.Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    await flush();
    await flush();
    assert.equal(
      h.w.document.getElementById("modalWrap").classList.contains("hidden"),
      true,
    );
    assert.match(h.w.document.getElementById("content").textContent, /3.50/);
    assert.match(h.w.document.getElementById("content").textContent, /Project/);
  } finally {
    h.close();
  }
});
test("HTTP errors retain form and never claim saved", async () => {
  const h = await setup();
  try {
    h.failure = 500;
    click(h, '[data-page="clients"]');
    click(h, '[data-action="new"]');
    fill(h, "name", "Unsaved client");
    submit(h);
    await flush();
    assert.equal(
      h.w.document.getElementById("modalWrap").classList.contains("hidden"),
      false,
    );
    assert.equal(
      h.w.document.querySelector("[name=name]").value,
      "Unsaved client",
    );
    assert.match(
      h.w.document.getElementById("formError").textContent,
      /failure/,
    );
    assert.notEqual(
      h.w.document.getElementById("toast").textContent,
      "Modification enregistrée.",
    );
  } finally {
    h.close();
  }
});
test("invoice displays cents and escapes user text in document", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="invoices"]');
    click(h, '[data-action="new"]');
    fill(h, "company", "home");
    fill(h, "title", "<img src=x onerror=alert(1)>");
    fill(h, "date", "2026-09-15");
    fill(h, "due", "2026-10-15");
    fill(h, "lineDescription", "<b>Literal</b>");
    fill(h, "lineQuantity", "1");
    fill(h, "linePrice", "123.45");
    submit(h);
    await flush();
    await flush();
    click(h, '[data-action="invoice"]');
    assert.equal(
      h.w.document.querySelectorAll("#modalBody img:not(.document-logo)")
        .length,
      0,
    );
    assert.equal(
      h.w.document
        .querySelector("#modalBody .document-logo")
        .getAttribute("src"),
      "/assets/logos/home.png",
    );
    assert.equal(
      h.w.document.querySelectorAll("#modalBody [onerror]").length,
      0,
    );
    assert.ok(
      h.w.document
        .getElementById("modalBody")
        .textContent.includes("<b>Literal</b>"),
    );
    assert.match(
      h.w.document.getElementById("modalBody").textContent,
      /123[.,]45/,
    );
  } finally {
    h.close();
  }
});
test("conflict preserves entered fields and offers explicit retry", async () => {
  const h = await setup();
  try {
    h.failure = 409;
    click(h, '[data-page="clients"]');
    click(h, '[data-action="new"]');
    fill(h, "name", "Preserved");
    submit(h);
    await flush();
    await flush();
    assert.equal(h.w.document.querySelector("[name=name]").value, "Preserved");
    assert.match(
      h.w.document.getElementById("formError").textContent,
      /conservé/,
    );
    assert.equal(
      h.w.document.getElementById("entityForm").dataset.requestId,
      undefined,
    );
  } finally {
    h.close();
  }
});

test("quote acceptance to completed project invoice and draft deletion are accessible", async () => {
  const h = await setup();
  const settle = async () => {
    await flush();
    await flush();
  };
  try {
    click(h, '[data-page="quotes"]');
    click(h, '[data-action="new"]');
    fill(h, "title", "Chantier complet");
    fill(h, "valid", "2099-10-17");
    fill(h, "lineDescription", "Travaux");
    fill(h, "linePrice", "250");
    submit(h);
    await settle();
    click(h, '[data-action="quote"]');
    click(h, '[data-action="quote.issue"]');
    await settle();
    click(h, '[data-action="quote"]');
    click(h, '[data-action="quote-decision"]');
    fill(h, "note", "Accord");
    submit(h);
    await settle();
    click(h, '[data-action="quote"]');
    click(h, '[data-action="quote-project"]');
    await settle();
    click(h, '[data-action="project-finish"]');
    await settle();
    assert.match(
      h.w.document.getElementById("modalBody").textContent,
      /Récapitulatif du chantier/,
    );
    assert.match(
      h.w.document.getElementById("modalBody").textContent,
      /Brouillon/,
    );
    click(h, '[data-action="finance-delete"]');
    await settle();
    assert.equal(
      h.w.document.querySelectorAll('#content [data-action="invoice"]').length,
      0,
    );
    click(h, '[data-page="quotes"]');
    click(h, '[data-action="quote"]');
    click(h, '[data-action="finance-archive"]');
    await settle();
    assert.equal(
      h.w.document.querySelectorAll('#content [data-action="quote"]').length,
      0,
    );
    click(h, '[data-action="finance-archives"]');
    assert.equal(
      h.w.document.querySelectorAll('#content [data-action="quote"]').length,
      1,
    );
  } finally {
    h.close();
  }
});

test("account form explicitly switches employee and non-employee access", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="employees"]');
    await flush();
    click(h, '[data-action="user-form"]');
    const d = h.w.document;
    assert.equal(d.getElementById("f_employeeId").disabled, true);
    fill(h, "isEmployee", "yes");
    d.getElementById("f_isEmployee").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("f_role").value, "employee");
    assert.equal(d.getElementById("newEmployeeFields").disabled, false);
    assert.equal(d.getElementById("f_employeeId").hidden, false);
    fill(h, "employeeId", "e1");
    fill(h, "role", "manager");
    d.getElementById("f_role").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("f_employeeId").value, "e1");
    fill(h, "isEmployee", "no");
    d.getElementById("f_isEmployee").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("f_employeeId").disabled, true);
    assert.equal(d.getElementById("f_employeeId").value, "");
    fill(h, "role", "client");
    d.getElementById("f_role").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("newClientFields").disabled, false);
  } finally {
    h.close();
  }
});

test("employee dossier combines personal details and account without a separate accounts menu", async () => {
  const h = await setup();
  try {
    const original = h.w.fetch;
    h.w.fetch = async (url, opts = {}) =>
      url.endsWith("/users") && (!opts.method || opts.method === "GET")
        ? {
            ok: true,
            json: async () => ({
              users: [
                {
                  id: 2,
                  name: "Employee",
                  email: "employee@test.invalid",
                  role: "employee",
                  company: "home",
                  employee_id: "e1",
                  disabled: false,
                },
                {
                  id: 3,
                  name: "External",
                  email: "outside@test.invalid",
                  role: "manager",
                  company: "home",
                },
              ],
            }),
          }
        : original(url, opts);
    click(h, '[data-page="employees"]');
    await flush();
    await flush();
    assert.equal(h.w.document.querySelector('[data-page="users"]'), null);
    assert.match(
      h.w.document.querySelector('[data-employee-account="e1"]').textContent,
      /Compte actif/,
    );
    assert.doesNotMatch(
      h.w.document.getElementById("usersList").textContent,
      /employee@test.invalid/,
    );
    assert.match(
      h.w.document.getElementById("usersList").textContent,
      /outside@test.invalid/,
    );
    click(h, '[data-action="employee-detail"]');
    await flush();
    await flush();
    const body = h.w.document.getElementById("modalBody");
    assert.match(body.textContent, /Employee/);
    assert.match(body.textContent, /employee@test.invalid/);
    assert.ok(body.querySelector('[data-action="edit-user"]'));
    assert.ok(body.querySelector('[data-action="delete-user"]'));
    click(h, '#modalBody [data-action="edit-user"]');
    assert.equal(h.w.document.getElementById("f_password").required, false);
    assert.equal(h.w.document.getElementById("f_password").value, "");
    h.w.document.querySelector(
      '[name="employeeCompanies"][value="tech"]',
    ).checked = true;
    assert.equal(
      h.w.document.getElementById("entityForm").checkValidity(),
      true,
    );
    submit(h);
    await flush();
    const update = h.requests.findLast(
      (r) => r.url.endsWith("/users") && r.opts.method === "POST",
    );
    assert.deepEqual(JSON.parse(update.opts.body).payload.employeeCompanies, [
      "home",
      "tech",
    ]);
    assert.equal(JSON.parse(update.opts.body).payload.password, "");
  } finally {
    h.close();
  }
});

test("new employee details submit together with the account and existing links hide those fields", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="employees"]');
    await flush();
    await flush();
    click(h, '[data-action="user-form"]');
    const d = h.w.document;
    fill(h, "isEmployee", "yes");
    d.getElementById("f_isEmployee").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("newEmployeeFields").disabled, false);
    fill(h, "employeeId", "e1");
    d.getElementById("f_employeeId").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("newEmployeeFields").disabled, true);
    fill(h, "employeeId", "");
    d.getElementById("f_employeeId").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    fill(h, "name", "Combined");
    fill(h, "email", "combined@test.invalid");
    fill(h, "password", "Combined-Test-Password");
    fill(h, "company", "home");
    d.getElementById("f_company").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    fill(h, "employeeJob", "Technicien");
    fill(h, "employeeSalaryPeriod", "hourly");
    d.getElementById("f_employeeSalaryPeriod").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.match(
      d.getElementById("f_employeeSalary").labels[0].textContent,
      /CHF\/heure/,
    );
    fill(h, "employeeSalary", "35.50");
    d.querySelector('[name="employeeCompanies"][value="tech"]').checked = true;
    fill(h, "employeeActivity", "80");
    fill(h, "employeeVacation", "20");
    fill(h, "employeeEntry", "2026-09-24");
    submit(h);
    await flush();
    await flush();
    const req = h.requests.find(
      (r) => r.url.endsWith("/users") && r.opts.method === "POST",
    );
    assert.ok(req);
    const p = JSON.parse(req.opts.body).payload;
    assert.equal(p.newEmployee.job, "Technicien");
    assert.equal(p.newEmployee.salary, "35.50");
    assert.equal(p.newEmployee.salaryPeriod, "hourly");
    assert.ok(p.employeeCompanies.includes("tech"));
    assert.ok(p.employeeCompanies.includes("home"));
    assert.equal(p.role, "employee");
  } finally {
    h.close();
  }
});

test("new client address submits with the account and existing client links skip creation", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="employees"]');
    await flush();
    await flush();
    click(h, '[data-action="user-form"]');
    const d = h.w.document;
    fill(h, "role", "client");
    d.getElementById("f_role").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("newClientFields").disabled, false);
    assert.equal(d.getElementById("newEmployeeFields").disabled, true);
    fill(h, "clientId", "c1");
    d.getElementById("f_clientId").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.equal(d.getElementById("newClientFields").disabled, true);
    fill(h, "clientId", "");
    d.getElementById("f_clientId").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    fill(h, "name", "New Client");
    fill(h, "email", "newclient@test.invalid");
    fill(h, "password", "New-Client-Password");
    fill(h, "company", "home");
    fill(h, "clientCity", "Lausanne");
    fill(h, "clientZip", "1000");
    submit(h);
    await flush();
    await flush();
    const req = h.requests.find(
      (r) => r.url.endsWith("/users") && r.opts.method === "POST",
    );
    assert.ok(req);
    const p = JSON.parse(req.opts.body).payload;
    assert.equal(p.newClient.city, "Lausanne");
    assert.equal(p.newClient.zip, "1000");
    assert.equal(p.newEmployee, undefined);
    assert.equal(p.role, "client");
  } finally {
    h.close();
  }
});

test("named id input cannot bypass submit interception in a real browser", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="employees"]');
    click(h, '[data-action="employee-companies"]');
    const form = h.w.document.getElementById("entityForm");
    const hiddenId = form.querySelector('[name="id"]');
    // jsdom does not implement Chromium's named property override for form.id.
    Object.defineProperty(form, "id", { configurable: true, value: hiddenId });
    assert.equal(form.id.tagName, "INPUT");
    form.querySelector('[name="companies"][value="tech"]').checked = true;
    const event = new h.w.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    assert.equal(
      event.defaultPrevented,
      true,
      "must not navigate with form values in URL",
    );
    assert.equal(form.getAttribute("method"), "post");
    await flush();
    await flush();
    const request = h.requests.findLast(
      (r) => r.url.endsWith("/command") && r.opts.method === "POST",
    );
    assert.equal(JSON.parse(request.opts.body).action, "employee.companies");
    assert.deepEqual(JSON.parse(request.opts.body).payload.companies, [
      "home",
      "tech",
    ]);
    assert.match(
      h.w.document.getElementById("toast").textContent,
      /enregistrée/,
    );
    click(h, '[data-action="employee-companies"]');
    assert.equal(
      h.w.document.querySelector('[name="companies"][value="tech"]').checked,
      true,
    );
  } finally {
    h.close();
  }
});

test("standalone employee creation supports hourly salary and shows its unit", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="employees"]');
    click(h, '[data-action="new"]');
    const d = h.w.document;
    assert.equal(d.getElementById("f_salaryPeriod").value, "monthly");
    fill(h, "salaryPeriod", "hourly");
    d.getElementById("f_salaryPeriod").dispatchEvent(
      new h.w.Event("change", { bubbles: true }),
    );
    assert.match(
      d.getElementById("f_salary").labels[0].textContent,
      /CHF\/heure/,
    );
    assert.equal(d.getElementById("f_salary").required, true);
    for (const [k, v] of Object.entries({
      name: "Hourly employee",
      job: "Technicien",
      company: "home",
      email: "hourly@test.invalid",
      salary: "35.50",
      entry: "2026-09-26",
    }))
      fill(h, k, v);
    submit(h);
    await flush();
    await flush();
    await flush();
    assert.match(d.getElementById("modalBody").textContent, /Salaire horaire/);
    assert.match(
      d.getElementById("modalBody").textContent,
      /35\.50\sCHF \/ heure/,
    );
  } finally {
    h.close();
  }
});

test("employee dossier edits profile and assigns tools from the same screen", async () => {
  const h = await setup("admin", false, false, (d) => {
    Object.assign(d.employees[0], {
      job: "Tech",
      salary: 5000,
      activity: 100,
      entry: "2026-01-01",
    });
    d.tools = [{ id: "t1", name: "Drill", serial: "ABC", company: "home" }];
    d.vehicles = [
      {
        id: "v1",
        plate: "VD 123",
        brand: "Van",
        model: "One",
        company: "home",
        km: 100,
      },
    ];
  });
  try {
    click(h, '[data-page="employees"]');
    click(h, '[data-action="employee-detail"]');
    await flush();
    await flush();
    click(h, '[data-action="employee-edit"]');
    fill(h, "nationality", "Portugaise");
    fill(h, "residencePermit", "C");
    fill(h, "city", "Nyon");
    fill(h, "street", "Rue 1");
    fill(h, "phone", "+41 00 000 00 00");
    assert.equal(h.w.document.getElementById("f_birthDate").value, "");
    submit(h);
    await flush();
    await flush();
    await flush();
    assert.match(
      h.w.document.getElementById("modalBody").textContent,
      /Rue 1, Nyon/,
    );
    assert.match(
      h.w.document.getElementById("modalBody").textContent,
      /Portugaise/,
    );
    click(h, '[data-action="employee-document"]');
    assert.equal(h.w.document.querySelector('[name="employeeId"]').value, "e1");
    assert.equal(
      h.w.document.querySelector('[name="category"]').value,
      "identity",
    );
    assert.match(
      h.w.document.querySelector('[name="documentType"]').textContent,
      /Permis de séjour/,
    );
    click(h, '[data-action="close-modal"]');
    click(h, '[data-action="employee-detail"]');
    await flush();
    await flush();
    click(h, '[data-action="employee-assets"]');
    h.w.document.querySelector('[name="tools"]').checked = true;
    h.w.document.querySelector('[name="vehicles"]').checked = true;
    submit(h);
    await flush();
    await flush();
    await flush();
    assert.match(h.w.document.getElementById("modalBody").textContent, /Drill/);
    assert.match(
      h.w.document.getElementById("modalBody").textContent,
      /VD 123/,
    );
  } finally {
    h.close();
  }
});

test("a client can have several e-mails and numbers with labels; the main one is chosen", async () => {
  const h = await setup("admin", false, false, (d) => {
    Object.assign(d.clients[0], { email: "contact@test.invalid", phone: "021 000 00 00", city: "Nyon" });
  });
  const d = h.w.document;
  const rows = (kind) => [...d.querySelectorAll(`.contact-list[data-contact-kind="${kind}"] .contact-row`)];
  const set = (row, value, label) => {
    row.querySelector(".contact-value").value = value;
    row.querySelector(".contact-label").value = label;
  };
  try {
    // A new client: two addresses and two numbers.
    click(h, '[data-page="clients"]');
    click(h, '[data-action="new"][data-id="clients"]');
    fill(h, "name", "Ambassade du Portugal");
    fill(h, "city", "Berne");
    set(rows("emails")[0], "secretariat@ambassade.test", "Secrétariat");
    click(h, '[data-action="contact-add"][data-id="emails"]');
    set(rows("emails")[1], "ambassadeur@ambassade.test", "Ambassadeur");
    click(h, '[data-action="contact-add"][data-id="phones"]');
    set(rows("phones")[0], "031 352 83 29", "Standard");
    click(h, '[data-action="contact-add"][data-id="phones"]');
    set(rows("phones")[1], "+41 79 111 22 33", "Mobile ambassadeur");
    submit(h);
    await flush();
    await flush();
    const req = h.requests.filter((r) => r.url.endsWith("/command")).pop();
    const payload = JSON.parse(req.opts.body).payload;
    assert.deepEqual(payload.emails, [
      { label: "Secrétariat", address: "secretariat@ambassade.test" },
      { label: "Ambassadeur", address: "ambassadeur@ambassade.test" },
    ]);
    assert.equal(payload.phones.length, 2);
    // The list shows the main address and « +1 »; the name opens the card with everything.
    assert.match(d.getElementById("content").textContent, /secretariat@ambassade\.test\s*\+1/);
    const link = [...d.querySelectorAll('[data-action="client-card"]')].find((b) => b.textContent === "Ambassade du Portugal");
    link.click();
    const card = d.querySelector(".client-card").textContent;
    assert.match(card, /ambassadeur@ambassade\.test/);
    assert.match(card, /Mobile ambassadeur/);
    assert.match(card, /\+41 79 111 22 33/);
    assert.ok(d.querySelector('.client-card a[href="tel:+41791112233"]'));
    // Edit: the ambassador becomes the main address, the standard number is removed.
    click(h, '.client-card [data-action="client-edit"]');
    assert.equal(rows("emails").length, 2);
    rows("emails")[1].querySelector('[data-action="contact-main"]').click();
    assert.equal(rows("emails")[0].querySelector(".contact-value").value, "ambassadeur@ambassade.test");
    assert.ok(rows("emails")[0].querySelector(".contact-main"));
    rows("phones")[0].querySelector('[data-action="contact-remove"]').click();
    submit(h);
    await flush();
    await flush();
    const saved = JSON.parse(h.requests.filter((r) => r.url.endsWith("/command")).pop().opts.body).payload;
    assert.equal(saved.emails[0].address, "ambassadeur@ambassade.test");
    assert.deepEqual(saved.phones, [{ label: "Mobile ambassadeur", number: "+41 79 111 22 33" }]);
    // The older client (one e-mail, one number) opens with them in the lists.
    click(h, '[data-action="client-edit"]');
    assert.equal(rows("emails")[0].querySelector(".contact-value").value, "contact@test.invalid");
    assert.equal(rows("phones")[0].querySelector(".contact-value").value, "021 000 00 00");
  } finally {
    h.close();
  }
});
test("billing address and work sites: client form, card, new project and new quote", async () => {
  const h = await setup("admin", false, false, (d) => {
    Object.assign(d.clients[0], { email: "contact@test.invalid", street: "Weltpoststrasse", buildingNumber: "20", zip: "3015", city: "Berne", country: "CH" });
  });
  const d = h.w.document;
  try {
    click(h, '[data-page="clients"]');
    click(h, '[data-action="client-edit"]');
    // The client's address is shown as the billing address; the work sites come after.
    const billing = d.querySelector("#entityForm .address-block");
    assert.match(billing.querySelector("legend").textContent, /Adresse de facturation/);
    assert.ok(billing.contains(d.getElementById("f_street")) && billing.contains(d.getElementById("f_city")));
    assert.equal(d.querySelectorAll("[data-site-row]").length, 0);
    click(h, '[data-action="site-add"]');
    const row = d.querySelector("[data-site-row]");
    row.querySelector(".site-label").value = "Résidence de l’ambassadeur";
    row.querySelector(".site-street").value = "Elfenstrasse 3";
    row.querySelector(".site-zip").value = "3006";
    row.querySelector(".site-city").value = "Berne";
    submit(h);
    await flush();
    await flush();
    const saved = JSON.parse(h.requests.filter((r) => r.url.endsWith("/command")).pop().opts.body).payload;
    assert.deepEqual(saved.sites, [{ label: "Résidence de l’ambassadeur", street: "Elfenstrasse 3", zip: "3006", city: "Berne" }]);
    // The card: both addresses, each with « Y aller ».
    d.querySelector('[data-action="client-card"]').click();
    const card = d.querySelector(".client-card");
    assert.match(card.textContent, /Adresse de facturation.*Weltpoststrasse 20, 3015 Berne/s);
    assert.match(card.textContent, /Résidence de l’ambassadeur · Elfenstrasse 3, 3006 Berne/);
    assert.ok(card.querySelector('[data-action="go-to"][data-id="Elfenstrasse 3, 3006 Berne"]'));
    click(h, '[data-action="close-modal"]');
    // The list's « Y aller » goes where the work is done.
    assert.ok(d.querySelector('#content [data-action="go-to"][data-id="Elfenstrasse 3, 3006 Berne"]'));
    // A new project for this client starts at the work site; the billing address is offered too.
    click(h, '[data-page="projects"]');
    click(h, '[data-action="new"][data-id="projects"]');
    const select = d.getElementById("f_clientId");
    select.value = select.querySelector("option").value;
    select.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    assert.equal(d.getElementById("f_address").value, "Elfenstrasse 3, 3006 Berne");
    assert.deepEqual([...d.querySelectorAll("#f_addressChoices option")].map((o) => o.value), ["Elfenstrasse 3, 3006 Berne", "Weltpoststrasse 20, 3015 Berne"]);
    click(h, '[data-action="close-modal"]');
    // A new quote: « Lieu d’intervention » filled with the work site.
    click(h, '[data-page="quotes"]');
    click(h, '[data-action="new"]');
    const quoteClient = d.getElementById("f_clientId");
    quoteClient.value = [...quoteClient.options].find((o) => !o.disabled && o.value).value;
    quoteClient.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    assert.equal(d.getElementById("f_site").value, "Elfenstrasse 3, 3006 Berne");
    // Typed by hand: kept when the client changes again.
    d.getElementById("f_site").value = "Chantier provisoire";
    d.getElementById("f_site").dispatchEvent(new h.w.Event("input", { bubbles: true }));
    quoteClient.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    assert.equal(d.getElementById("f_site").value, "Chantier provisoire");
  } finally {
    h.close();
  }
});
test("client edit is prefilled and saves contact changes from the list", async () => {
  const h = await setup("admin", false, false, (d) => {
    Object.assign(d.clients[0], {
      email: "contact@test.invalid",
      city: "Nyon",
    });
  });
  try {
    click(h, '[data-page="clients"]');
    click(h, '[data-action="client-edit"]');
    assert.equal(h.w.document.getElementById("f_city").value, "Nyon");
    fill(h, "city", "Lausanne");
    submit(h);
    await flush();
    await flush();
    assert.match(h.w.document.body.textContent, /Lausanne/);
  } finally {
    h.close();
  }
});


test("an expense is entered with its VAT choice, then corrected from the list", async () => {
  const h = await setup("admin");
  const doc = h.w.document;
  const choose = (mode) => {
    const radio = doc.querySelector(`#entityForm [name="vatMode"][value="${mode}"]`);
    radio.checked = true;
    radio.dispatchEvent(new h.w.Event("change", { bubbles: true }));
  };
  try {
    click(h, '[data-page="expenses"]');
    click(h, '[data-action="new"][data-id="expenses"]');
    // The VAT choice comes right after the amount, before the date.
    const names = [...doc.querySelectorAll("#entityForm [name]")].map((x) => x.name);
    assert.ok(names.indexOf("vatMode") === names.indexOf("amount") + 1);
    assert.ok(names.indexOf("date") > names.indexOf("vatRate"));
    assert.equal(doc.querySelector('#entityForm [name="vatMode"]:checked').value, "included");
    fill(h, "company", "home");
    fill(h, "supplier", "Elektro");
    fill(h, "project", "p1");
    fill(h, "amount", "1000");
    choose("excluded");
    assert.match(doc.querySelector("label[for=f_amount]").textContent, /hors TVA/);
    assert.match(doc.getElementById("expenseVatPreview").textContent, /Hors TVA.*1.?000\.00.*TVA 8,1 %.*81\.00.*Total payé.*1.?081\.00/);
    choose("none");
    assert.equal(doc.getElementById("f_vatRate").hidden, true);
    assert.match(doc.getElementById("expenseVatPreview").textContent, /sans TVA/);
    choose("excluded");
    assert.equal(doc.getElementById("f_vatRate").hidden, false);
    submit(h);
    await flush();
    await flush();
    assert.equal(doc.getElementById("modalWrap").classList.contains("hidden"), true, doc.getElementById("formError")?.textContent);
    let body = JSON.parse(h.requests.filter((r) => r.opts.method === "POST").at(-1).opts.body);
    assert.equal(body.payload.vatMode, "excluded");
    assert.equal(body.payload.vatRate, "8.1");
    // In the list: the project's name, the amount paid and the VAT.
    assert.match(doc.body.textContent, /Project/);
    assert.match(doc.body.textContent, /1.?081\.00/);
    assert.match(doc.body.textContent, /8,1 %/);
    // Corrected: the form opens filled in (amount excluding VAT, as entered).
    click(h, '[data-action="expense-edit"]');
    assert.equal(doc.getElementById("modalTitle").textContent, "Modifier la dépense");
    assert.equal(doc.getElementById("f_supplier").value, "Elektro");
    assert.equal(doc.getElementById("f_amount").value, "1000");
    assert.equal(doc.querySelector('#entityForm [name="vatMode"]:checked').value, "excluded");
    assert.equal(doc.getElementById("f_project").value, "p1");
    fill(h, "supplier", "Elektro SA");
    fill(h, "amount", "1081");
    choose("included");
    submit(h);
    await flush();
    await flush();
    body = JSON.parse(h.requests.filter((r) => r.opts.method === "POST").at(-1).opts.body);
    assert.equal(body.action, "expense.update");
    assert.match(doc.body.textContent, /Elektro SA/);
    assert.match(doc.body.textContent, /1.?081\.00/);
  } finally {
    h.close();
  }
});

test("the project sheet groups information and actions; a file is added straight into the project", async () => {
  const h = await setup("admin", false, false, (d) => {
    Object.assign(d.projects[0], { address: "Rue du Lac 1, 1260 Nyon", start: "2026-11-01", end: "2026-12-01", status: "En cours", progress: 40, description: "Pose de la cuisine" });
    d.documents = [
      { id: "doc1", name: "plan.pdf", mime: "application/pdf", project: "p1", company: "home", uploadedBy: 1, size: 2048 },
      { id: "img1", name: "avant.jpg", mime: "image/jpeg", project: "p1", company: "home", uploadedBy: 1, size: 4096 },
    ];
    d.expenses = [{ id: "x1", company: "home", project: "p1", supplier: "Brico", amount: 108.1, amountHT: 100, vat: 8.1, vatRate: 8.1, vatMode: "included", date: "2026-11-02" }];
  });
  const doc = h.w.document;
  try {
    click(h, '[data-page="projects"]');
    click(h, '[data-action="project"][data-id="p1"]');
    const sheet = doc.querySelector("#modalBody .pj-sheet");
    assert.ok(sheet, "the sheet is shown");
    assert.equal(doc.getElementById("modalTitle").textContent, "Project");
    assert.equal(sheet.querySelector(".pj-progress progress").value, 40);
    // One row of actions, each a separate tile.
    for (const selector of ['[data-pro-action="project-central"]', '[data-action="chat-create-project"]', '[data-action="go-to"]', '[data-action="project-edit"]'])
      assert.ok(sheet.querySelector(".pj-actions " + selector), "missing action " + selector);
    // « Ajouter au chantier »: photos, documents, purchases.
    for (const action of ["project-photos", "project-docs", "project-purchase"]) assert.ok(sheet.querySelector(`.pj-add [data-action="${action}"]`), "missing " + action);
    // Photos as thumbnails, other files in a list, purchases with their amount.
    assert.ok(sheet.querySelector('.pj-photos img[data-doc-thumb="img1"]'));
    assert.equal(sheet.querySelectorAll(".pj-photos li").length, 1);
    assert.match(sheet.textContent, /Brico/);
    assert.ok(sheet.querySelector('[data-action="expense-edit"][data-id="x1"][data-project="p1"]'));
    assert.match(sheet.querySelector(".pj-infos").textContent, /Client.*Rue du Lac 1.*01\.11\.2026.*Employee/s);
    assert.match(sheet.querySelector(".pj-description").textContent, /Pose de la cuisine/);
    assert.ok(sheet.querySelector('.pj-list [data-action="download"][data-id="doc1"]'));
    assert.ok(sheet.querySelector('.pj-list [data-action="record-delete"][data-id="documents:doc1"]'));
    assert.ok(sheet.querySelector('.pj-photos [data-action="record-delete"][data-id="documents:img1"]'));
    // Deleting the project is set apart at the bottom.
    assert.ok(sheet.querySelector('.pj-danger [data-action="project-delete"]'));
    assert.equal(sheet.querySelector(".pj-actions [data-action='project-delete']"), null);
    // « Photos »: several at once, filed in this project, then back to the sheet.
    click(h, '.pj-add [data-action="project-photos"]');
    let form = doc.getElementById("entityForm");
    assert.equal(form.dataset.kind, "project-files");
    assert.equal(form.elements.project.value, "p1");
    assert.equal(doc.getElementById("f_files").multiple, true);
    assert.equal(doc.getElementById("f_files").accept, "image/*");
    assert.equal(form.dataset.returnProject, "p1");
    submit(h);
    await flush();
    assert.match(doc.getElementById("formError").textContent, /au moins un fichier/);
    // « Achat »: the expense form with the project chosen and a place for the receipt.
    click(h, '[data-action="close-modal"]');
    click(h, '[data-action="project"][data-id="p1"]');
    click(h, '.pj-add [data-action="project-purchase"]');
    form = doc.getElementById("entityForm");
    assert.equal(form.dataset.kind, "expenses");
    assert.equal(doc.getElementById("f_project").value, "p1");
    assert.equal(doc.getElementById("f_company").value, "home");
    assert.ok(doc.getElementById("f_receipt"));
    assert.equal(form.dataset.returnProject, "p1");
    fill(h, "supplier", "Quincaillerie");
    fill(h, "amount", "54");
    submit(h);
    await flush();
    await flush();
    // Saved, and back on the project sheet with the purchase in it.
    assert.ok(doc.querySelector("#modalBody .pj-sheet"), "back on the sheet");
    assert.match(doc.querySelector("#modalBody .pj-sheet").textContent, /Quincaillerie/);
  } finally {
    h.close();
  }
});

test("on the project sheet an employee sees colleagues counted, and no management actions", async () => {
  const h = await setup("employee", false, false, (d) => {
    d.employees.push({ id: "e2", name: "Hidden Colleague", company: "home", status: "Actif", vacation: 20 });
    d.projects[0].team = ["e1", "e2"];
    d.documents = [{ id: "doc1", name: "plan.pdf", project: "p1", company: "home", uploadedBy: 99 }];
  });
  const doc = h.w.document;
  try {
    click(h, '[data-page="projects"]');
    click(h, '[data-action="project"][data-id="p1"]');
    const sheet = doc.querySelector("#modalBody .pj-sheet");
    assert.ok(sheet);
    const team = sheet.querySelector(".pj-team").textContent;
    assert.doesNotMatch(team, /\be2\b/);
    if (!/Hidden Colleague/.test(team)) assert.match(team, /1 collègue/);
    assert.equal(sheet.querySelector('[data-action="project-edit"]'), null);
    assert.equal(sheet.querySelector('[data-action="project-delete"]'), null);
    assert.equal(sheet.querySelector('[data-action="record-delete"]'), null, "a file uploaded by someone else cannot be deleted");
    assert.ok(sheet.querySelector('[data-action="download"][data-id="doc1"]'));
  } finally {
    h.close();
  }
});

test("WhatsApp-style messaging renders conversations, bubbles and search", async () => {
  const h = await setup("admin", false, false, (d) => {
    d.messages = [
      {
        id: "m-in",
        senderId: 2,
        recipientId: 1,
        sender: "Contact",
        text: "Bonjour depuis le chantier",
        createdAt: "2026-09-26T18:00:00.000Z",
      },
      {
        id: "m-out",
        senderId: 1,
        recipientId: 2,
        sender: "Test User",
        text: "Bien reçu",
        createdAt: "2026-09-26T18:01:00.000Z",
      },
    ];
  });
  try {
    click(h, '[data-page="messages"]');
    const d = h.w.document;
    assert.ok(d.querySelector(".whatsapp-chat"));
    assert.equal(d.querySelectorAll(".chat-contact").length, 1);
    assert.equal(
      d.querySelector(".chat-header-person strong").textContent,
      "Contact",
    );
    assert.equal(d.querySelectorAll(".chat-thread .message").length, 2);
    assert.equal(d.querySelectorAll(".chat-thread .message.mine").length, 1);
    assert.equal(d.querySelectorAll(".chat-thread .message.theirs").length, 1);
    assert.match(
      d.querySelector(".chat-preview").textContent,
      /Vous : Bien reçu/,
    );
    const search = d.getElementById("conversationSearch");
    search.value = "zzz";
    search.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    assert.equal(d.querySelector(".chat-contact").hidden, true);
    search.value = "contact";
    search.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    assert.equal(d.querySelector(".chat-contact").hidden, false);
    await flush();
    await flush();
  } finally {
    h.close();
  }
});

test("message drafts survive reply, attachment, refresh and conversation changes", async () => {
  const h = await setup("admin", false, false, (d) => {
    d.messages = [
      {
        id: "reply-target",
        senderId: 2,
        recipientId: 1,
        sender: "Contact",
        text: "Bonjour",
        createdAt: new Date().toISOString(),
      },
    ];
  });
  try {
    h.contacts.push({ id: 3, name: "Second contact", role: "manager" });
    h.contacts[0].photo = "data:image/png;base64,cGhvdG8=";
    await h.w.SGOChatCore.refresh();
    click(h, '[data-page="messages"]');
    const d = h.w.document;
    assert.ok(d.querySelector("#msg-reply-target img.message-avatar"));
    d.getElementById("messageText").value = "Brouillon privé <bonjour>";
    d.getElementById("messageText").focus();
    d.getElementById("messageText").setSelectionRange(4, 8);
    click(h, '[data-action="chat-reply"]');
    assert.equal(
      d.getElementById("messageText").value,
      "Brouillon privé <bonjour>",
    );
    h.w.SGOChatCore.setAttachmentDraft({ name: "document.pdf", kind: "file" });
    await h.w.SGOChatCore.refresh();
    assert.equal(
      d.getElementById("messageText").value,
      "Brouillon privé <bonjour>",
    );
    click(h, '[data-action="chat-select"][data-id="direct:3"]');
    assert.equal(d.getElementById("messageText").value, "");
    assert.equal(h.w.SGOChatCore.getAttachmentDraft(), null);
    d.getElementById("messageText").value = "Autre brouillon";
    h.w.SGOChatCore.selectConversation("direct:2");
    assert.equal(
      d.getElementById("messageText").value,
      "Brouillon privé <bonjour>",
    );
    h.w.SGOChatCore.selectConversation("direct:3");
    assert.equal(d.getElementById("messageText").value, "Autre brouillon");
    await flush();
  } finally {
    h.close();
  }
});

test("async encryption cannot double-send or clear another conversation draft", async () => {
  const h = await setup();
  try {
    h.contacts.push({ id: 3, name: "Second contact", role: "manager" });
    await h.w.SGOChatCore.refresh();
    click(h, '[data-page="messages"]');
    const d = h.w.document;
    d.getElementById("messageText").value = "À envoyer";
    let release,
      preparations = 0;
    h.w.SGOMessagingSuite = {
      prepareOutgoingMessage: async (payload) => {
        preparations++;
        await new Promise((resolve) => {
          release = resolve;
        });
        return payload;
      },
    };
    const send = () =>
      d
        .getElementById("messageForm")
        .dispatchEvent(
          new h.w.Event("submit", { bubbles: true, cancelable: true }),
        );
    send();
    send();
    assert.equal(preparations, 1);
    assert.equal(d.getElementById("messageText").readOnly, true);
    h.w.SGOChatCore.selectConversation("direct:3");
    // A previously saved draft in another conversation must survive the first send.
    d.getElementById("messageText").value =
      "Brouillon de la seconde conversation";
    release();
    await flush();
    await flush();
    const sends = h.requests.filter(
      (r) => r.url.endsWith("/messages") && r.opts.method === "POST",
    );
    assert.equal(sends.length, 1);
    assert.equal(JSON.parse(sends[0].opts.body).payload.recipientId, "2");
    assert.equal(
      d.getElementById("messageText").value,
      "Brouillon de la seconde conversation",
    );
    h.w.SGOChatCore.selectConversation("direct:2");
    assert.equal(d.getElementById("messageText").value, "");
    assert.equal(d.getElementById("messageText").readOnly, false);
  } finally {
    h.close();
  }
});

test("failed message send retains text and allows retry", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="messages"]');
    const d = h.w.document;
    d.getElementById("messageText").value = "À conserver";
    h.failure = 500;
    const send = () =>
      d
        .getElementById("messageForm")
        .dispatchEvent(
          new h.w.Event("submit", { bubbles: true, cancelable: true }),
        );
    send();
    await flush();
    await flush();
    assert.equal(d.getElementById("messageText").value, "À conserver");
    assert.equal(d.getElementById("messageText").readOnly, false);
    assert.match(
      d.getElementById("formError").textContent,
      /Test save failure/,
    );
    h.failure = null;
    send();
    await flush();
    await flush();
    assert.equal(d.getElementById("messageText").value, "");
  } finally {
    h.close();
  }
});

test("late attachment reads never move files to a different conversation", async () => {
  const h = await setup();
  try {
    h.contacts.push({ id: 3, name: "Second contact", role: "manager" });
    await h.w.SGOChatCore.refresh();
    click(h, '[data-page="messages"]');
    const d = h.w.document;
    let reader;
    h.w.FileReader = class {
      constructor() {
        reader = this;
      }
      readAsDataURL() {}
    };
    const input = d.getElementById("chatFile");
    Object.defineProperty(input, "files", {
      value: [new h.w.File(["test"], "test.txt", { type: "text/plain" })],
    });
    input.dispatchEvent(new h.w.Event("change", { bubbles: true }));
    h.w.SGOChatCore.selectConversation("direct:3");
    reader.result = "data:text/plain;base64,dGVzdA==";
    reader.onload();
    await flush();
    assert.equal(h.w.SGOChatCore.getAttachmentDraft(), null);
    assert.equal(h.w.SGOChatCore.getConversation().key, "direct:3");
  } finally {
    h.close();
  }
});

test("switching conversation while microphone permission is pending releases the stream", async () => {
  const h = await setup();
  try {
    h.contacts.push({ id: 3, name: "Second contact", role: "manager" });
    await h.w.SGOChatCore.refresh();
    click(h, '[data-page="messages"]');
    let release,
      stopped = 0,
      recorders = 0;
    Object.defineProperty(h.w.navigator, "mediaDevices", {
      value: {
        getUserMedia: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      },
    });
    h.w.MediaRecorder = class {
      constructor() {
        recorders++;
      }
    };
    click(h, '[data-action="chat-voice"]');
    h.w.SGOChatCore.selectConversation("direct:3");
    release({ getTracks: () => [{ stop: () => stopped++ }] });
    await flush();
    assert.equal(stopped, 1);
    assert.equal(recorders, 0);
    assert.equal(h.w.SGOChatCore.getAttachmentDraft(), null);
  } finally {
    h.close();
  }
});


test("conversation search and focus survive background refresh", async () => {
  const h = await setup();
  try {
    click(h, '[data-page="messages"]');
    const d = h.w.document, search = d.getElementById("conversationSearch");
    search.value = "inexistant";
    search.focus();
    search.setSelectionRange(2, 4);
    search.dispatchEvent(new h.w.Event("input", { bubbles: true }));
    await h.w.SGOChatCore.refresh();
    assert.equal(d.getElementById("conversationSearch").value, "inexistant");
    assert.equal(d.activeElement, d.getElementById("conversationSearch"));
    assert.equal(d.activeElement.selectionStart, 2);
    assert.equal(d.querySelector(".chat-contact").hidden, true);
  } finally { h.close(); }
});

test("automatic refresh keeps the AI assistant page and anything being typed", async () => {
  const h = await setup();
  try {
    const d = h.w.document;
    const mark = () => {
      const el = d.createElement("div");
      el.id = "keep-me";
      d.getElementById("content").append(el);
    };
    // Pilotage hosts the AI assistant: a background refresh must not rebuild it.
    click(h, '[data-page="pilotage"]');
    mark();
    await h.w.SGOChatCore.backgroundRefresh();
    await flush();
    assert.ok(d.getElementById("keep-me"), "pilotage was rebuilt by a background refresh");

    // A data page is still refreshed in the background...
    click(h, '[data-page="invoices"]');
    mark();
    await h.w.SGOChatCore.backgroundRefresh();
    await flush();
    assert.equal(d.getElementById("keep-me"), null, "invoices should be refreshed");

    // ...unless the user is typing in it.
    mark();
    const input = d.createElement("input");
    d.getElementById("content").append(input);
    input.focus();
    await h.w.SGOChatCore.backgroundRefresh();
    await flush();
    assert.ok(d.getElementById("keep-me"), "a page being typed in was rebuilt");

    // An explicit refresh (button or after an action) still rebuilds the page.
    await h.w.SGOChatCore.refresh();
    await flush();
    assert.equal(d.getElementById("keep-me"), null);
  } finally {
    h.close();
  }
});

test("a régie's space: its interventions and owners, an intervention asked from a managed building", async () => {
  const h = await setup("client", false, false, (d) => {
    d.clients = [
      { id: "c1", name: "Régie Léman", type: "Régie", company: "home", sites: [{ label: "Les Tilleuls", street: "Avenue des Tilleuls 12", zip: "1004", city: "Lausanne" }] },
      { id: "c2", name: "PPE Les Cèdres", company: "home", regieId: "c1", street: "Chemin des Cèdres", buildingNumber: "3", zip: "1010", city: "Lausanne" },
      { id: "c3", name: "Autre client", company: "home", street: "Rue Centrale", buildingNumber: "8", zip: "1005", city: "Lausanne" },
    ];
    d.projects = [
      { id: "p1", kind: "repair", clientId: "c2", company: "home", title: "Dépannage", address: "Chemin des Cèdres 3, 1010 Lausanne", status: "Terminé", team: [], progress: 100, repair: { problem: "Lumière cage d’escalier", unit: "2e", residentName: "M. Favre", signedAt: "2026-11-24T09:00:00Z", signerName: "M. Favre", work: "Minuterie changée", documentId: "" } },
      { id: "p2", clientId: "c3", company: "home", title: "Chantier d’un autre client", status: "En cours", team: [], progress: 10 },
    ];
  });
  const d = h.w.document;
  try {
    assert.match(d.querySelector(".workspace-welcome").textContent, /Espace régie · Régie Léman/);
    const rows = [...d.querySelectorAll(".rg-list li")].map((li) => li.textContent);
    assert.equal(rows.length, 1);
    assert.match(rows[0], /Chemin des Cèdres 3[\s\S]*PPE Les Cèdres[\s\S]*Terminé/);
    assert.doesNotMatch(d.body.textContent, /Autre client|Chantier d’un autre client/, "nothing of a client it does not manage");
    assert.match(d.querySelector(".rg-owners").textContent, /PPE Les Cèdres/);
    // From the owner's line: its building is chosen; « Autre adresse… » is offered.
    d.querySelector('.rg-owners [data-action="regie-request"][data-id="c2"]').click();
    const where = d.getElementById("rgAddress");
    assert.equal(where.value, "Chemin des Cèdres 3, 1010 Lausanne");
    assert.deepEqual([...where.options].map((o) => o.value).slice(1), ["Avenue des Tilleuls 12, 1004 Lausanne", "Chemin des Cèdres 3, 1010 Lausanne", "__other"]);
    fill(h, "unit", "1er gauche");
    fill(h, "residentName", "Mme Keller");
    fill(h, "problem", "Plus de courant dans la cuisine");
    d.querySelector('#entityForm [name="urgent"]').checked = true;
    submit(h);
    for (let i = 0; i < 20 && d.querySelectorAll(".rg-list li").length < 2; i++) await flush();
    const sent = h.requests.filter((r) => r.opts.method === "POST" && r.url.endsWith("/command")).map((r) => JSON.parse(r.opts.body));
    assert.equal(sent.at(-1).action, "repair.request");
    assert.deepEqual(
      { address: sent.at(-1).payload.address, urgent: sent.at(-1).payload.urgent, unit: sent.at(-1).payload.unit },
      { address: "Chemin des Cèdres 3, 1010 Lausanne", urgent: true, unit: "1er gauche" },
    );
    const top = d.querySelector(".rg-list li").textContent;
    assert.match(top, /Urgent[\s\S]*Chemin des Cèdres 3[\s\S]*Demande reçue/);
    // The finished repair opens on the régie's sheet (not the team's).
    d.querySelector('[data-action="regie-repair"][data-id="p1"]').click();
    assert.match(d.querySelector(".rg-sheet").textContent, /Minuterie changée/);
    assert.equal(d.querySelectorAll(".rg-steps li.done").length, 3, "done but no signed PDF yet");
  } finally {
    h.close();
  }
});

test("the home page is made of blocks one arranges: order, width, hidden ones", async () => {
  const h = await setup("admin", false, false, (d) => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich" }).format(new Date());
    d.planning = [{ id: "pl1", employeeId: "e1", project: "p1", date: day, start: "07:30", end: "12:00", company: "home" }];
  });
  const d = h.w.document;
  const order = () => [...d.querySelectorAll(".home-board > [data-block]")].map((x) => x.dataset.block + ":" + (x.classList.contains("home-wide") ? "wide" : "half"));
  try {
    assert.match(d.querySelector(".home-quick").textContent, /Que voulez-vous faire/);
    // As drawn in « Sousa One – Accueil »: figures, quick buttons, the latest quotes (two thirds)
    // with « À faire » and the planning beside them (one third each).
    assert.deepEqual(order().slice(0, 2), ["figures:wide", "quick:wide"]);
    // No quote yet: « À faire » and the planning share the line.
    assert.ok(order().includes("todo:half") && order().includes("today:half"), order().join());
    assert.match(d.querySelector(".home-today").textContent, /07:30[\s\S]*Project/);
    assert.match(d.querySelector(".home-today").textContent, /Cette semaine/);
    assert.ok(d.querySelector('.home-new-menu [data-action="new"][data-id="quotes"]'), "« Nouveau » offers a new quote");
    assert.doesNotMatch(d.querySelector(".home-todo").textContent, /prévue/, "today's work is in the planning block");
    click(h, '[data-action="home-customize"]');
    const row = (id) => d.querySelector(`#hcList [data-block="${id}"]`);
    row("today").querySelector('[data-action="hc-up"]').click();
    row("today").querySelector('[data-action="hc-up"]').click();
    row("today").querySelector('[data-action="hc-up"]').click();
    row("quick").querySelector(".hc-size").value = "half";
    assert.deepEqual([...row("quick").querySelectorAll(".hc-size option")].map((o) => o.value), ["wide", "large", "half", "small"]);
    row("figures").querySelector(".hc-show input").checked = false;
    click(h, '[data-action="hc-save"]');
    for (let i = 0; i < 20 && order()[0] !== "today:half"; i++) await flush();
    const sent = h.requests.filter((r) => r.url.endsWith("/layout") && r.opts.method === "POST").map((r) => JSON.parse(r.opts.body));
    assert.equal(sent.at(-1).scope, "home");
    assert.deepEqual(sent.at(-1).layout.order.slice(0, 4), ["figures", "more", "today", "quick"]);
    assert.deepEqual(sent.at(-1).layout.hidden, ["figures"]);
    assert.deepEqual(order().slice(0, 3), ["today:half", "quick:half", "todo:half"]);
    assert.match(d.querySelector(".home-todo").textContent, /À faire/);
  } finally {
    h.close();
  }
});
