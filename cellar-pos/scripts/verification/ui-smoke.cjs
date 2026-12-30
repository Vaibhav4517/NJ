const { app, BrowserWindow } = require("electron");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto");
const { Secret, TOTP } = require("otpauth");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cellar-ui-"));
app.setPath("userData", dir);
process.env.POS_PORT = "0";
process.env.COUNTER_STORE_URL = "";
process.env.COUNTER_STORE_ID = "";
process.env.COUNTER_ID = "";
process.env.POS_ENABLE_LEGACY_SYNC = "false";
const secret = new Secret();
process.env.ADMIN_PASSWORD = randomUUID();
process.env.ADMIN_TOTP_SECRET = secret.base32;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lan = process.argv.includes("--lan");
let offline = false,
  interrupt = false,
  dropReceipt = false;
const submitted = [];
async function prepareLan() {
  const http = require("node:http");
  const accessToken = randomUUID();
  const store = await require("../../apps/store-server/src/api.cjs").start(
    fs.mkdtempSync(path.join(os.tmpdir(), "ui-store-")),
    {
      accessToken,
      storeIds: ["store1"],
      registers: ["R1"],
      port: 0,
      dist: null,
    },
  );
  // A test-only network hop lets us interrupt a real Electron request.
  const link = http.createServer(async (req, res) => {
    if (offline) return res.destroy();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.url.endsWith("/action/sale")) {
      submitted.push(JSON.parse(body).id);
      if (interrupt) {
        interrupt = false;
        offline = true;
        return res.destroy();
      }
    }
    const forward = http.request(
      store.origin + req.url,
      { method: req.method, headers: req.headers },
      (response) => {
        if (
          dropReceipt &&
          req.url.endsWith("/action/sale") &&
          response.statusCode === 200
        ) {
          dropReceipt = false;
          offline = true;
          response.resume();
          return res.destroy();
        }
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      },
    );
    forward.on("error", () => res.destroy());
    forward.end(body);
  });
  await new Promise((resolve) => link.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    COUNTER_STORE_ID: "store1",
    COUNTER_STORE_URL: "http://127.0.0.1:" + link.address().port,
    STORE_ACCESS_TOKEN: accessToken,
  });
  app.once("will-quit", () => {
    link.close();
    void store.stop();
  });
}
const timeout = setTimeout(() => {
  console.error("UI smoke timed out");
  app.exit(1);
}, 145000);
app.once("browser-window-created", (_, win) => {
  win.webContents.once("did-finish-load", async () => {
    const js = (code) => win.webContents.executeJavaScript(code);
    const has = async (code) => {
      for (let i = 0; i < 80; i++) {
        if (await js(code)) return;
        await wait(100);
      }
      const dialog = await js('document.querySelector("dialog h2")?.innerText');
      const message = await js(
        'document.querySelector(".buy [role=status]")?.innerText',
      );
      throw Error(
        "UI condition failed: " + code + " (dialog " + dialog + ") " + message,
      );
    };
    const click = async (label) => {
      const target =
        '[...document.querySelectorAll("button")].find(b=>!b.disabled && b.innerText.trim()===' +
        JSON.stringify(label) +
        ")";
      await has("!!(" + target + ")");
      await js(target + ".click()");
    };
    const input = async (name, value) =>
      js(
        'document.querySelector("input[name=' +
          name +
          ']").value=' +
          JSON.stringify(value),
      );
    try {
      await has('!!document.querySelector("input[name=username]")');
      await input("username", "admin");
      await input("password", process.env.ADMIN_PASSWORD);
      await input("code", new TOTP({ secret }).generate());
      await click("Sign in");
      await has('!!document.querySelector(".tile")');
      await wait(400);
      fs.writeFileSync(
        path.join(dir, "register.png"),
        (await win.webContents.capturePage()).toPNG(),
      );
      console.log("Register screenshot " + path.join(dir, "register.png"));
      if (lan)
        await has(
          'document.querySelector("aside").innerText.includes("Current")',
        );
      const choose = (selector, index) =>
        js(
          "(()=>{const el=document.querySelector(" +
            JSON.stringify(selector) +
            ");el.selectedIndex=" +
            index +
            ';el.dispatchEvent(new Event("change",{bubbles:true}))})()',
        );
      await click("Open shift");
      await input("cash", "50");
      await js('document.querySelector("dialog form").requestSubmit()');
      await has('!document.querySelector("dialog")');
      await js('document.querySelectorAll(".tile button b")[0].click()');
      await has('document.querySelector(".line select")?.options.length===3');
      await choose(".line select", 1);
      await has('document.querySelector(".line select").selectedIndex===1');
      await choose(".line select", 0);
      await has(
        '[...document.querySelectorAll("button")].some(b=>!b.disabled&&b.innerText.includes("F12"))',
      );
      await js(
        'window.dispatchEvent(new KeyboardEvent("keydown",{key:"F12"}))',
      );
      await has('!!document.querySelector("dialog fieldset")');
      await js('document.querySelector("input[name=age]")?.click()');
      if (lan) {
        await has(
          'document.querySelector("aside").innerText.includes("Cloud sync")',
        );
        offline = true;
        await has(
          'document.querySelector("dialog").innerText.includes("Checkout unavailable")',
        );
        await has('document.querySelector("dialog button.primary").disabled');
        await has(
          'document.querySelector("aside").innerText.includes("Stale")',
        );
        await has(
          'JSON.parse(localStorage.getItem("cart/store1/R1")).items.length === 1',
        );
        offline = false;
        await has('!document.querySelector("dialog button.primary").disabled');
        interrupt = true;
        await js(
          'const form = document.querySelector("dialog form"); form.requestSubmit(); form.requestSubmit()',
        );
        await has(
          'document.body.innerText.includes("Retry same sale") && document.body.innerText.includes("Checkout unavailable")',
        );
        if (submitted.length !== 1)
          throw Error("Unexpected duplicate submission");
        offline = false;
        await click("Retry same sale");
        await has('!!document.querySelector(".receipt + button:enabled")');
        if (submitted.length !== 2 || submitted[0] !== submitted[1])
          throw Error("Checkout UUID changed on retry");
        await has('!localStorage.getItem("cart/store1/R1/attempt")');
        await js('document.querySelector("button[aria-label=Close]").click()');
        await has('!document.querySelector("dialog")');
        await js('document.querySelectorAll(".tile button b")[0].click()');
        await has(
          '[...document.querySelectorAll("button")].some(b=>!b.disabled&&b.innerText.includes("F12"))',
        );
        await js(
          'window.dispatchEvent(new KeyboardEvent("keydown",{key:"F12"}))',
        );
        await has('!!document.querySelector("dialog fieldset")');
        await js('document.querySelector("input[name=age]")?.click()');
        dropReceipt = true;
        await click("Complete sale");
        await has(
          'document.body.innerText.includes("Retry same sale") && document.body.innerText.includes("Checkout unavailable")',
        );
        offline = false;
        await has('!!document.querySelector(".receipt + button:enabled")');
        if (submitted.length !== 3 || submitted[2] === submitted[1])
          throw Error("Lost receipt triggered another submission");
        console.log(
          "PASS LAN disconnect, local cart, reconnect, duplicate suppression, same-ID retry and lost receipt recovery",
        );
      } else await click("Complete sale");
      await has('!!document.querySelector(".receipt + button:enabled")');
      if ((await win.webContents.printToPDF({})).length < 1000)
        throw Error("Empty receipt PDF");
      await js('document.querySelector("button[aria-label=Close]").click()');
      if (lan) {
        offline = true;
        await has(
          'document.querySelector("aside").innerText.includes("Stale")',
        );
        await js(
          '(()=>{const q=document.querySelector(".register input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(q,"02001"); q.dispatchEvent(new Event("input",{bubbles:true}));})()',
        );
        await has('document.querySelectorAll(".tile").length===1');
        await click("Transactions");
        await has('document.querySelectorAll(".record").length===2');
        offline = false;
        await has(
          'document.querySelector("aside").innerText.includes("Current")',
        );
        console.log(
          "PASS cached barcode search and recent receipt history while disconnected",
        );
      }
      await click("Products");
      await has('!!document.querySelector("tbody tr")');
      await click("Edit");
      await has('document.querySelectorAll(".pack-row").length===3');
      await click("Add pack");
      await has('document.querySelectorAll(".pack-row").length===4');
      await js('document.querySelector("button[aria-label=Close]").click()');
      await click("Label");
      await choose(".label-inputs select", 1);
      await choose(".label-inputs select:last-child", 1);
      await has('document.querySelectorAll(".format-1 .label").length===3');
      await has('!!document.querySelector(".label svg rect")');
      if ((await win.webContents.printToPDF({})).length < 1000)
        throw Error("Empty label PDF");
      await js('document.querySelector("button[aria-label=Close]").click()');
      await click("Transactions");
      await has('!!document.querySelector(".record")');
      await click("Admin");
      await has('document.body.innerText.includes("Employees")');
      await click("Customers");
      await click("Add customer");
      await input("name", "Taylor QA");
      await input("phone", "5550101000");
      await click("Save customer");
      await has(
        '!document.querySelector("dialog") && document.body.innerText.includes("Taylor QA")',
      );
      await click("View");
      await has(
        'document.querySelector("dialog").innerText.includes("Lifetime")',
      );
      await js('document.querySelector("button[aria-label=Close]").click()');
      await click("Back office");
      await click("Vendor");
      await input("name", "Test distributor");
      await input("contact", "Accounts");
      await click("Save");
      await has(
        '!document.querySelector("dialog") && document.body.innerText.includes("Test distributor")',
      );
      await click("Vendor bill");
      await input("invoice", "QA-01");
      await input("due", "2027-01-15");
      await input("amount", "10.00");
      await click("Save");
      await click("Pay from drawer");
      await input("amount", "4.00");
      await click("Save");
      await has(
        'document.querySelector("dialog")?.innerText.includes("Print payout")',
      );
      await js('document.querySelector("button[aria-label=Close]").click()');
      await has('document.body.innerText.includes("Part paid")');
      if (lan) {
        await click("Vendors & Purchasing");
        await click("+ New Vendor");
        await input("name", "QA Warehouse");
        await click("Save vendor");
        await has('document.body.innerText.includes("QA Warehouse")');
        await click("+ New Purchase Order");
        await has('!!document.querySelector(".buy-options")');
        await js(`window.confirm=()=>true;
          const box=document.querySelector('.buy input[placeholder*=barcode]');
          box.value="01001";
          box.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))`);
        await has('!!document.querySelector(".buy input[aria-label$=rate]")');
        await js(`const field=document.querySelector(".buy input[aria-label$=rate]");
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,"12.50");
          field.dispatchEvent(new Event("input",{bubbles:true}))`);
        await click("Save draft");
        await click("Approve order");
        await has(
          '!!document.querySelector(".buy-print")?.innerText.includes("Approved")',
        );
        await js(
          '[...document.querySelectorAll(".buy button:not([aria-pressed])")].find(b=>b.innerText==="Receive Products").click()',
        );
        await click("Receive all remaining");
        await click("Confirm receiving");
        await has(
          'document.querySelector(".buy-print")?.innerText.includes("GRN-")',
        );
        await click("Verify Bill");
        await has('!!document.querySelector(".buy input[name=invoice]")');
        await input("invoice", "LAN-QA-1");
        await click("Verify bill");
        await has(
          'document.querySelector(".buy-print")?.innerText.includes("INV-")',
        );
        await click("Pay Vendor");
        await click("Record payment");
        await has(
          'document.querySelector(".buy-print")?.innerText.includes("PAY-")',
        );
        await click("Transactions");
        console.log(
          "PASS LAN vendor, approval, receiving, invoice and recorded ACH payment",
        );
      }
      await click("Customize");
      await has(
        'document.body.innerText.includes("Printer default") || !!document.querySelector("fieldset")',
      );
      if (lan) {
        await click("Register");
        await has('!!document.querySelector(".tile")');
        await click("Allocations");
        await has('!!document.querySelector("input[name=units]")');
        await input("units", "1");
        await click("Reserve units");
        await has(
          'document.querySelector(".allocations").innerText.includes("1 units available")',
        );
        await js('document.querySelector("button[aria-label=Close]").click()');
        offline = true;
        await click("Allocated cash");
        await has('!!document.querySelector(".allocations fieldset button")');
        await js(
          'document.querySelector(".allocations fieldset button").click()',
        );
        await click("Review cash total");
        await has('!!document.querySelector(".allocations input[name=cash]")');
        await js(
          'document.querySelector(".allocations input[name=age]")?.click()',
        );
        await click("Complete isolated cash sale");
        await has(
          'document.querySelector(".receipt")?.innerText.includes("Isolated cash sale")',
        );
        await js('document.querySelector("button[aria-label=Close]").click()');
        offline = false;
        await has(
          'document.querySelector("aside").innerText.includes("Current")',
        );
        await click("Allocations");
        await has(
          'document.querySelector(".allocations").innerText.includes("0 awaiting confirmation")',
        );
        await js('document.querySelector("button[aria-label=Close]").click()');
        console.log(
          "PASS allocation, isolated cash receipt and automatic acknowledgment",
        );
      }
      await click("Close shift");
      await input("cash", "50");
      await js('document.querySelector("dialog form").requestSubmit()');
      await has(
        'document.querySelector("dialog")?.innerText.includes("Print reconciliation")',
      );
      console.log(
        "PASS Electron login, shift, product, F12 cash checkout, receipt, catalog, transactions and employees",
      );
      clearTimeout(timeout);
      setTimeout(() => {
        console.error("Electron shutdown timed out");
        app.exit(1);
      }, 12000).unref();
      win.close();
    } catch (e) {
      console.error(e.message);
      app.exit(1);
    }
  });
});
(lan ? prepareLan() : Promise.resolve())
  .then(() => require("../../apps/counter/desktop/main.cjs"))
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
