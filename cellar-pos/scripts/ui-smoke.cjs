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
process.env.POS_ENABLE_LEGACY_SYNC = "false";
const secret = new Secret();
process.env.ADMIN_PASSWORD = randomUUID();
process.env.ADMIN_TOTP_SECRET = secret.base32;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const timeout = setTimeout(() => {
  console.error("UI smoke timed out");
  app.exit(1);
}, 50000);
app.once("browser-window-created", (_, win) => {
  win.webContents.once("did-finish-load", async () => {
    const js = (code) => win.webContents.executeJavaScript(code);
    const has = async (code) => {
      for (let i = 0; i < 80; i++) {
        if (await js(code)) return;
        await wait(100);
      }
      throw Error("UI condition failed: " + code);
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
      await click("Open shift");
      await input("cash", "50");
      await js('document.querySelector("dialog form").requestSubmit()');
      await has('!document.querySelector("dialog")');
      await js('document.querySelectorAll(".tile button b")[0].click()');
      await js(
        'window.dispatchEvent(new KeyboardEvent("keydown",{key:"F12"}))',
      );
      await has('!!document.querySelector("dialog fieldset")');
      await js('document.querySelector("input[name=age]")?.click()');
      await click("Complete sale");
      await has('!!document.querySelector(".receipt")');
      if ((await win.webContents.printToPDF({})).length < 1000)
        throw Error("Empty receipt PDF");
      await js('document.querySelector("button[aria-label=Close]").click()');
      await click("Products");
      await has('!!document.querySelector("tbody tr")');
      await click("Label");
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
      await input("name","Taylor QA");
      await input("phone","5550101000");
      await click("Save customer");
      await has('!document.querySelector("dialog") && document.body.innerText.includes("Taylor QA")');
      await click("View");
      await has('document.querySelector("dialog").innerText.includes("Lifetime")');
      await js('document.querySelector("button[aria-label=Close]").click()');
      await click("Back office");
      await click("Vendor");
      await input("name","Test distributor");
      await input("contact","Accounts");
      await click("Save");
      await has('!document.querySelector("dialog") && document.body.innerText.includes("Test distributor")');
      await click("Vendor bill");
      await input("invoice","QA-01");await input("due","2027-01-15");await input("amount","10.00");
      await click("Save");
      await click("Pay from drawer");await input("amount","4.00");await click("Save");
      await has('document.querySelector("dialog")?.innerText.includes("Print payout")');
      await js('document.querySelector("button[aria-label=Close]").click()');
      await has('document.body.innerText.includes("Part paid")');
      await click("Customize");
      await has('document.body.innerText.includes("Printer default") || !!document.querySelector("fieldset")');
      await click("Close shift");await input("cash","50");
      await js('document.querySelector("dialog form").requestSubmit()');
      await has('document.querySelector("dialog")?.innerText.includes("Print reconciliation")');
      console.log(
        "PASS Electron login, shift, product, F12 cash checkout, receipt, catalog, transactions and employees",
      );
      clearTimeout(timeout);
      app.quit();
    } catch (e) {
      console.error(e.message);
      app.exit(1);
    }
  });
});
require("../apps/counter/desktop/main.cjs");
