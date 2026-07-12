import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type TestInfo } from "@playwright/test";

const WCAG_22_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type AxeResults = Awaited<ReturnType<AxeBuilder["analyze"]>>;
type AxeViolation = AxeResults["violations"][number];
type AxeNode = AxeViolation["nodes"][number];
type AxeRelatedNode = AxeNode["any"][number]["relatedNodes"][number];

export interface AccessibilityNodeFingerprint {
  target: AxeNode["target"];
  html: string;
  relatedNodes?: Array<{
    target: AxeRelatedNode["target"];
    html: string;
  }>;
}

export interface KnownAccessibilityFinding {
  findingId: string;
  ruleId: string;
  fingerprint: AccessibilityNodeFingerprint;
  rationale: string;
}

interface AccessibilityScanOptions {
  name: string;
  include: string;
  exclude?: string;
  knownFindings?: KnownAccessibilityFinding[];
}

interface AxeNodeSummary {
  ruleId: string;
  impact: string | null;
  target: AxeNode["target"];
  html: string;
  failureSummary: string | undefined;
}

interface KnownFindingEvidence extends KnownAccessibilityFinding {
  observedNodes: number;
}

interface AccessibilityGateEvaluation {
  unexpected: AxeNodeSummary[];
  knownFindings: KnownFindingEvidence[];
}

function targetsEqual(
  actual: AxeNode["target"] | AxeRelatedNode["target"],
  expected: AxeNode["target"] | AxeRelatedNode["target"],
): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function relatedNodesFor(node: AxeNode): AxeRelatedNode[] {
  return [...node.any, ...node.all, ...node.none].flatMap((check) => check.relatedNodes ?? []);
}

function matchesFingerprint(node: AxeNode, fingerprint: AccessibilityNodeFingerprint): boolean {
  if (!targetsEqual(node.target, fingerprint.target) || node.html !== fingerprint.html) {
    return false;
  }

  if (!fingerprint.relatedNodes) {
    return true;
  }

  const relatedNodeKey = (
    relatedNode: AxeRelatedNode | AccessibilityNodeFingerprint["relatedNodes"][number],
  ) => JSON.stringify({ target: relatedNode.target, html: relatedNode.html });
  const actualRelatedNodes = relatedNodesFor(node).map(relatedNodeKey).sort();
  const expectedRelatedNodes = fingerprint.relatedNodes.map(relatedNodeKey).sort();
  return JSON.stringify(actualRelatedNodes) === JSON.stringify(expectedRelatedNodes);
}

/**
 * Match singular known-node fingerprints and classify every other axe node as
 * unexpected. Each registered fingerprint must be observed exactly once.
 */
export function evaluateAccessibilityViolations(
  violations: AxeResults["violations"],
  knownFindings: KnownAccessibilityFinding[],
): AccessibilityGateEvaluation {
  const observedCounts = new Map(knownFindings.map((finding) => [finding, 0]));
  const unexpected: AxeNodeSummary[] = [];

  for (const violation of violations) {
    for (const node of violation.nodes) {
      const finding = knownFindings.find(
        (candidate) =>
          candidate.ruleId === violation.id && matchesFingerprint(node, candidate.fingerprint),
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

  return {
    unexpected,
    knownFindings: knownFindings.map((finding) => ({
      ...finding,
      observedNodes: observedCounts.get(finding) ?? 0,
    })),
  };
}

/**
 * Run the WCAG 2.2 AA axe rules and fail on every node that is not tied to an
 * exact temporary finding. Singular fingerprints make exceptions self-expiring:
 * remediation removes the expected node, while a replacement node remains an
 * unexpected violation even when it triggers the same rule.
 */
export async function expectNoUnexpectedAxeViolations(
  page: Page,
  testInfo: TestInfo,
  { name, include, exclude, knownFindings = [] }: AccessibilityScanOptions,
): Promise<void> {
  let builder = new AxeBuilder({ page }).include(include).withTags(WCAG_22_AA_TAGS);
  if (exclude) {
    builder = builder.exclude(exclude);
  }
  const results = await builder.analyze();
  const evaluation = evaluateAccessibilityViolations(results.violations, knownFindings);

  await testInfo.attach(`axe-${name}`, {
    body: Buffer.from(JSON.stringify(results, null, 2)),
    contentType: "application/json",
  });
  await testInfo.attach(`axe-gate-${name}`, {
    body: Buffer.from(JSON.stringify(evaluation, null, 2)),
    contentType: "application/json",
  });

  if (evaluation.knownFindings.length > 0) {
    console.warn(
      `[accessibility] ${name}: ${evaluation.knownFindings
        .map((finding) => `${finding.findingId}/${finding.ruleId}=${finding.observedNodes}`)
        .join(", ")} (temporary, see axe attachment)`,
    );
  }

  expect(evaluation.unexpected, `Unexpected axe violations in ${name}`).toEqual([]);
  expect(
    evaluation.knownFindings.map(({ findingId, ruleId, fingerprint, observedNodes }) => ({
      findingId,
      ruleId,
      target: fingerprint.target,
      observedNodes,
    })),
    `Temporary accessibility fingerprints changed in ${name}; remove remediated entries or review new nodes`,
  ).toEqual(
    evaluation.knownFindings.map(({ findingId, ruleId, fingerprint }) => ({
      findingId,
      ruleId,
      target: fingerprint.target,
      observedNodes: 1,
    })),
  );
}
