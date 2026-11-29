"use strict";
process.env.JWT_SECRET="full-app-audit-secret-2026-long-enough";
const { openPage, offered } = require("./browser-nav.cjs");
const assert=require("node:assert/strict");
const bcrypt=require("bcryptjs");
const {chromium}=require("playwright");
const {database}=require("./database");
const {migrate}=require("../db");
const {createApp}=require("../server");
const {emptyState}=require("../domain");

const PASSWORD="Full-App-Audit-Password-2026";
let db,server,browser,base;

async function seed(){
  db=await database();
  await migrate(db);
  const hash=await bcrypt.hash(PASSWORD,4);
  const users=[
    ["audit-admin@test.invalid","admin","Audit Admin","group",null,null],
    ["audit-employee@test.invalid","employee","Audit Employee","home","e1",null],
    ["audit-client@test.invalid","client","Audit Client","home",null,"c1"],
  ];
  for(const [email,role,name,company,employeeId,clientId] of users)
    await db.query("INSERT INTO users(email,password_hash,role,name,avatar,company,employee_id,client_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [email,hash,role,name,"",company,employeeId,clientId]);
  const d=emptyState();
  d.employees=[{id:"e1",name:"Audit Employee",job:"Technicien",email:"audit-employee@test.invalid",phone:"+41 76 111 22 33",company:"home",companies:["home"],vacation:20,activity:100,status:"Actif"}];
  d.clients=[{id:"c1",name:"Audit Client",email:"audit-client@test.invalid",phone:"+41 79 111 22 33",city:"Lausanne",company:"home"}];
  // The admin handles this client's file (prepared the project): the client can write to them.
  const adminId=(await db.query("SELECT id FROM users WHERE email='audit-admin@test.invalid'")).rows[0].id;
  d.projects=[{id:"P-2026-001",title:"Chantier audit",clientId:"c1",company:"home",team:["e1"],status:"En cours",progress:35,budget:12000,cost:3500,createdBy:adminId}];
  d.time=[{id:"t1",employeeId:"e1",project:"P-2026-001",date:"2026-09-26",start:"08:00",end:"16:00",hours:8,status:"Validée"}];
  d.planning=[{id:"pl1",employeeId:"e1",project:"P-2026-001",date:"2026-09-28",start:"08:00",end:"17:00",location:"Lausanne",company:"home"}];
  d.absences=[{id:"a1",employeeId:"e1",type:"Vacances",from:"2026-10-05",to:"2026-10-06",days:2,status:"En attente"}];
  d.quotes=[{id:"D-2026-001",clientId:"c1",company:"home",title:"Devis audit",amount:1081,valid:"2026-10-15",status:"Envoyé",lines:[{description:"Travaux",quantity:1,unitPrice:1000}]}];
  d.invoices=[{id:"F-2026-001",clientId:"c1",company:"home",title:"Facture audit",amount:1081,paid:200,due:"2026-10-20",status:"Émise",lines:[{description:"Travaux",quantity:1,unitPrice:1000}]}];
  d.payments=[{id:"pay1",invoice:"F-2026-001",amount:200,date:"2026-09-26",method:"Virement",company:"home"}];
  d.expenses=[{id:"ex1",supplier:"s1",project:"P-2026-001",amount:120,date:"2026-09-25",company:"home"}];
  d.inventory=[{id:"inv1",sku:"CABLE-1",name:"Câble",stock:30,min:10,unit:"m",buy:2,sell:4,company:"home"}];
  d.suppliers=[{id:"s1",name:"Fournisseur audit",contact:"Mme Test",email:"supplier@test.invalid",phone:"+41 21 111 11 11",company:"home"}];
  d.vehicles=[{id:"v1",plate:"VD 123456",employeeId:"e1",brand:"Ford",model:"Transit",km:45000,service:"2026-12-01",company:"home"}];
  d.tools=[{id:"tool1",name:"Perceuse",serial:"AUDIT-001",employeeId:"e1",status:"En service",company:"home"}];
  d.maintenance=[{id:"m1",title:"Maintenance audit",clientId:"c1",frequency:"Mensuelle",next:"2026-10-15",amount:1200,company:"home"}];
  d.documents=[];
  await db.query("UPDATE app_state SET data=$1 WHERE id=1",[JSON.stringify(d)]);
  server=createApp(db).listen(0,"127.0.0.1");
  await new Promise(r=>server.once("listening",r));
  base="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true});
}
async function make(viewport){
  const context=await browser.newContext({viewport});
  const page=await context.newPage();
  const errors=[];
  page.on("pageerror",e=>errors.push("page:"+e.message));
  page.on("response",r=>{
    const p=new URL(r.url()).pathname;
    if(r.status()>=500) errors.push("http:"+r.status()+" "+p);
  });
  return {context,page,errors};
}
async function login(page,email){
  await page.goto(base,{waitUntil:"networkidle"});
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator('#loginForm button[type="submit"]').click();
  await page.locator("#app").waitFor({state:"visible"});
}
async function noOverflow(page,label){
  const x=await page.evaluate(()=>({w:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth}));
  assert.ok(x.doc<=x.w+2,label+" html overflow "+JSON.stringify(x));
  assert.ok(x.body<=x.w+2,label+" body overflow "+JSON.stringify(x));
}
async function visitAll(page, expectedPages, mobile=false){
  for(const key of expectedPages){
    await openPage(page,key);
    await page.waitForTimeout(80);
    assert.ok((await page.locator("#content").innerText()).trim().length>0,key+" empty");
    if(key==="settings") await page.locator(".account-profile-card").waitFor({timeout:10000});
    if(key==="messages") await page.locator(".whatsapp-chat").waitFor({timeout:10000});
    await noOverflow(page,(mobile?"mobile ":"desktop ")+key);
  }
}
(async()=>{
  let admin,employee,client;
  try{
    await seed();
    admin=await make({width:1440,height:900});
    await login(admin.page,"audit-admin@test.invalid");
    const adminPages=["dashboard","companies","employees","time","planning","absences","projects","clients","quotes","invoices","payments","expenses","inventory","suppliers","vehicles","tools","maintenance","documents","messages","reports","pilotage","audit","settings"];
    await visitAll(admin.page,adminPages,false);
    await openPage(admin.page,"suppliers");
    await admin.page.locator('.supplier-vendor').first().waitFor({state:'attached'});
    assert.equal(await admin.page.locator('.supplier-vendor').count(),3);
    // The search comes first.
    assert.ok(await admin.page.locator('#supplierSearch [name="q"]').isVisible());
    await admin.page.locator('#supplierCompany').selectOption('home');
    // Catalogues have their own tab; the search tab comes first.
    await admin.page.locator('[data-sp-tab="catalogs"]').click();
    await admin.page.locator('[data-import="em"]').waitFor();
    await admin.page.locator('#supplierEnable').click();
    await admin.page.waitForFunction(() => window.SGOChatCore.getState().suppliers.some(x => x.catalogVendor === 'em'));
    for (const [vendor,price] of [['em','10'],['sonepar','9']]) {
      await admin.page.locator('[data-import="'+vendor+'"]').click();
      await admin.page.locator('#supplierImportForm [name="source"]').fill('Test navigateur uniquement');
      const csv = 'reference;designation;ean;numero_e;unite;prix_chf_ht;prix_pour;conditionnement;type_prix;date_prix;valable_jusquau\nR1;Article test;4006381333931;;pcs;'+price+';1;1;net;'+new Date().toISOString().slice(0,10)+';\n';
      await admin.page.locator('#supplierImportForm [name="file"]').setInputFiles({name:'tarifs-test.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
      await admin.page.locator('#supplierImportForm [type="submit"]').click();
      await admin.page.waitForFunction(() => !document.querySelector('#supplierConfirm')?.disabled);
      await admin.page.locator('#supplierConfirm').click();
      await admin.page.locator('#supplierImportForm').waitFor({state:'detached'});
    }
    await admin.page.locator('[data-sp-tab="search"]').click();
    await admin.page.locator('#supplierSearch [name="vendor"]').selectOption('');
    await admin.page.locator('#supplierSearch [type="submit"]').click();
    await admin.page.locator('.supplier-best').waitFor();
    assert.match(await admin.page.locator('.supplier-best').innerText(),/Sonepar/);
    await admin.page.setViewportSize({width:390,height:844});
    await noOverflow(admin.page,'mobile fournisseurs avec tarifs');
    await admin.page.setViewportSize({width:1440,height:900});

    await openPage(admin.page,"projects");
    await admin.page.locator('[data-action="project"]').first().click();
    await admin.page.locator("#modalWrap:not(.hidden)").waitFor();
    assert.match(await admin.page.locator("#modalWrap").innerText(),/Chantier audit/);
    // The full sheet: tabs, hours with their status, the add bar.
    await admin.page.locator('#modalBody [data-pro-action="project-central"]').first().click();
    await admin.page.locator(".pf-sheet").waitFor({timeout:10000});
    assert.ok(await admin.page.locator('.pf-sheet .pj-add [data-action="project-photos"]').count());
    await admin.page.locator('.pf-tabs [data-project-tab="work"]').click();
    assert.ok(await admin.page.locator('[data-project-panel="work"]').isVisible());
    assert.match(await admin.page.locator('[data-project-panel="work"]').innerText(),/Audit Employee[\s\S]*8 h/);
    assert.equal(await admin.page.locator('[data-project-panel="overview"]').isVisible(),false);
    await noOverflow(admin.page,"fiche chantier complète");
    await admin.page.locator('[data-action="close-modal"]').click();

    await openPage(admin.page,"pilotage");
    await admin.page.locator(".ops-center").waitFor({timeout:10000});
    for(const tab of ["overview","p1","tasks","crm","stock","workorders","analytics","automations","integrations","p3","notifications"]){
      await admin.page.locator('[data-ops-tab="'+tab+'"]').click();
      await admin.page.waitForTimeout(120);
      await noOverflow(admin.page,"pilotage "+tab);
    }

    employee=await make({width:390,height:844});
    await login(employee.page,"audit-employee@test.invalid");
    const employeePages=["dashboard","time","planning","absences","projects","inventory","tools","documents","messages","pilotage","settings"];
    await visitAll(employee.page,employeePages,true);
    await openPage(employee.page,"pilotage");
    await employee.page.locator(".ops-center").waitFor({timeout:10000});
    assert.equal(await employee.page.locator('[data-ops-tab="crm"]').count(),0);
    assert.equal(await employee.page.locator('[data-ops-tab="analytics"]').count(),0);
    await employee.page.locator('[data-ops-tab="p1"]').click();
    await employee.page.waitForTimeout(200);
    await noOverflow(employee.page,"mobile pilotage p1");
    await employee.page.locator('[data-ops-tab="tasks"]').click();
    await noOverflow(employee.page,"mobile pilotage tasks");
    await employee.page.locator('[data-ops-tab="p3"]').click();
    await employee.page.waitForTimeout(150);
    await noOverflow(employee.page,"mobile pilotage p3");
    assert.equal(await offered(employee.page,"clients"),false);
    assert.equal(await offered(employee.page,"invoices"),false);

    client=await make({width:390,height:844});
    await login(client.page,"audit-client@test.invalid");
    const clientPages=["dashboard","projects","quotes","invoices","maintenance","documents","messages","settings"];
    await visitAll(client.page,clientPages,true);
    assert.equal(await offered(client.page,"employees"),false);
    assert.equal(await offered(client.page,"payments"),false);

    assert.deepEqual(admin.errors,[]);
    assert.deepEqual(employee.errors,[]);
    assert.deepEqual(client.errors,[]);
    console.log("FULL APP BROWSER PASS: admin desktop + employee/client mobile navigation, permissions, project modal, account center, messages, finance and no global overflow");
  } finally {
    for(const x of [admin,employee,client]) if(x?.context) await x.context.close();
    if(browser) await browser.close();
    if(server) await new Promise(r=>server.close(r));
    if(db) await db.end();
  }
})().catch(e=>{console.error("FULL APP BROWSER FAILED",e);process.exitCode=1;});
