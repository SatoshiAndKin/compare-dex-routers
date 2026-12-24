import { expect, type Locator } from "@playwright/test";

export async function expectAccordion(header: Locator, reference: Locator) {
  const appearance = (control: Locator) =>
    control.evaluate((element) => {
      const panel = element.parentElement;
      if (!panel) throw new Error("Missing accordion panel");
      const style = getComputedStyle(panel);
      const title = getComputedStyle(element);
      return {
        border: style.border,
        background: style.backgroundColor,
        font: title.font,
        transform: title.textTransform,
        padding: title.padding,
        height: element.getBoundingClientRect().height,
      };
    });
  await expect(header).toBeVisible();
  expect(await appearance(header)).toEqual(await appearance(reference));
}

export async function expectJoinedContent(panel: Locator) {
  const header = await panel.locator(":scope > .disclosure-summary").boundingBox();
  const body = await panel.locator(":scope > .details-content").boundingBox();
  if (!header || !body) throw new Error("Missing accordion header or body");
  expect(header.height).toBeGreaterThanOrEqual(44);
  expect(body.x).toBe(header.x);
  const bounds = await panel.boundingBox();
  if (!bounds) throw new Error("Missing accordion panel");
  expect(body.x + body.width).toBeCloseTo(bounds.x + bounds.width - 1, 0);
  expect(body.y).toBeCloseTo(header.y + header.height, 1);
}
