#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { spawnSync } from "child_process";
import * as path from "path";
import * as fs from "fs";

interface Finding {
  ruleId: string;
  ruleName: string;
  summary: string;
  evidence: string;
  whyItMatters: string;
  suggestedAction: string;
  severity: number;
  filePath?: string;
  line?: number;
}

interface AnalyzeResult {
  commitSha?: string;
  hasFindings: boolean;
  findings: Finding[];
  rulesEvaluated: number;
}

const SEVERITY_LABELS = ["Info", "Advisory", "Warn", "Block"];

export function runGauntletCI(
  workingDir: string,
  sensitivity: string,
  outputFormat: "json" | "sarif" | "text"
): { output: string; exitCode: number } {
  const result = spawnSync(
    "gauntletci",
    ["analyze", "--output", outputFormat, "--no-banner", "--sensitivity", sensitivity, "--no-llm"],
    {
      cwd: workingDir,
      encoding: "utf8",
      shell: process.platform === "win32",
    }
  );

  return {
    output: result.stdout ?? "",
    exitCode: result.status ?? -1,
  };
}

export function formatFindingsAsText(result: AnalyzeResult): string {
  if (result.findings.length === 0) {
    return `No findings. ${result.rulesEvaluated} rules evaluated.${result.commitSha ? ` Commit: ${result.commitSha}` : ""}`;
  }

  const lines: string[] = [
    `${result.findings.length} finding(s) from ${result.rulesEvaluated} rules.${result.commitSha ? ` Commit: ${result.commitSha}` : ""}`,
    "",
  ];

  for (const f of result.findings) {
    const sev = SEVERITY_LABELS[Math.min(f.severity, 3)];
    const loc = f.filePath ? ` [${f.filePath}${f.line ? `:${f.line}` : ""}]` : "";
    lines.push(`[${sev}] ${f.ruleId} - ${f.ruleName}${loc}`);
    lines.push(`  Summary: ${f.summary}`);
    if (f.evidence) lines.push(`  Evidence: ${f.evidence}`);
    if (f.whyItMatters) lines.push(`  Why it matters: ${f.whyItMatters}`);
    if (f.suggestedAction) lines.push(`  Suggested action: ${f.suggestedAction}`);
    lines.push("");
  }

  return lines.join("\n");
}

const server = new Server(
  { name: "gauntletci", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "analyze_commit",
      description:
        "Run GauntletCI behavioral change risk analysis on the current HEAD commit in a .NET repository. Returns findings as structured text.",
      inputSchema: {
        type: "object",
        properties: {
          workingDirectory: {
            type: "string",
            description: "Absolute path to the .NET repository root.",
          },
          sensitivity: {
            type: "string",
            enum: ["strict", "balanced", "permissive"],
            description: "Risk sensitivity filter. Default: balanced.",
            default: "balanced",
          },
        },
        required: ["workingDirectory"],
      },
    },
    {
      name: "get_findings_json",
      description:
        "Run GauntletCI and return the raw JSON result for programmatic processing.",
      inputSchema: {
        type: "object",
        properties: {
          workingDirectory: {
            type: "string",
            description: "Absolute path to the .NET repository root.",
          },
          sensitivity: {
            type: "string",
            enum: ["strict", "balanced", "permissive"],
            default: "balanced",
          },
        },
        required: ["workingDirectory"],
      },
    },
    {
      name: "get_sarif",
      description:
        "Run GauntletCI and return a SARIF 2.1.0 report. Useful for feeding into tools that consume SARIF (GitHub Advanced Security, VS Code SARIF viewer, etc.).",
      inputSchema: {
        type: "object",
        properties: {
          workingDirectory: {
            type: "string",
            description: "Absolute path to the .NET repository root.",
          },
        },
        required: ["workingDirectory"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const workingDirectory = (args?.workingDirectory as string) ?? process.cwd();
  const sensitivity = (args?.sensitivity as string) ?? "balanced";

  if (!fs.existsSync(workingDirectory)) {
    return {
      content: [{ type: "text", text: `Error: directory not found: ${workingDirectory}` }],
      isError: true,
    };
  }

  if (name === "analyze_commit") {
    const { output, exitCode } = runGauntletCI(workingDirectory, sensitivity, "json");

    if (exitCode !== 0 && exitCode !== 1) {
      return {
        content: [{ type: "text", text: `GauntletCI error (exit ${exitCode}): ${output}` }],
        isError: true,
      };
    }

    try {
      const result = JSON.parse(output) as AnalyzeResult;
      return { content: [{ type: "text", text: formatFindingsAsText(result) }] };
    } catch {
      return {
        content: [{ type: "text", text: `Failed to parse output: ${output.slice(0, 300)}` }],
        isError: true,
      };
    }
  }

  if (name === "get_findings_json") {
    const { output, exitCode } = runGauntletCI(workingDirectory, sensitivity, "json");
    if (exitCode !== 0 && exitCode !== 1) {
      return {
        content: [{ type: "text", text: `GauntletCI error (exit ${exitCode}): ${output}` }],
        isError: true,
      };
    }
    return { content: [{ type: "text", text: output }] };
  }

  if (name === "get_sarif") {
    const { output, exitCode } = runGauntletCI(workingDirectory, sensitivity, "sarif");
    if (exitCode !== 0 && exitCode !== 1) {
      return {
        content: [{ type: "text", text: `GauntletCI error (exit ${exitCode}): ${output}` }],
        isError: true,
      };
    }
    return { content: [{ type: "text", text: output }] };
  }

  return {
    content: [{ type: "text", text: `Unknown tool: ${name}` }],
    isError: true,
  };
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // MCP servers communicate via stdio - no console.log after connect
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`GauntletCI MCP server error: ${err}\n`);
    process.exit(1);
  });
}
