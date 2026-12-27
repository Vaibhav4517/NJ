import React, { useState, useEffect } from "react";
export function PrinterSettings() {
  const [printers, set] = useState([]),
    [error, fail] = useState("");
  const [prefs, update] = useState(() =>
    JSON.parse(localStorage.getItem("printer") || "{}"),
  );
  useEffect(() => {
    window.counterPrinter
      ?.list()
      .then(set)
      .catch((e) => fail(e.message));
  }, []);
  function save(change) {
    const next = { ...prefs, ...change };
    localStorage.setItem("printer", JSON.stringify(next));
    update(next);
  }
  return (
    <fieldset>
      <legend>Printing</legend>
      <label>
        Printer
        <select
          value={prefs.device || ""}
          onChange={(e) => save({ device: e.target.value })}
        >
          <option value="">System default</option>
          {printers.map((p) => (
            <option key={p.name} value={p.name}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Paper
        <select
          value={prefs.paper || ""}
          onChange={(e) => save({ paper: e.target.value })}
        >
          <option value="">Printer default</option>
          {["80mm", "58mm", "Letter", "A4"].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
export function printDocument() {
  if (window.counterPrinter)
    return window.counterPrinter.print(
      JSON.parse(localStorage.getItem("printer") || "{}"),
    );
  window.print();
}
