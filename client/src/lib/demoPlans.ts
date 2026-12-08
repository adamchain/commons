/** Sample plans are titled with "(demo)". Real plans are not. */
export function isMarkedDemoPlan(plan: { title?: string | null }): boolean {
  return /\(\s*demo\s*\)/i.test(plan.title ?? "");
}

export function withoutMarkedDemoPlans<T extends { title?: string | null }>(plans: T[]): T[] {
  return plans.filter((plan) => !isMarkedDemoPlan(plan));
}
