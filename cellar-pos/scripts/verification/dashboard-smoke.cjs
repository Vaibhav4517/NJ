const { app, BrowserWindow } = require("electron");
const { createApp } = require("../../apps/cloud-api/api.cjs");
const { account } = require("../../apps/cloud-api/users.cjs");
const fs = require("node:fs"),
  path = require("node:path");
const dir = fs.mkdtempSync(
  path.join(require("node:os").tmpdir(), "office-ui-"),
);
app.setPath("userData", dir);
let server;
async function run() {
  await app.whenReady();
  const stores = new Map(
    [1, 2, 3, 4, 5].map((i) => [
      "store" + i,
      {
        token: "test" + i,
        repository: {
          async overview() {
            if (i === 5) throw Error();
            return {
              sales: i === 1 ? 1 : 0,
              totalCents: i === 1 ? 1299 : 0,
              receipts:
                i === 1
                  ? [
                      {
                        register: "R1",
                        id: "operation",
                        receiptId: "abcd1234",
                        occurredAt: new Date(),
                        totalCents: 1299,
                      },
                    ]
                  : [],
              shifts: [],
              snapshot: {
                receivedAt: new Date(Date.now() - (i === 4 ? 180000 : 0)),
                pending: 0,
                lowStock:
                  i === 1
                    ? [{ name: "Lime soda", id: "P1", stock: 0, reorder: 5 }]
                    : [],
              },
            };
          },
        },
      },
    ]),
  );
  const password = require("node:crypto").randomUUID();
  const users = new Map([
    ["demo", await account("demo", "office", [...stores.keys()], password)],
  ]);
  server = createApp({
    stores,
    users,
    dist: path.resolve(__dirname, "../../dist/head-office"),
  }).listen(0, "127.0.0.1");
  await require("node:events").once(server, "listening");
  const win = new BrowserWindow({
    show: false,
    width: 1250,
    height: 900,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await win.loadURL("http://127.0.0.1:" + server.address().port);
  const js = (code) => win.webContents.executeJavaScript(code);
  async function wait(text) {
    for (let i = 0; i < 100; i++) {
      if (
        await js(
          "document.body.innerText.includes(" + JSON.stringify(text) + ")",
        )
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw Error(
      "Missing " + text + " in " + (await js("document.body.innerText")),
    );
  }
  await wait("Username");
  await js(
    `document.querySelector('[name=name]').value="demo";document.querySelector('[name=password]').value="${password}";document.querySelector('form').requestSubmit()`,
  );
  for (const value of [
    "Lime soda",
    "$12.99",
    "Stale",
    "Unavailable",
    "Store 5",
  ])
    await wait(value);
  await js("document.querySelectorAll('nav button')[1].click()");
  await wait("abcd1234");
  await js(
    "document.querySelector('select').value='store2';document.querySelector('form').requestSubmit()",
  );
  await wait("No recent receipts reported.");
  await js("document.querySelector('header button').click()");
  await wait("Username");
  console.log(
    "PASS sign in, five stores, stale and unavailable states, receipts, empty store filter and sign out",
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    server?.close();
    app.exit(process.exitCode || 0);
  });
