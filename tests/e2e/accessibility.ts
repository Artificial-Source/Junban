import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type TestInfo } from "@playwright/test";

const WCAG_22_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type AxeResults = Awaited<ReturnType<AxeBuilder["analyze"]>>;
type AxeNode = AxeResults["violations"][number]["nodes"][number];

export interface KnownAccessibilityFinding {
  findingId: string;
  ruleId: string;
  htmlIncludes: string;
  expectedNodes: number;
  rationale: string;
}

interface AccessibilityScanOptions {
  name: string;
  include: string;
  knownFindings?: KnownAccessibilityFinding[];
}

interface AxeNodeSummary {
  ruleId: string;
  impact: string | null;
  target: AxeNode["target"];
  html: string;
  failureSummary: string | undefined;
}

/**
 * Run the WCAG 2.2 AA axe rules and fail on every node that is not tied to an
 * exact temporary finding. Expected node counts make exceptions self-expiring:
 * remediation must remove or update the stale entry instead of silently growing
 * a baseline snapshot.
 */
export async function expectNoUnexpectedAxeViolations(
  page: Page,
  testInfo: TestInfo,
  { name, include, knownFindings = [] }: AccessibilityScanOptions,
): Promise<void> {
  const results = await new AxeBuilder({ page })
    .include(include)
    .withTags(WCAG_22_AA_TAGS)
    .analyze();

  const observedCounts = new Map(knownFindings.map((finding) => [finding, 0]));
  const unexpected: AxeNodeSummary[] = [];

  for (const violation of results.violations) {
    for (const node of violation.nodes) {
      const finding = knownFindings.find(
        (candidate) =>
          candidate.ruleId === violation.id && node.html.includes(candidate.htmlIncludes),
      );

      if (finding) {
        observedCounts.set(finding, (observedCounts.get(finding) ?? 0) + 1);
        continue;
      }

      unexpected.push({
        ruleId: violation.id,
        impact: node.impact,
        target: node.target,
        html: node.html,
        failureSummary: node.failureSummary,
      });
    }
  }

  const knownEvidence = knownFindings.map((finding) => ({
    ...finding,
    observedNodes: observedCounts.get(finding) ?? 0,
  }));

  await testInfo.attach(`axe-${name}`, {
    body: JSON.stringify(
      {
        url: results.url,
        timestamp: results.timestamp,
        unexpected,
        knownFindings: knownEvidence,
        violations: results.violations,
      },
      null,
      2,
    ),
    contentType: "application/json",
  });

  if (knownEvidence.length > 0) {
    console.warn(
      `[accessibility] ${name}: ${knownEvidence
        .map((finding) => `${finding.findingId}/${finding.ruleId}=${finding.observedNodes}`)
        .join(", ")} (temporary, see axe attachment)`,
    );
  }

  expect(unexpected, `Unexpected axe violations in ${name}`).toEqual([]);
  expect(
    knownEvidence.map(({ findingId, ruleId, expectedNodes, observedNodes }) => ({
      findingId,
      ruleId,
      expectedNodes,
      observedNodes,
    })),
    `Temporary accessibility findings changed in ${name}; remove remediated entries or review new nodes`,
  ).toEqual(
    knownEvidence.map(({ findingId, ruleId, expectedNodes }) => ({
      findingId,
      ruleId,
      expectedNodes,
      observedNodes: expectedNodes,
    })),
  );
}
