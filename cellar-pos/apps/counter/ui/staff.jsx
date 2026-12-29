import React, { useState, useEffect } from "react";
import { api, Input, Check } from "./shared";

export function Login({ onLogin }) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [config, setConfig] = useState(null);
  const [connectionError, setConnectionError] = useState("");
  useEffect(() => {
    let stopped = false,
      timer;
    async function connect() {
      try {
        const current = await api("/api/config");
        if (!stopped) {
          setConfig(current);
          setConnectionError("");
        }
      } catch (e) {
        if (!stopped) {
          setConfig(null);
          setConnectionError(e.message + " Retrying automatically.");
        }
      } finally {
        if (!stopped) timer = setTimeout(connect, 4000);
      }
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return (
    <main className="signin">
      <form
        className="panel"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !config || connectionError) return;
          setError("");
          setBusy(true);
          try {
            onLogin(
              await api(
                "/api/login",
                Object.fromEntries(new FormData(e.currentTarget)),
              ),
            );
          } catch (err) {
            if (!err.status || err.status >= 502)
              setConnectionError(err.message);
            else setError(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1>Open register</h1>
        <small role="status">
          {config && !connectionError
            ? "Store server connected"
            : "Connecting to store server..."}
        </small>
        <label>
          Store
          <select name="store">
            {config?.stores.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <label>
          Register
          <select name="register">
            {config?.registers.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <Input
          label="Username"
          name="username"
          required
          autoFocus
          autoComplete="username"
        />
        <Input
          label="Password"
          name="password"
          required
          type="password"
          autoComplete="current-password"
        />
        <Input
          label="Administrator authenticator code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
        />
        {(connectionError || error) && (
          <p role="alert">{connectionError || error}</p>
        )}
        <button
          className="primary"
          disabled={busy || !config || !!connectionError}
        >
          Sign in
        </button>
      </form>
    </main>
  );
}

export function Staff() {
  const [registers, setRegisters] = useState([]);
  useEffect(() => {
    api("/api/config")
      .then((x) => setRegisters(x.registers))
      .catch(() => {});
  }, []);
  const [users, setUsers] = useState([]),
    [user, edit] = useState({}),
    [feedback, setFeedback] = useState("");
  const refresh = () => api("/api/staff").then(setUsers);
  useEffect(() => {
    refresh().catch((e) => setFeedback(e.message));
  }, []);
  return (
    <section>
      <h2>Employees</h2>
      <p>
        Saving renews local access for 30 days and signs the employee out on all
        counters. Disable an account to revoke access.
      </p>
      {user.validUntil && (
        <p>Access expires {new Date(user.validUntil).toLocaleString()}</p>
      )}
      <div className="chips">
        {users
          .filter((u) => u.role !== "Admin")
          .map((u) => (
            <button key={u.id} onClick={() => edit(u)}>
              {u.username} · {u.enabled ? u.role : "Disabled"}
            </button>
          ))}
        <button onClick={() => edit({})}>New employee</button>
      </div>
      <form
        key={user.id || "new"}
        onSubmit={async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          const data = Object.fromEntries(new FormData(f));
          try {
            await api("/api/staff", {
              ...data,
              id: user.id,
              enabled: !!data.enabled,
            });
            await refresh();
            edit({});
            f.reset();
            setFeedback("Employee saved");
          } catch (err) {
            setFeedback(err.message);
          }
        }}
      >
        <Input
          label="Username"
          name="username"
          defaultValue={user.username}
          required
        />
        <label>
          Role
          <select name="role" defaultValue={user.role}>
            <option>Cashier</option>
            <option>Manager</option>
          </select>
        </label>
        <label>
          Register assignment
          <select name="register" defaultValue={user.register || ""}>
            <option value="">Both registers</option>
            {registers.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <Input
          label={user.id ? "New password (optional)" : "Password"}
          name="password"
          type="password"
          minLength={10}
          required={!user.id}
        />
        <Input
          label="Manager approval PIN"
          name="pin"
          type="password"
          inputMode="numeric"
        />
        <Check
          label="Account enabled"
          name="enabled"
          defaultChecked={user.enabled ?? true}
        />
        <button>Save employee</button>
        <p role="status">{feedback}</p>
      </form>
    </section>
  );
}
