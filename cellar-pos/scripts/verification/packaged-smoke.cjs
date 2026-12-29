const { spawn } = require("node:child_process");
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { randomUUID } = require("node:crypto"),
  { Secret, TOTP } = require("otpauth");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "cellar-packaged-"),
  );
  const password = randomUUID(),
    secret = new Secret(),
    env = {
      ...process.env,
      POS_PORT: "0",
    COUNTER_STORE_URL: "",
      ADMIN_PASSWORD: password,
      ADMIN_TOTP_SECRET: secret.base32,
      POS_ENABLE_LEGACY_SYNC: "false",
    };
  delete env.ELECTRON_RUN_AS_NODE;
  const exe = path.resolve(
    __dirname,
    process.env.POS_PACKAGED_EXE || "../../release/win-unpacked/Cellar Counter.exe",
  );
  const child = spawn(
    exe,
    [
      "--user-data-dir=" + directory,
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
    ],
    { env, windowsHide: true, stdio: "ignore" },
  );
  let socket;
  try {
    let target;
    for (let i = 0; i < 120 && !target; i++) {
      if (child.exitCode != null)
        throw Error("Packaged application exited before startup");
      try {
        const port = (
          await fs.readFile(path.join(directory, "DevToolsActivePort"), "utf8")
        ).split(/\r?\n/)[0];
        const pages = await (
          await fetch("http://127.0.0.1:" + port + "/json")
        ).json();
        target = pages.find(
          (p) => p.type === "page" && p.url.startsWith("http://127.0.0.1:"),
        );
      } catch {}
      if (!target) await delay(250);
    }
    if (!target) throw Error("Packaged renderer did not become ready");
    await fs.access(path.join(directory, "store1.db"));
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    async function evaluate(expression) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("Packaged renderer timeout")),
          15000,
        );
        socket.onmessage = ({ data }) => {
          const m = JSON.parse(data);
          if (m.id !== 1) return;
          clearTimeout(timer);
          if (m.error || m.result.exceptionDetails)
            reject(
              Error(
                m.error?.message ||
                  m.result.exceptionDetails?.exception?.description?.split(
                    "\n",
                  )[0] ||
                  "Packaged renderer operation failed",
              ),
            );
          else resolve(m.result.result.value);
        };
        socket.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      });
    }
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      ready = await evaluate(
        'location.protocol==="http:" && !!document.querySelector("input[name=username]")',
      );
      if (!ready) await delay(100);
    }
    if (!ready)
      throw Error(
        "Packaged login screen unavailable: " +
          (await evaluate(
            'document.title+" "+document.body.innerText.slice(0,250)',
          )),
      );
    const result = await evaluate(`(async()=>{
      const post=async(path,body)=>{const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(path+" "+r.status+" "+(await r.text()).slice(0,120));return r.json();};
      await post("/api/login",${JSON.stringify({ username: "admin", store: "store1", register: "R1", password, code: new TOTP({ secret }).generate() })});
      const action=(kind,data)=>post("/api/store1/R1/action/"+kind,{id:crypto.randomUUID(),data});
      await action("open",{opening:5000});
      const sale=await action("sale",{items:[{id:"P1",qty:1}],ageVerified:true,method:"Cash",received:4000});
      return {total:sale.total,change:sale.change};
    })()`);
    if (result.total !== 3198 || result.change !== 802)
      throw Error("Unexpected packaged receipt amounts");
    console.log(
      "PASS packaged executable initialized isolated SQLite and recorded a $31.98 sale with $8.02 change",
    );
    socket.send(
      JSON.stringify({
        id: 2,
        method: "Runtime.evaluate",
        params: { expression: "window.close()" },
      }),
    );
  } finally {
    socket?.close();
    for (let i = 0; i < 20 && child.exitCode == null; i++) await delay(100);
    if (child.exitCode == null) child.kill();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
