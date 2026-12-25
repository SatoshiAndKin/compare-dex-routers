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
  await expect(panel.locator(":scope > .details-content")).toBeVisible();
  const { header, body, bounds } = await panel.evaluate((element) => {
    const header = element.querySelector(":scope > .disclosure-summary");
    const body = element.querySelector(":scope > .details-content");
    if (!header || !body) throw new Error("Missing accordion header or body");
    return {
      header: header.getBoundingClientRect().toJSON(),
      body: body.getBoundingClientRect().toJSON(),
      bounds: element.getBoundingClientRect().toJSON(),
    };
  });
  expect(header.height).toBeGreaterThanOrEqual(44);
  expect(body.x).toBe(header.x);
  expect(body.x + body.width).toBeCloseTo(bounds.x + bounds.width - 1, 0);
  expect(body.y).toBeCloseTo(header.y + header.height, 1);
}
