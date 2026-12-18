// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The setup wizard (design: ConnectorSetup), built from the Connector's guide data: its guide steps, then
 * "Add your Connector App" when it needs one, then "Connect an account".
 */
import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import type { ConnectorDetail } from "../../shared/api";
import type { FieldValues, GuideStep } from "../../shared/connector-data";
import { describeLimits } from "../../shared/connector-limits";
import { callApi, readFormError, useApi, type FormError } from "../api";
import { BackLinkPage } from "../components/back-link-page";
import { FieldInput } from "../components/field-input";
import { Markdown } from "../components/markdown";
import { ConnectorMark } from "../components/connector-mark";
import { buttonClass, CopyField, Notice } from "../components/ui";
import { useBootstrap } from "../session";

/** One page of the wizard. */
interface WizardStep {
  title: string;
  render: () => ReactNode;
}

/** Loads the Connector, then shows its wizard. */
export function ConnectorSetupPage() {
  const connectorId = useParams().connectorId ?? "";
  const detail = useApi("GET /api/connectors/:connectorId", { params: { connectorId } }, connectorId);
  if (detail.error) {
    return (
      <Page>
        <Notice tone="bad" role="alert">
          {detail.error.code === "not_found" ? "There's no such connector." : detail.error.message}
        </Notice>
      </Page>
    );
  }
  if (!detail.data) return null;
  return <Wizard detail={detail.data} onChange={detail.reload} />;
}

function Page({ children }: { children: ReactNode }) {
  return (
    <BackLinkPage to="/connectors" label="All connectors">
      {children}
    </BackLinkPage>
  );
}

function Wizard({ detail, onChange }: { detail: ConnectorDetail; onChange: () => void }) {
  const hasApp = detail.appFields.length > 0;
  // Someone who has already set things up lands on the last step.
  const steps: WizardStep[] = [
    ...detail.guide.steps.map((step) => ({ title: step.title, render: () => <GuideStepBody step={step} detail={detail} /> })),
    ...(hasApp ? [{ title: "Add your Connector App", render: () => <ConnectorAppForm detail={detail} onSaved={onChange} /> }] : []),
    { title: "Connect an account", render: () => <ConnectStep detail={detail} /> },
  ];
  // Back from the network's sign-in, or already set up: the last step.
  const [searchParams] = useSearchParams();
  const isReady = (detail.isAppConfigured && detail.accountCount > 0) || searchParams.has("connected") || searchParams.has("error");
  const [index, setIndex] = useState(isReady ? steps.length - 1 : 0);
  const current = steps[index]!;
  const isLast = index === steps.length - 1;

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-3.5">
        <ConnectorMark connectorId={detail.id} name={detail.name} size={48} />
        <div className="flex flex-[1_1_300px] flex-col gap-1">
          <h1 className="font-display text-[28px] font-bold">Set up {detail.name}</h1>
          <p className="text-muted m-0 text-[15px]">
            {detail.guide.summary}
            {detail.guide.estimatedMinutes ? ` About ${detail.guide.estimatedMinutes} minutes.` : ""}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-5">
        <ol aria-label="Steps" className="m-0 flex flex-[1_1_240px] list-none flex-col gap-1 p-0">
          {steps.map((step, i) => {
            const isCurrent = i === index;
            const isDone = i < index;
            return (
              <li key={step.title}>
                <button
                  type="button"
                  aria-current={isCurrent ? "step" : undefined}
                  onClick={() => setIndex(i)}
                  className={`flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-[10px] border-0 px-3 text-left text-sm font-semibold ${isCurrent ? "bg-soft text-accent" : "text-text bg-transparent"}`}
                >
                  <span
                    className={`inline-flex size-6 flex-none items-center justify-center rounded-full text-xs ${isDone ? "bg-ok-bg text-ok" : isCurrent ? "bg-accent text-accent-ink" : "border-line text-muted border"}`}
                  >
                    {isDone ? "✓" : i + 1}
                  </span>
                  {step.title}
                </button>
              </li>
            );
          })}
        </ol>
        <section className="bg-panel border-line flex min-w-0 flex-[999_1_560px] flex-col gap-4.5 rounded-2xl border p-7">
          <span className="text-muted text-[13px] font-semibold">
            Step {index + 1} of {steps.length}
          </span>
          <h2 className="font-display text-[22px] font-bold">{current.title}</h2>
          {current.render()}
          <div className="border-line flex flex-wrap justify-between gap-3 border-t pt-4.5">
            <button type="button" className={buttonClass()} disabled={index === 0} onClick={() => setIndex(index - 1)}>
              Back
            </button>
            {isLast ? null : (
              <button type="button" className={buttonClass("primary")} onClick={() => setIndex(index + 1)}>
                Next
              </button>
            )}
          </div>
        </section>
        <LimitsAside detail={detail} />
      </div>
    </Page>
  );
}

function GuideStepBody({ step, detail }: { step: GuideStep; detail: ConnectorDetail }) {
  const copyValue = step.copy === "callbackUrl" ? detail.callbackUrl : step.copy === "instanceUrl" ? window.location.origin : null;
  return (
    <>
      <Markdown text={step.body} />
      {copyValue ? <CopyField value={copyValue} /> : null}
      {step.link ? (
        <a href={step.link.url} target="_blank" rel="noreferrer" className={`${buttonClass()} self-start`}>
          {step.link.label} ↗
        </a>
      ) : null}
    </>
  );
}

