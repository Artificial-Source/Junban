import { describe, expect, it } from "vitest";
import {
  evaluateAccessibilityViolations,
  type KnownAccessibilityFinding,
} from "../e2e/accessibility.js";

type AxeViolations = Parameters<typeof evaluateAccessibilityViolations>[0];

function violationsWithNode({
  target,
  html,
  relatedTarget,
  relatedHtml,
}: {
  target: string;
  html: string;
  relatedTarget?: string;
  relatedHtml?: string;
}): AxeViolations {
  return [
    {
      id: "button-name",
      impact: "critical",
      tags: [],
      description: "",
      help: "",
      helpUrl: "",
      nodes: [
        {
          any: relatedTarget
            ? [
                {
                  id: "test-check",
                  impact: "critical",
                  message: "",
                  data: null,
                  relatedNodes: [{ target: [relatedTarget], html: relatedHtml ?? "" }],
                },
              ]
            : [],
          all: [],
          none: [],
          impact: "critical",
          html,
          target: [target],
          failureSummary: "",
        },
      ],
    },
  ] as unknown as AxeViolations;
}

describe("accessibility exception fingerprints", () => {
  it("fails when a known node is removed and an unknown node triggers the same rule", () => {
    const finding: KnownAccessibilityFinding = {
      findingId: "A11Y-001",
      ruleId: "button-name",
      fingerprint: {
        target: ["#known-toggle"],
        html: '<button class="toggle"></button>',
      },
      rationale: "Existing product barrier",
    };

    const knownEvaluation = evaluateAccessibilityViolations(
      violationsWithNode({
        target: "#known-toggle",
        html: '<button class="toggle"></button>',
      }),
      [finding],
    );
    expect(knownEvaluation.unexpected).toEqual([]);
    expect(knownEvaluation.knownFindings[0].observedNodes).toBe(1);

    const replacementEvaluation = evaluateAccessibilityViolations(
      violationsWithNode({
        target: "#new-toggle",
        // Deliberately preserve the old shared HTML signature. A fragment/count
        // exception would accept this replacement and keep its count at one.
        html: '<button class="toggle"></button>',
      }),
      [finding],
    );

    expect(replacementEvaluation.unexpected).toEqual([
      expect.objectContaining({ ruleId: "button-name", target: ["#new-toggle"] }),
    ]);
    expect(replacementEvaluation.knownFindings[0].observedNodes).toBe(0);
  });

  it("rejects a container violation when its offending child changes", () => {
    const finding: KnownAccessibilityFinding = {
      findingId: "A11Y-001",
      ruleId: "button-name",
      fingerprint: {
        target: ["#known-container"],
        html: '<div id="known-container"></div>',
        relatedNodes: [
          {
            target: ["#known-child"],
            html: '<button id="known-child"></button>',
          },
        ],
      },
      rationale: "Existing product barrier",
    };

    const evaluation = evaluateAccessibilityViolations(
      violationsWithNode({
        target: "#known-container",
        html: '<div id="known-container"></div>',
        relatedTarget: "#new-child",
        relatedHtml: '<button id="new-child"></button>',
      }),
      [finding],
    );

    expect(evaluation.unexpected).toHaveLength(1);
    expect(evaluation.knownFindings[0].observedNodes).toBe(0);
  });
});
