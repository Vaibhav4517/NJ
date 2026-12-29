import React, { useState } from "react";
import { Label, Check, cents } from "./shared";
import { printDocument } from "./printer";

export const packs = (p) =>
  p.packs ??
  [1, 6, 12].map((units, index) => ({
    barcode: "0" + (index + 1) + "0" + p.code,
    units,
    price: p.price * units,
    automatic: true,
  }));
export const packName = (units) => (units === 1 ? "Single" : units + "-pack");

export function PackEditor({ product }) {
  const [rows, setRows] = useState(() =>
    packs(product).map((k, i) => ({
      key: crypto.randomUUID(),
      units: k.units,
      prefix: product.packs ? null : "0" + (i + 1) + "0",
      barcode: product.packs ? k.barcode : null,
      price: k.automatic ? "" : (k.price / 100).toFixed(2),
    })),
  );
  const [suffix, setSuffix] = useState(product.code || "");
  const update = (key, fields) =>
    setRows((current) =>
      current.map((r) => (r.key === key ? { ...r, ...fields } : r)),
    );
  return (
    <fieldset className="packs">
      <legend>Packs and barcodes</legend>
      <label>
        Numeric barcode suffix
        <input
          name="code"
          required
          pattern="[0-9]+"
          maxLength={16}
          value={suffix}
          onChange={(e) => setSuffix(e.target.value)}
        />
      </label>
      <p>
        Each pack has its own barcode. Leave a pack price blank to use the unit
        price × quantity.
      </p>
      {rows.map(({ key, units, barcode, prefix, price }, i) => (
        <div key={key} className="pack-row">
          <input
            type="number"
            aria-label={"Units " + (i + 1)}
            required
            min="1"
            max="10000"
            value={units}
            onChange={(e) => update(key, { units: e.target.value })}
          />
          <input
            aria-label={"Barcode " + (i + 1)}
            placeholder="Barcode"
            required
            maxLength={64}
            value={barcode ?? prefix + suffix}
            onChange={(e) => update(key, { barcode: e.target.value })}
          />
          <input
            aria-label={"Price " + (i + 1)}
            type="number"
            placeholder="Price"
            min=".01"
            step=".01"
            value={price}
            onChange={(e) => update(key, { price: e.target.value })}
          />
          <button
            type="button"
            aria-label={"Remove pack " + (i + 1)}
            disabled={rows.length === 1}
            onClick={() => setRows(rows.filter((r) => r.key !== key))}
          >
            ×
          </button>
        </div>
      ))}
      <input
        type="hidden"
        name="packs"
        value={JSON.stringify(
          rows.map((r) => ({
            barcode: r.barcode ?? r.prefix + suffix,
            units: Number(r.units),
            price: r.price === "" ? null : cents(r.price),
          })),
        )}
      />
      <button
        type="button"
        disabled={rows.length >= 32}
        onClick={() =>
          setRows([
            ...rows,
            { key: crypto.randomUUID(), units: 1, barcode: "", price: "" },
          ])
        }
      >
        Add pack
      </button>
    </fieldset>
  );
}

const sizes = ["Shelf label 2 × 1.2 in", "Small 1.5 × 1 in", "Large 3 × 2 in"];
export function LabelSheet({ products, close, work, busy }) {
  const [size, setSize] = useState(0),
    [count, setCount] = useState("1"),
    [scope, setScope] = useState("single");
  const [fields, setFields] = useState({
    Name: true,
    Price: true,
    Barcode: true,
    Size: true,
  });
  const selected = products.filter(Boolean).flatMap((p) =>
    packs(p)
      .filter(
        (k) =>
          scope === "all" || (scope === "single" ? k.units === 1 : k.units > 1),
      )
      .map((k) => ({ ...p, ...k })),
  );
  const valid =
    Number.isInteger(+count) &&
    +count >= 1 &&
    +count <= 100 &&
    selected.length * count <= 500;
  return (
    <>
      <div className="label-options">
        <p>
          {products.length} product(s). Code 39 labels use Code 128 for
          lowercase barcodes.
        </p>
        <div className="label-inputs">
          <select
            aria-label="Label size"
            value={size}
            onChange={(e) => setSize(+e.target.value)}
          >
            {sizes.map((text, i) => (
              <option value={i} key={i}>
                {text}
              </option>
            ))}
          </select>
          <input
            aria-label="Copies per label"
            type="number"
            min="1"
            max="100"
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
          <select
            aria-label="Packs to print"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="single">Singles only</option>
            <option value="all">All packs</option>
            <option value="multi">Multipacks only</option>
          </select>
        </div>
        <div className="tools">
          {Object.keys(fields).map((key) => (
            <Check
              key={key}
              label={key}
              checked={fields[key]}
              onChange={() => setFields({ ...fields, [key]: !fields[key] })}
            />
          ))}
        </div>
        {!valid && (
          <p role="alert">
            Choose 1–100 copies and up to 500 labels per print.
          </p>
        )}
        {!selected.length && (
          <p>No matching packs. Choose another pack option.</p>
        )}
      </div>
      <div className={"label-preview format-" + size}>
        {valid &&
          selected.flatMap((p) =>
            Array.from({ length: +count }, (_, i) => (
              <Label key={p.barcode + "/" + i} p={p} fields={fields} />
            )),
          )}
      </div>
      <button
        className="primary"
        disabled={
          busy ||
          !valid ||
          !selected.length ||
          !Object.values(fields).some(Boolean)
        }
        onClick={() => work(printDocument)}
      >
        Print labels
      </button>{" "}
      <button onClick={close}>Close</button>
    </>
  );
}