function ConnectorAppForm({ detail, onSaved }: { detail: ConnectorDetail; onSaved: () => void }) {
  const [values, setValues] = useState<FieldValues>(detail.appValues);
  const [error, setError] = useState<FormError | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const { reloadBootstrap } = useBootstrap();

  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await callApi("PUT /api/connectors/:connectorId/app", { params: { connectorId: detail.id }, body: { values } });
      setIsSaved(true);
      reloadBootstrap();
      onSaved();
    } catch (caught) {
      setError(readFormError(caught));
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void save(event)}>
      <p className="m-0 text-[15px] leading-relaxed">Copy these from the developer app you just created. Secrets are stored encrypted and never shown again.</p>
      {detail.appFields.map((field) => (
        <FieldInput
          key={field.key}
          field={detail.savedSecretKeys.includes(field.key) ? { ...field, isOptional: true, placeholder: "Saved. Type to replace it." } : field}
          value={values[field.key] ?? ""}
          error={error?.field === `values.${field.key}` ? error.message : undefined}
          onChange={(value) => setValues({ ...values, [field.key]: value })}
        />
      ))}
      {error && !error.field ? (
        <Notice tone="bad" role="alert">
          {error.message}
        </Notice>
      ) : null}
      {isSaved ? <Notice tone="ok" role="status">Saved. Go on to connect an account.</Notice> : null}
      <button type="submit" className={`${buttonClass("primary")} self-start`}>
        Save Connector App
      </button>
    </form>
  );
}

function ConnectStep({ detail }: { detail: ConnectorDetail }) {
  const navigate = useNavigate();
  const { reloadBootstrap } = useBootstrap();
  const [values, setValues] = useState<FieldValues>({});
  // Back from the network's sign-in: the callback put the outcome in the address.
  const [searchParams] = useSearchParams();
  const returnedError = searchParams.get("error");
  const [error, setError] = useState<FormError | null>(returnedError ? { message: returnedError, field: null } : null);
  const [connectedLabels, setConnectedLabels] = useState<string[]>(searchParams.get("connected")?.split(", ").filter(Boolean) ?? []);
  const [isBusy, setIsBusy] = useState(false);

  async function connect(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setIsBusy(true);
    try {
      const result = await callApi("POST /api/connectors/:connectorId/connect", { params: { connectorId: detail.id }, body: { values } });
      if ("redirectUrl" in result) {
        window.location.assign(result.redirectUrl);
        return;
      }
      setConnectedLabels(result.accounts.map((a) => a.label));
      setValues({});
      reloadBootstrap();
    } catch (caught) {
      setError(readFormError(caught));
    } finally {
      setIsBusy(false);
    }
  }

  const repeatLine = `Repeat for every ${detail.name} account you post to; each becomes its own account here.`;
  if (!detail.isAppConfigured) {
    return <Notice tone="warn">Save your Connector App first, then come back to connect an account.</Notice>;
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void connect(event)}>
      <p className="m-0 text-[15px] leading-relaxed">
        {detail.connectKind === "oauth" ? `Sign in with ${detail.name} and pick the account. ` : ""}
        {repeatLine}
      </p>
      {detail.credentialFields.map((field) => (
        <FieldInput
          key={field.key}
          field={field}
          value={values[field.key] ?? ""}
          error={error?.field === `values.${field.key}` ? error.message : undefined}
          onChange={(value) => setValues({ ...values, [field.key]: value })}
        />
      ))}
      {error && !error.field ? (
        <Notice tone="bad" role="alert">
          {error.message}
        </Notice>
      ) : null}
      {connectedLabels.length > 0 ? (
        <Notice tone="ok" role="status">
          Connected {connectedLabels.join(", ")}. Connect another, or{" "}
          <a href="/accounts" onClick={(event) => (event.preventDefault(), void navigate("/accounts"))}>
            give it a label
          </a>
          .
        </Notice>
      ) : null}
      <button type="submit" disabled={isBusy} className={`${buttonClass("primary")} min-h-12 self-start px-5`}>
        {isBusy ? "Connecting…" : `Connect a ${detail.name} account`}
      </button>
    </form>
  );
}

/** Describes a window length in words. */
function LimitsAside({ detail }: { detail: ConnectorDetail }) {
  const { content } = detail;
  return (
    <aside className="flex flex-[1_1_260px] flex-col gap-3.5 text-sm leading-normal">
      <div className="bg-panel border-line flex flex-col gap-2 rounded-[14px] border p-4.5">
        <h3 className="font-display text-base font-bold">Limits to know</h3>
        <ul className="text-muted m-0 flex flex-col gap-1.5 pl-4.5">
          {describeLimits(content, detail.rateLimits).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {detail.guide.testModeNotes.length > 0 ? (
        <div className="bg-panel border-line flex flex-col gap-2 rounded-[14px] border p-4.5">
          <h3 className="font-display text-base font-bold">Good to know</h3>
          {detail.guide.testModeNotes.map((note) => (
            <div key={note} className="text-muted">
              <Markdown text={note} />
            </div>
          ))}
        </div>
      ) : null}
      <a href={detail.guide.docsUrl} target="_blank" rel="noreferrer" className="text-accent">
        {detail.name} API documentation ↗
      </a>
    </aside>
  );
}
