// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A Connector's post options, generated from its options JSON Schema: text and number inputs, choices
 * and checkboxes. Per-Account hints (TikTok's creator info) narrow the choices, switch options off and
 * add notices. Connectors with no options and no notices show nothing.
 */
import { useState } from "react";
import type { ConnectorSummary } from "../../shared/api";
import type { JsonObject, JsonValue, Media } from "../../shared/domain";
import type { ComposerHints } from "../../shared/connector-data";
import { readFormError } from "../api";
import { uploadFile } from "../media";
import { INPUT_CLASS } from "./field-input";
import { Markdown } from "./markdown";
import { MediaTile } from "./media-tile";
import { buttonClass, Card } from "./ui";

/** One property of an options schema, as zod writes it. */
interface OptionSchema {
  type?: string;
  enum?: string[];
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  /** What the server uses when the option is left out. */
  default?: JsonValue;
  /** The option holds the id of an uploaded file of this kind (YouTube's custom thumbnail). */
  "x-media"?: "image";
  /** Readable names for enum values, from the Connector's `.meta()`. */
  "x-labels"?: Record<string, string>;
}

/** More choices than this show as a list to pick from rather than radio buttons. */
const MAX_RADIO_CHOICES = 3;

/** The options a schema describes, in order. */
export function listOptions(schema: JsonObject): [string, OptionSchema][] {
  return Object.entries((schema.properties ?? {}) as Record<string, OptionSchema>);
}

/** Required options still without a value, by their titles. */
export function listMissingOptions(schema: JsonObject, values: JsonObject): string[] {
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  return listOptions(schema)
    .filter(([key]) => required.includes(key) && (values[key] === undefined || values[key] === ""))
    .map(([key, option]) => option.title ?? key);
}

/** Hints of several Accounts of one Connector, combined: only what every Account allows. */
export function mergeHints(all: ComposerHints[]): ComposerHints | null {
  if (all.length === 0) return null;
  const choicesByOption: Record<string, string[]> = {};
  for (const hints of all) {
    for (const [key, choices] of Object.entries(hints.choicesByOption)) {
      choicesByOption[key] = choicesByOption[key] ? choicesByOption[key].filter((choice) => choices.includes(choice)) : choices;
    }
  }
  const durations = all.map((h) => h.maxVideoDurationMs).filter((ms): ms is number => ms !== null);
  return {
    notices: [...new Set(all.flatMap((h) => h.notices))],
    choicesByOption,
    disabledOptions: [...new Set(all.flatMap((h) => h.disabledOptions))],
    maxVideoDurationMs: durations.length ? Math.min(...durations) : null,
  };
}

/** Picks an image for an option, uploading it as Media; the option holds its id. */
function ImageOption({ label, mediaId, help, helpId, onChange }: { label: string; mediaId: string | undefined; help: React.ReactNode; helpId: string; onChange: (mediaId: string | undefined) => void }) {
  const [chosen, setChosen] = useState<Media | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const shown = chosen && chosen.id === mediaId ? chosen : null;
  return (
    <div className="flex flex-col gap-1.5 text-sm font-semibold">
      {label}
      <div className="flex items-center gap-3">
        {mediaId ? (
          <>
            {shown ? <MediaTile media={shown} size={56} /> : null}
            <span className="text-muted text-[13px] font-normal">{shown?.filename ?? "Image chosen"}</span>
            <button type="button" className={buttonClass()} onClick={() => onChange(undefined)}>
              Remove
            </button>
          </>
        ) : (
          <label className={buttonClass()}>
            Choose image
            <input
              type="file"
              accept="image/jpeg,image/png"
              className="sr-only"
              aria-describedby={help ? helpId : undefined}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                setStatus(`Uploading ${file.name}…`);
                try {
                  const media = await uploadFile(file);
                  setChosen(media);
                  setStatus(null);
                  onChange(media.id);
                } catch (error) {
                  setStatus(readFormError(error).message);
                }
              }}
            />
          </label>
        )}
      </div>
      {status ? (
        <span role="status" className="text-muted text-[13px] font-normal">
          {status}
        </span>
      ) : null}
      {help}
    </div>
  );
}

