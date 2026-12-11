import type {
  BudgetRow,
  Quantity,
} from "#obsidian/library-source/request-budget.ts";
import type { TestCase } from "vitest/node";
import { DefaultReporter } from "vitest/node";

import { REQUEST_BUDGET } from "#obsidian/library-source/request-budget.ts";

declare module "vitest" {
  interface TaskMeta {
    requestBudget?: readonly (readonly [Quantity, number])[];
  }
}

const HEADER = ["quantity", "measured", "budget"] as const;

export default class RequestBudgetReporter extends DefaultReporter {
  readonly #measured = new Map<Quantity, number>();

  override onTestCaseResult(testCase: TestCase): void {
    super.onTestCaseResult(testCase);
    for (const [quantity, value] of testCase.meta().requestBudget ?? [])
      this.#measured.set(quantity, value);
  }

  override onTestRunEnd(
    ...args: Parameters<DefaultReporter["onTestRunEnd"]>
  ): void {
    super.onTestRunEnd(...args);
    const rows = [...this.#measured].map(([quantity, value]) => {
      const budget = (REQUEST_BUDGET[quantity] as BudgetRow | undefined)
        ?.budget;
      return [
        quantity,
        String(value),
        budget === undefined ? "no row" : String(budget),
        value === budget ? "" : "differs",
      ];
    });
    const widths = HEADER.map((_, column) =>
      Math.max(...[HEADER, ...rows].map((row) => row[column]?.length ?? 0)),
    );
    const line = ([quantity, value, budget, mark = ""]: readonly string[]) =>
      [
        quantity!.padEnd(widths[0]!),
        value!.padStart(widths[1]!),
        budget!.padStart(widths[2]!),
        mark,
      ]
        .join("  ")
        .trimEnd();
    this.log(["", line(HEADER), ...rows.map(line)].join("\n"));
  }
}
