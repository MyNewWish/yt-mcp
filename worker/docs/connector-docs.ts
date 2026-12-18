// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Connector setup docs as Markdown, generated from each Connector's guide data: the same steps, fields,
 * limits and notes the dashboard wizard shows, so the two never disagree. `npm run docs` writes them
 * to docs/connectors/; a test fails when the committed files are out of date.
 */
import type { Field } from "../../shared/connector-data";
import { describeLimits } from "../../shared/connector-limits";
import type { AnyConnector } from "../connector";

/** Stands in for the deployment's address, which the wizard fills in. */
export const INSTANCE_PLACEHOLDER = "https://<your-yt-mcp>";

const NOTICE = "<!-- Generated from the Connector's guide data by `npm run docs`. Edit the Connector module, not this file. -->";

function renderFields(fields: Field[]): string {
  const rows = fields.map((field) => {
    const notes = [field.isSecret ? "Secret: stored encrypted, never shown again." : null, field.isOptional ? "Optional." : null, field.help ?? null].filter(Boolean).join(" ");
    return `| ${field.label} | ${notes.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`;
  });
  return ["| Field | Notes |", "| --- | --- |", ...rows].join("\n");
}

/** The setup page for one Connector. */
export function renderConnectorDoc(connector: AnyConnector): string {
  const { guide } = connector;
  const callbackUrl = connector.connect.kind === "oauth" ? `${INSTANCE_PLACEHOLDER}/oauth/${connector.id}/callback` : null;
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
    `# Set up ${connector.name}`,
    `${guide.summary}${guide.estimatedMinutes ? ` About ${guide.estimatedMinutes} minutes.` : ""}`,
    guide.cost ? `**Cost:** ${guide.cost}` : null,
    "In your yt-mcp, open **Connectors**, then **" + connector.name + "**: the wizard shows these steps with your own URLs filled in.",
    "## Steps",
    ...steps,
    connector.appFields.length > 0 ? `## Connector App fields\n\n${renderFields(connector.appFields)}` : null,
    connector.connect.kind === "credentials" ? `## Connecting an account\n\n${renderFields(connector.connect.fields)}` : null,
    `## Limits\n\n${describeLimits(connector.content, connector.rateLimits)
      .map((line) => `- ${line}`)
      .join("\n")}`,
    guide.testModeNotes.length > 0 ? `## Good to know\n\n${guide.testModeNotes.map((note) => `- ${note.replace(/\n+/g, " ")}`).join("\n")}` : null,
    `[${connector.name} API documentation](${guide.docsUrl})`,
  ];
  return `${sections.filter(Boolean).join("\n\n")}\n`;
}

/** The index of every Connector's page. */
export function renderConnectorIndex(connectors: readonly AnyConnector[]): string {
  return `${[
    NOTICE,
    "# Connector setup guides",
    "Each network yt-mcp posts to is a Connector. These pages match the setup wizard in the dashboard.",
    connectors.map((connector) => `- [${connector.name}](${connector.id}.md): ${connector.guide.summary}`).join("\n"),
  ].join("\n\n")}\n`;
}
