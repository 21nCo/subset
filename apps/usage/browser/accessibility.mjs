import assert from 'node:assert/strict';

export async function namedControls(root) {
  const tree = await root.ariaSnapshot();
  const unnamed = tree.split('\n').filter((line) => /^\s*- (?:button|link|textbox|searchbox|switch|combobox|checkbox|radio|spinbutton|slider)(?:\s*\[|\s*:|\s*$)/.test(line));
  assert.deepEqual(unnamed, [], 'Controls need accessible names');
}

/** Presses the key. Firefox without a window has no toolbar after the last control, so the focus stays on it: true then. */
async function stuck(page, key) {
  const before = await page.evaluateHandle(() => document.activeElement);
  await page.keyboard.press(key);
  return before.evaluate((element) => element === document.activeElement && element !== document.body);
}

// Walk the actual tab sequence. The radio group itself takes one tab stop; its other choices use arrows.
export async function tabTo(page, target) {
  await target.waitFor({ state: 'attached' });
  for (let count = 0, key = 'Tab'; count < 280; count++) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      await visibleFocus(target);
      return;
    }
    if (await stuck(page, key)) key = key === 'Tab' ? 'Shift+Tab' : 'Tab';
  }
  throw new Error(`Control was unreachable from the keyboard: ${target}`);
}

export async function keyClick(page, target, key = 'Enter') {
  await tabTo(page, target);
  // While a change is being saved the other buttons of the page take no press. Wait for that, as a person does.
  const ready = await target.elementHandle();
  await page.waitForFunction((element) => element.getAttribute('aria-disabled') !== 'true', ready);
  await page.keyboard.press(key);
}

export async function checkTabOrder(page, panel) {
  const expected = await panel.evaluate((scope) => {
    const groups = new Set();
    const controls = [...scope.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]')].filter((node) => {
      if (node.tabIndex < 0 || node.matches(':disabled, [aria-disabled="true"]') || !node.getClientRects().length || node.closest('details:not([open]) > :not(summary)') ||
          getComputedStyle(node).visibility !== 'visible') return false;
      if (node.type !== 'radio' || !node.name) return true;
      if (!node.checked || groups.has(node.name)) return false;
      groups.add(node.name);
      return true;
    });
    return controls.map((node, index) => {
      node.dataset.fixtureTab = String(index);
      return String(index);
    });
  });
  assert.ok(expected.length, 'The dialog has at least one tab stop');
  const pending = new Set(expected);
  try {
    for (let step = 0, key = 'Tab'; step < 2 * expected.length + 6 && pending.size; step++) {
      if (await stuck(page, key)) key = key === 'Tab' ? 'Shift+Tab' : 'Tab';
      const active = await page.evaluate(() => document.activeElement.dataset.fixtureTab);
      if (pending.delete(active)) await visibleFocus(panel.locator(`[data-fixture-tab="${active}"]`));
    }
    assert.deepEqual([...pending], [], 'Every enabled dialog control has a keyboard stop');
  } finally {
    await panel.locator('[data-fixture-tab]').evaluateAll((nodes) => nodes.forEach((node) => delete node.dataset.fixtureTab));
  }
}

async function visibleFocus(target) {
  const result = await target.evaluate((node) => {
    const label = node.closest('label');
    const surfaces = [node, label, node.parentElement, ...(label?.children ?? [])].filter(Boolean);
    const marked = surfaces.some((element) => {
      const { outlineStyle, outlineWidth, outlineColor, boxShadow, opacity } = getComputedStyle(element);
      return Number(opacity) > 0 && ((outlineStyle !== 'none' && parseFloat(outlineWidth) > 0 &&
        !['transparent', 'rgba(0, 0, 0, 0)'].includes(outlineColor)) || boxShadow !== 'none');
    });
    const rect = (label ?? node).getBoundingClientRect();
    return { marked, focus: node.matches(':focus-visible'), visible: rect.width > 1 && rect.height > 1 &&
      rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth };
  });
  assert.deepEqual(result, { marked: true, focus: true, visible: true }, `Visible keyboard focus on ${target}`);
}

export async function contrast(root) {
  const failures = await root.evaluate((scope) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const colors = new Map(), styles = new WeakMap(), backgrounds = new WeakMap();
    const rgba = (color) => {
      if (!colors.has(color)) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = 'transparent';
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        colors.set(color, [r, g, b, a / 255]);
      }
      return colors.get(color);
    };
    const style = (node) => {
      if (!styles.has(node)) styles.set(node, getComputedStyle(node));
      return styles.get(node);
    };
    const over = ([r, g, b, a], under) => [r, g, b].map((channel, index) => channel * a + under[index] * (1 - a));
    const luminance = (color) => color.map((channel) => channel / 255)
      .map((channel) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
      .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
    const activeDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'Canvas';
    document.documentElement.append(probe);
    const base = rgba(getComputedStyle(probe).backgroundColor).slice(0, 3);
    probe.remove();
    const background = (node) => {
      if (!node) return base;
      if (!backgrounds.has(node)) {
        let under = background(node.parentElement);
        if (node === activeDialog) under = over(rgba(getComputedStyle(node, '::backdrop').backgroundColor), under);
        backgrounds.set(node, over(rgba(style(node).backgroundColor), under));
      }
      return backgrounds.get(node);
    };
    const problems = new Set();
    function check(node, text, rects, pseudo) {
      if (!text.trim() || !rects.some(({ width, height }) => width > 1 && height > 1) ||
          node.closest('script,style,title,option,[hidden],:disabled,[aria-disabled="true"]')) return;
      if (activeDialog && !activeDialog.contains(node) && !activeDialog.closest('.beside')) return;
      let opacity = 1;
      for (let cursor = node; cursor; cursor = cursor.parentElement) {
        const css = style(cursor);
        if (css.visibility !== 'visible' || css.display === 'none' || css.clipPath === 'inset(50%)') return;
        opacity *= Number(css.opacity);
      }
      if (!opacity) return;
      const css = pseudo ? getComputedStyle(node, pseudo) : style(node);
      const color = rgba(node.closest('svg') ? css.fill : css.color);
      const bg = background(node);
      const [light, dark] = [luminance(over([...color.slice(0, 3), color[3] * opacity * Number(pseudo ? css.opacity : 1)], bg)), luminance(bg)].sort((a, b) => b - a);
      const ratio = (light + .05) / (dark + .05);
      if (ratio < 4.5) problems.add(`${ratio.toFixed(2)}:1 ${text.trim().slice(0, 85)} (${css.color} on rgb(${bg.map(Math.round).join(', ')}))`);
    }
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let item; (item = walker.nextNode()); ) {
      if (!item.nodeValue.trim()) continue;
      range.selectNodeContents(item);
      check(item.parentElement, item.nodeValue, [...range.getClientRects()]);
    }
    for (const field of scope.querySelectorAll('input:not([type=hidden]),select,textarea')) {
      const value = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent : field.value || field.placeholder;
      if (value) check(field, value, [...field.getClientRects()], !field.value && field.placeholder ? '::placeholder' : undefined);
    }
    return [...problems];
  });
  assert.deepEqual(failures, [], 'Visible text needs 4.5:1 contrast');
}