/** The options card for one Connector; null when there's nothing to show. */
export function ConnectorOptionsCard({
  connector,
  accountLabels,
  values,
  hints,
  errorField,
  errorMessage,
  onChange,
}: {
  connector: ConnectorSummary;
  accountLabels: string[];
  values: JsonObject;
  hints: ComposerHints | null;
  errorField: string | null;
  errorMessage: string | null;
  onChange: (values: JsonObject) => void;
}) {
  const options = listOptions(connector.optionsSchema);
  if (options.length === 0 && !hints?.notices.length) return null;
  const set = (key: string, value: JsonValue | undefined) => {
    const next = { ...values };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    onChange(next);
  };
  return (
    <Card>
      <h2 className="font-display m-0 text-lg font-bold">
        {connector.name}
        {accountLabels.length ? ` · ${accountLabels.join(", ")}` : ""}
      </h2>
      <div className="mt-3 flex flex-col gap-4">
        {options.map(([key, option]) => {
          const label = option.title ?? key;
          const error = errorField === `optionsByConnector.${connector.id}.${key}` ? errorMessage : null;
          const isDisabled = hints?.disabledOptions.includes(key) ?? false;
          const isRequired = Array.isArray(connector.optionsSchema.required) && connector.optionsSchema.required.includes(key);
          const helpId = `${connector.id}-${key}-help`;
          const help = error ?? option.description;
          const helpLine = help ? (
            <span id={helpId} className={`${error ? "text-bad" : "text-muted"} text-[13px] font-normal`}>
              {help}
            </span>
          ) : null;
          if (option["x-media"]) {
            return <ImageOption key={key} label={label} mediaId={typeof values[key] === "string" ? values[key] : undefined} help={helpLine} helpId={helpId} onChange={(id) => set(key, id)} />;
          }
          // Until the user chooses, show what the server will use.
          const value = values[key] ?? option.default;
          if (option.type === "boolean") {
            return (
              <label key={key} className={`flex flex-col gap-1 text-[15px] ${isDisabled ? "text-muted" : ""}`}>
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <input
                    type="checkbox"
                    className="size-5"
                    disabled={isDisabled}
                    checked={!isDisabled && value === true}
                    aria-describedby={help ? helpId : undefined}
                    onChange={(event) => set(key, event.target.checked)}
                  />
                  {label}
                  {isDisabled ? <span className="text-muted text-[13px]">(off in this account's settings)</span> : null}
                </span>
                {helpLine}
              </label>
            );
          }
          if (option.enum) {
            const allowed = hints?.choicesByOption[key];
            const choices = allowed ? option.enum.filter((choice) => allowed.includes(choice)) : option.enum;
            const nameOf = (choice: string) => option["x-labels"]?.[choice] ?? choice;
            if (choices.length > MAX_RADIO_CHOICES || allowed) {
              return (
                <label key={key} className="flex flex-col gap-1.5 text-sm font-semibold">
                  {label}
                  <select
                    className={INPUT_CLASS}
                    value={typeof values[key] === "string" ? values[key] : ""}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={help ? helpId : undefined}
                    onChange={(event) => set(key, event.target.value)}
                  >
                    {/* No preselected choice for a required option: the user must choose (TikTok's rule). */}
                    <option value="">{isRequired ? "Choose…" : "Not set"}</option>
                    {choices.map((choice) => (
                      <option key={choice} value={choice}>
                        {nameOf(choice)}
                      </option>
                    ))}
                  </select>
                  {helpLine}
                </label>
              );
            }
            return (
              <fieldset key={key} className="m-0 flex flex-col gap-1.5 border-0 p-0" aria-describedby={help ? helpId : undefined}>
                <legend className="mb-1.5 text-sm font-semibold">{label}</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {choices.map((choice) => (
                    <label key={choice} className="flex items-center gap-2 text-[15px]">
                      <input type="radio" name={`${connector.id}-${key}`} checked={value === choice} onChange={() => set(key, choice)} />
                      {nameOf(choice)}
                    </label>
                  ))}
                </div>
                {helpLine}
              </fieldset>
            );
          }
          const isNumber = option.type === "number" || option.type === "integer";
          return (
            <label key={key} className="flex flex-col gap-1.5 text-sm font-semibold">
              {label}
              <input
                className={INPUT_CLASS}
                type={isNumber ? "number" : "text"}
                min={option.minimum}
                max={option.maximum}
                maxLength={option.maxLength}
                step={option.type === "integer" ? 1 : "any"}
                value={values[key] === undefined ? "" : String(values[key])}
                aria-invalid={error ? true : undefined}
                aria-describedby={help ? helpId : undefined}
                onChange={(event) => set(key, isNumber ? (event.target.value === "" ? undefined : Number(event.target.value)) : event.target.value)}
              />
              {helpLine}
            </label>
          );
        })}
        {hints?.notices.map((notice) => (
          <div key={notice} className="text-muted text-[13px]">
            <Markdown text={notice} />
          </div>
        ))}
      </div>
    </Card>
  );
}
