// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Provider setup docs as Markdown, generated from each Provider's guide data: the same steps, fields,
 * limits and notes the dashboard wizard shows, so the two never disagree. `npm run docs` writes them
 * to docs/providers/; a test fails when the committed files are out of date.
 */
import type { Field } from "../../shared/provider-data";
import { describeLimits } from "../../shared/provider-limits";
import type { AnyProvider } from "../provider";

/** Stands in for the deployment's address, which the wizard fills in. */
export const INSTANCE_PLACEHOLDER = "https://<your-fanout>";

const NOTICE = "<!-- Generated from the Provider's guide data by `npm run docs`. Edit the Provider module, not this file. -->";

function renderFields(fields: Field[]): string {
  const rows = fields.map((field) => {
    const notes = [field.isSecret ? "Secret: stored encrypted, never shown again." : null, field.isOptional ? "Optional." : null, field.help ?? null].filter(Boolean).join(" ");
    return `| ${field.label} | ${notes.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`;
  });
  return ["| Field | Notes |", "| --- | --- |", ...rows].join("\n");
}

/** The setup page for one Provider. */
export function renderProviderDoc(provider: AnyProvider): string {
  const { guide } = provider;
  const callbackUrl = provider.connect.kind === "oauth" ? `${INSTANCE_PLACEHOLDER}/oauth/${provider.id}/callback` : null;
  const steps = guide.steps.map((step, index) => {
    const copy = step.copy === "callbackUrl" ? callbackUrl : step.copy === "instanceUrl" ? INSTANCE_PLACEHOLDER : null;
    return [
      `### ${index + 1}. ${step.title}`,
      step.body.trim(),
      copy ? `Copy:\n\n\`\`\`\n${copy}\n\`\`\`` : null,
      step.link ? `[${step.link.label}](${step.link.url})` : null,
    ]
      .filter(Boolean)
      .join("\n\n");
  });
  const sections = [
    NOTICE,
    `# Set up ${provider.name}`,
    `${guide.summary}${guide.estimatedMinutes ? ` About ${guide.estimatedMinutes} minutes.` : ""}`,
    guide.cost ? `**Cost:** ${guide.cost}` : null,
    "In your Fanout, open **Providers**, then **" + provider.name + "**: the wizard shows these steps with your own URLs filled in.",
    "## Steps",
    ...steps,
    provider.appFields.length > 0 ? `## Provider App fields\n\n${renderFields(provider.appFields)}` : null,
    provider.connect.kind === "credentials" ? `## Connecting an account\n\n${renderFields(provider.connect.fields)}` : null,
    `## Limits\n\n${describeLimits(provider.content, provider.rateLimits)
      .map((line) => `- ${line}`)
      .join("\n")}`,
    guide.testModeNotes.length > 0 ? `## Good to know\n\n${guide.testModeNotes.map((note) => `- ${note.replace(/\n+/g, " ")}`).join("\n")}` : null,
    `[${provider.name} API documentation](${guide.docsUrl})`,
  ];
  return `${sections.filter(Boolean).join("\n\n")}\n`;
}

/** The index of every Provider's page. */
export function renderProviderIndex(providers: readonly AnyProvider[]): string {
  return `${[
    NOTICE,
    "# Provider setup guides",
    "Each network Fanout posts to is a Provider. These pages match the setup wizard in the dashboard.",
    providers.map((provider) => `- [${provider.name}](${provider.id}.md): ${provider.guide.summary}`).join("\n"),
  ].join("\n\n")}\n`;
}
