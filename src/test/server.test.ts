import { beforeEach, describe, expect, it, vi } from "vitest";
import * as childProcess from "child_process";
import { runGauntletCI, formatFindingsAsText } from "../index";

vi.mock("child_process", () => ({
  spawnSync: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function spawnResult(stdout: string, status: number) {
  return {
    pid: 0,
    output: [],
    stdout,
    stderr: "",
    status,
    signal: null,
    error: undefined,
  } as unknown as ReturnType<typeof childProcess.spawnSync>;
}

const FINDING_BLOCK = {
  ruleId: "GCI0001",
  ruleName: "Large Untested Change",
  summary: "Large change lacks tests",
  evidence: "diff evidence",
  whyItMatters: "may introduce regressions",
  suggestedAction: "add unit tests",
  severity: 3,
  filePath: "src/Service.cs",
  line: 42,
};

const FINDING_WARN_NO_PATH = {
  ruleId: "GCI0005",
  ruleName: "Missing Null Guard",
  summary: "Nullable reference unguarded",
  evidence: "",
  whyItMatters: "NullReferenceException at runtime",
  suggestedAction: "add null check",
  severity: 2,
};

beforeEach(() => {
  vi.resetAllMocks();
});

// ---------------------------------------------------------------------------
// runGauntletCI
// ---------------------------------------------------------------------------

describe("runGauntletCI", () => {
  it("returns stdout and status 0 for no-findings run", () => {
    const json = JSON.stringify({ commitSha: "abc", hasFindings: false, findings: [], rulesEvaluated: 30 });
    vi.mocked(childProcess.spawnSync).mockReturnValue(spawnResult(json, 0));

    const result = runGauntletCI("/repo", "balanced", "json");

    expect(result.output).toBe(json);
    expect(result.exitCode).toBe(0);
  });

  it("returns stdout and status 1 when findings are present", () => {
    const json = JSON.stringify({ hasFindings: true, findings: [FINDING_BLOCK], rulesEvaluated: 30 });
    vi.mocked(childProcess.spawnSync).mockReturnValue(spawnResult(json, 1));

    const result = runGauntletCI("/repo", "strict", "json");

    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("GCI0001");
  });

  it("passes correct CLI args including sensitivity and --no-llm", () => {
    vi.mocked(childProcess.spawnSync).mockReturnValue(spawnResult("{}", 0));

    runGauntletCI("/my/repo", "strict", "json");

    const [, args] = vi.mocked(childProcess.spawnSync).mock.calls[0];
    expect(args).toContain("analyze");
    expect(args).toContain("--output");
    expect(args).toContain("json");
    expect(args).toContain("--sensitivity");
    expect(args).toContain("strict");
    expect(args).toContain("--no-llm");
    expect(args).toContain("--no-banner");
  });

  it("passes sarif as output format when requested", () => {
    vi.mocked(childProcess.spawnSync).mockReturnValue(spawnResult("<sarif/>", 0));

    runGauntletCI("/repo", "balanced", "sarif");

    const [, args] = vi.mocked(childProcess.spawnSync).mock.calls[0];
    expect(args).toContain("sarif");
  });

  it("returns exitCode -1 when spawnSync status is null", () => {
    vi.mocked(childProcess.spawnSync).mockReturnValue({
      ...spawnResult("", 0),
      status: null,
    } as unknown as ReturnType<typeof childProcess.spawnSync>);

    const result = runGauntletCI("/repo", "balanced", "json");
    expect(result.exitCode).toBe(-1);
  });
});

// ---------------------------------------------------------------------------
// formatFindingsAsText
// ---------------------------------------------------------------------------

describe("formatFindingsAsText", () => {
  it("returns 'No findings.' message for empty findings list", () => {
    const text = formatFindingsAsText({ commitSha: "abc", hasFindings: false, findings: [], rulesEvaluated: 30 });
    expect(text).toContain("No findings");
    expect(text).toContain("30 rules evaluated");
  });

  it("includes commitSha in no-findings message when present", () => {
    const text = formatFindingsAsText({ commitSha: "deadbeef", hasFindings: false, findings: [], rulesEvaluated: 10 });
    expect(text).toContain("deadbeef");
  });

  it("omits commit info when commitSha is absent", () => {
    const text = formatFindingsAsText({ hasFindings: false, findings: [], rulesEvaluated: 5 });
    expect(text).not.toContain("Commit:");
  });

  it("reports finding count and rule count in header", () => {
    const text = formatFindingsAsText({
      commitSha: "abc",
      hasFindings: true,
      findings: [FINDING_BLOCK],
      rulesEvaluated: 30,
    });
    expect(text).toContain("1 finding(s)");
    expect(text).toContain("30 rules");
  });

  it("includes severity label, ruleId, and ruleName for each finding", () => {
    const text = formatFindingsAsText({
      hasFindings: true,
      findings: [FINDING_BLOCK],
      rulesEvaluated: 30,
    });
    expect(text).toContain("[Block]");
    expect(text).toContain("GCI0001");
    expect(text).toContain("Large Untested Change");
  });

  it("includes file location when filePath and line are present", () => {
    const text = formatFindingsAsText({
      hasFindings: true,
      findings: [FINDING_BLOCK],
      rulesEvaluated: 30,
    });
    expect(text).toContain("src/Service.cs:42");
  });

  it("omits location bracket when filePath is absent", () => {
    const text = formatFindingsAsText({
      hasFindings: true,
      findings: [FINDING_WARN_NO_PATH],
      rulesEvaluated: 30,
    });
    expect(text).toContain("[Warn]");
    expect(text).not.toMatch(/\[src\//);
  });

  it("includes summary, evidence, whyItMatters, and suggestedAction in output", () => {
    const text = formatFindingsAsText({
      hasFindings: true,
      findings: [FINDING_BLOCK],
      rulesEvaluated: 30,
    });
    expect(text).toContain("Large change lacks tests");
    expect(text).toContain("diff evidence");
    expect(text).toContain("may introduce regressions");
    expect(text).toContain("add unit tests");
  });

  it("uses correct severity labels for all levels", () => {
    const levels = [
      { ...FINDING_BLOCK, severity: 0, ruleId: "GCI0099" },
      { ...FINDING_BLOCK, severity: 1, ruleId: "GCI0098" },
      { ...FINDING_BLOCK, severity: 2, ruleId: "GCI0097" },
      { ...FINDING_BLOCK, severity: 3, ruleId: "GCI0096" },
    ];
    const text = formatFindingsAsText({ hasFindings: true, findings: levels, rulesEvaluated: 30 });
    expect(text).toContain("[Info]");
    expect(text).toContain("[Advisory]");
    expect(text).toContain("[Warn]");
    expect(text).toContain("[Block]");
  });
});
