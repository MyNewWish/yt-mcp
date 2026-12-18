// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { Field } from "../../shared/connector-data";

/** The classes for a text input. */
export const INPUT_CLASS = "bg-bg border-line text-text min-h-11 w-full rounded-[10px] border px-3 text-[15px] font-normal";

/** One labelled input for a Connector Field. */
export function FieldInput({ field, value, error, onChange }: { field: Field; value: string; error?: string; onChange: (value: string) => void }) {
  const helpId = `${field.key}-help`;
  return (
    <label className="flex flex-col gap-1.5 text-sm font-semibold">
      <span>
        {field.label}
        {field.isOptional ? <span className="text-muted font-normal"> (optional)</span> : null}
      </span>
      <input
        className={INPUT_CLASS}
        type={field.isSecret ? "password" : "text"}
        autoComplete={field.isSecret ? "off" : undefined}
        name={field.key}
        placeholder={field.placeholder}
        required={!field.isOptional}
        pattern={field.pattern?.replace(/^\^|\$$/g, "")}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={field.help || error ? helpId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <span id={helpId} className="text-bad text-[13px] font-normal">
          {error}
        </span>
      ) : field.help ? (
        <span id={helpId} className="text-muted text-[13px] font-normal">
          {field.help}
        </span>
      ) : null}
    </label>
  );
}
