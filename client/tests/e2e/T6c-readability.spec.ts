/// <reference lib="dom" />
import { expect, test, type Locator } from '@playwright/test';
import { capture, isolation, resize } from './T6c-support';
import type { GarmentStudioApi } from '../../src/shared/ipc';

const comparisonText = [
  '白蓝短款连衣裙，冷调低饱和蓝边，自然腰，裙摆到大腿中部。',
  '领口与开口：蕾丝立领中央有钥匙孔开口，领下露出一小块皮肤。',
  '闭合件：胸衣正中排扣。',
  '袖：白色半透蕾丝长袖，圆形泡泡肩。',
  '衣身：白色束身配浅蓝骨线。',
  '裙身：多层荷叶边，下摆宽为腰宽约三倍，有衬裙撑起。',
  '饰件：两侧浅蓝蝴蝶结配长飘带。',
  '面料：白色花朵蕾丝和冷调浅蓝缎面。',
].join('\n');

async function fourLines(field: Locator) {
  const lines = await field.evaluate((element) => {
    const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(element);
    const content = element.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
    return content / parseFloat(lineHeight);
  });
  expect(lines).toBeGreaterThanOrEqual(4);
}

test('提示词区两种窗口对照与四行编辑空间', async ({}, info) => {
  const fixture = await isolation(info);
  const baseline = process.env['T6C_BASELINE'] === '1';
  try {
    const app = await fixture.launch();
    try {
      const page = await app.firstWindow();
      await expect(page.getByTestId('result-front')).toBeVisible();
      const prompt = page.getByRole('region', { name: '提示词', exact: true });
      await page.getByRole('tab', { name: '通用' }).click();
      const description = prompt.getByRole('textbox', { name: '服装描述' });
      await description.fill(comparisonText);
      await description.press('Control+Home');
      await description.blur();

      for (const [width, height] of [[1280, 800], [1487, 1058]]) {
        await resize(app, width, height);
        await expect(page.getByRole('complementary', { name: '参考矩阵' })).toBeInViewport();
        await expect(page.getByTestId('card-front')).toBeInViewport();
        await expect(page.getByRole('button', { name: '生成已就绪的 1 个角度' })).toBeInViewport();
        const box = await prompt.boundingBox();
        if (baseline) {
          expect(box!.height).toBe(174);
        } else {
          expect(box!.height).toBeGreaterThanOrEqual(240);
          await fourLines(description);
          await fourLines(prompt.getByRole('textbox', { name: '通用补充' }));
        }
        await capture(page, info, (baseline ? 'before-' : 'after-') + width + 'x' + height + '.png');
      }
      if (!baseline) {
        const workspace = page.getByRole('dialog', { name: '提示词编辑' });
        await description.click({ position: { x: 9, y: 12 } });
        await expect(workspace.locator('pre[aria-label="提示词原文"]')).toContainText('胸衣正中排扣');
        for (const [width, height] of [[1280, 800], [1487, 1058]]) {
          await resize(app, width, height);
          await expect(workspace.getByRole('button', { name: '关闭' })).toBeInViewport();
          await capture(page, info, 'workspace-' + width + 'x' + height + '.png');
        }
        await page.keyboard.press('Escape');
        await expect(workspace).toHaveCount(0);
        await page.getByRole('tab', { name: '侧面' }).click();
        await fourLines(prompt.getByRole('textbox', { name: '侧面补充' }));
      }
    } finally {
      await app.close();
    }
  } finally {
    await fixture.dispose();
  }
});

test('点击定位、键盘展开、实时编译、分节插入与撤销', async ({}, info) => {
  const fixture = await isolation(info);
  const app = await fixture.launch();
  try {
    const page = await app.firstWindow();
    await resize(app, 1280, 800);
    await expect(page.getByTestId('result-front')).toBeVisible();
    const prompt = page.getByRole('region', { name: '提示词', exact: true });
    await page.getByRole('tab', { name: '侧面' }).click();
    const inline = prompt.getByRole('textbox', { name: '侧面补充' });
    const expand = prompt.getByRole('button', { name: '展开 · 侧面补充' });
    const workspace = page.getByRole('dialog', { name: '提示词编辑' });
    await expand.press('Tab');
    await expect(inline).toBeFocused();
    await expect(workspace).toHaveCount(0);
    const original = 'Side original sample.';
    await page.keyboard.insertText(original);
    await expect(inline).toHaveValue(original);
    const x = await inline.evaluate((field) => {
      const style = getComputedStyle(field);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = style.font;
      return parseFloat(style.paddingLeft) + ctx.measureText('Side ').width;
    });
    await inline.click({ position: { x, y: 12 } });
    const side = workspace.getByRole('textbox', { name: '侧面补充' });
    await expect(side).toBeFocused();
    await expect(side).toBeInViewport();
    expect(await side.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(5);
    const raw = workspace.locator('pre[aria-label="提示词原文"]');
    await expect(raw).toContainText(original);
    const updated = 'Keep the side ribbon attached to the waist.';
    await side.fill(updated);
    await expect(raw).toContainText(updated);
    await side.press('Control+z');
    await expect(side).toHaveValue(original);
    await expect(raw).toContainText(original);
    await side.press('Control+y');
    await expect(side).toHaveValue(updated);
    await expect(raw).toContainText(updated);
    const front = 'Keep this front bow centered.';
    await workspace.getByRole('textbox', { name: '正面补充' }).fill(front);
    await workspace.getByRole('combobox', { name: '最终提示词角度' }).selectOption('front');
    await expect(raw).toContainText(front);
    await expect(raw).not.toContainText(updated);
    await expect(workspace.getByText(/英文等效字符/)).toBeVisible();
    const common = workspace.getByRole('textbox', { name: '通用补充' });
    const originalCommon = await common.inputValue();
    await common.fill('x'.repeat(13101));
    await expect(workspace.getByText(/已超过建议长度/)).toBeVisible();
    await common.fill(originalCommon);
    await expect(workspace.getByText(/已超过建议长度/)).toHaveCount(0);

    const garment = workspace.getByRole('textbox', { name: '服装描述' });
    const garmentText = await garment.inputValue();
    await workspace.getByRole('button', { name: '插入裙身' }).click();
    await expect(garment).toBeFocused();
    const appended = garmentText + (garmentText.endsWith('\n') ? '' : '\n') + 'Skirt: ';
    await expect(garment).toHaveValue(appended);
    expect(await garment.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(appended.length);
    await page.keyboard.press('Escape');
    await expect(workspace).toHaveCount(0);
    await expect(inline).toBeFocused();
    await expect(inline).toHaveValue(updated);
    await expand.press('Enter');
    await expect(side).toBeFocused();
    await page.mouse.click(10, 30);
    await expect(workspace).toHaveCount(0);
    await expect(expand).toBeFocused();
  } finally {
    await app.close();
    await fixture.dispose();
  }
});

test('量化提醒保持四行空间，提示条避开输入，侧面开关影响生成和导出', async ({}, info) => {
  const fixture = await isolation(info);
  const app = await fixture.launch();
  try {
    const page = await app.firstWindow();
    await resize(app, 1280, 800);
    await expect(page.getByTestId('result-front')).toBeVisible();
    const prompt = page.getByRole('region', { name: '提示词', exact: true });
    const references = page.getByRole('complementary', { name: '参考矩阵' });
    await page.getByRole('tab', { name: '通用' }).click();
    const description = prompt.getByRole('textbox', { name: '服装描述' });
    await description.fill(comparisonText);
    const initial = (await description.boundingBox())!.height;
    await description.fill('粉色连衣裙，长度在膝盖以上，蓬蓬的 A 字裙摆，方领泡泡袖。');
    const summary = prompt.getByText(/\d+ 条建议/);
    const advice = prompt.getByRole('list', { name: '描述建议' });
    await expect(summary).toBeVisible();
    await expect(advice).toBeHidden();
    expect((await description.boundingBox())!.height).toBe(initial);
    await capture(page, info, 'suggestions-collapsed.png');
    await summary.click();
    for (const message of ['长度写得笼统', '还没写腰线位置', '写了蓬但没写多蓬', '颜色只写了色名']) {
      await expect(advice.getByText(message)).toBeVisible();
    }
    expect((await description.boundingBox())!.height).toBe(initial);
    await fourLines(description);
    await expect(description).toBeInViewport({ ratio: 1 });
    await capture(page, info, 'suggestions-expanded.png');
    await description.fill(comparisonText);
    await expect(summary).toHaveCount(0);
    expect((await description.boundingBox())!.height).toBe(initial);

    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    const notice = page.getByRole('status').filter({ hasText: '设置已保存' });
    await expect(notice).toBeVisible();
    const noticeBox = (await notice.boundingBox())!;
    const banner = (await page.getByRole('banner').boundingBox())!;
    expect(noticeBox.y).toBeGreaterThanOrEqual(banner.y + banner.height);
    for (const target of [prompt, references]) {
      expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual((await target.boundingBox())!.y);
    }
    await capture(page, info, 'notice-top.png');
    await expect(notice).toHaveCount(0, { timeout: 5200 });

    await page.evaluate(async () => {
      const { api } = window as unknown as { api: GarmentStudioApi };
      const summary = (await api.projects.list()).find(({ outfitType }) => outfitType === 'dress')!;
      const project = await api.projects.open(summary.id);
      const garment = project.garments[0];
      await api.edit.apply(project.id, {
        type: 'assignSlot', target: { type: 'garment', garmentId: garment.id },
        angle: 'side', assetId: garment.views.side.assetId!,
      });
    });
    const side = page.getByTestId('card-side');
    const toggle = side.getByRole('switch', { name: '出这个角度' });
    const result = page.getByTestId('result-side');
    const resultSrc = await result.getAttribute('src');
    await expect(page.getByRole('button', { name: '生成已就绪的 2 个角度' })).toBeEnabled();
    await expect(toggle).toBeChecked();
    await capture(page, info, 'side-enabled.png');
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(side.getByText('已关闭', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '生成已就绪的 1 个角度' })).toBeEnabled();
    await capture(page, info, 'side-disabled.png');
    await page.getByRole('button', { name: '导出 PNG' }).click();
    const exportDialog = page.getByRole('dialog', { name: '导出 PNG' });
    await expect(exportDialog.getByRole('checkbox', { name: '侧面' })).toBeDisabled();
    await exportDialog.getByRole('button', { name: '关闭' }).click();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(page.getByRole('button', { name: '生成已就绪的 2 个角度' })).toBeEnabled();
    await expect(result).toHaveAttribute('src', resultSrc!);

    await page.getByRole('button', { name: '状态预览' }).click();
    await page.getByRole('button', { name: '错误提示', exact: true }).click();
    const error = page.getByRole('alert').filter({ hasText: '打开演示状态失败' });
    await expect(error).toBeVisible();
    await page.clock.install();
    await page.clock.fastForward(4100);
    await expect(error).toBeVisible();
    await error.getByRole('button', { name: '关闭提示' }).click();
    await expect(error).toHaveCount(0);
  } finally {
    await app.close();
    await fixture.dispose();
  }
});

test('演示润色建议叠在悬浮面板上，应用后编辑区和总览同步', async ({}, info) => {
  const fixture = await isolation(info);
  let app = await fixture.launch();
  try {
    const setup = await app.firstWindow();
    await expect(setup.getByTestId('result-front')).toBeVisible();
    // Configure the demo backend in the isolated user directory. The renderer disables key entry in demo mode.
    await setup.evaluate(async () => {
      const { api } = window as unknown as { api: GarmentStudioApi };
      const id = 't6c-demo-optimizer';
      await api.settings.update({ optimizer: {
        activeProfileId: id,
        profiles: [{
          id, name: '演示优化', kind: 'openai', baseUrl: 'http://127.0.0.1:1/v1', model: 'demo-vision',
          hasKey: false, uploadConsented: false,
        }],
      } });
      await api.settings.setOptimizerKey(id, 'demo-test-placeholder');
    });
    await app.close();
    app = await fixture.launch();
    const page = await app.firstWindow();
    await expect(page.getByTestId('result-front')).toBeVisible();
    await page.getByRole('tab', { name: '通用' }).click();
    const prompt = page.getByRole('region', { name: '提示词', exact: true });
    const inline = prompt.getByRole('textbox', { name: '服装描述' });
    const previous = 'Keep the fitted bodice.';
    await inline.fill(previous);
    await inline.click();
    const workspace = page.getByRole('dialog', { name: '提示词编辑' });
    const field = workspace.getByRole('textbox', { name: '服装描述' });
    await workspace.getByRole('button', { name: '润色', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 优化建议' });
    const suggestion = await dialog.getByRole('textbox', { name: '英文描述' }).inputValue();
    expect(suggestion).not.toBe(previous);
    await dialog.getByRole('button', { name: '应用', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(field).toHaveValue(suggestion);
    await expect(workspace.locator('pre[aria-label="提示词原文"]')).toContainText(suggestion);
    await workspace.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(inline).toHaveValue(suggestion);
  } finally {
    await app.close();
    await fixture.dispose();
  }
});

test('提示词区 106px 到窗口六成，拖动高度可跨重启记忆', async ({}, info) => {
  const fixture = await isolation(info);
  try {
    const app = await fixture.launch();
    let saved: string | null;
    try {
      const page = await app.firstWindow();
      await resize(app, 1280, 800);
      const grip = page.getByRole('separator', { name: '调整提示词区高度' });
      await expect(grip).toBeVisible();
      await grip.press('Home');
      await expect(grip).toHaveAttribute('aria-valuenow', '106');
      await grip.press('End');
      const maximum = Math.floor((await page.evaluate(() => window.innerHeight)) * 0.6);
      await expect(grip).toHaveAttribute('aria-valuenow', String(maximum));
      const box = (await grip.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 6);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + 116, { steps: 6 });
      await page.mouse.up();
      await expect(grip).toHaveAttribute('aria-valuenow', String(maximum - 110));
      saved = await grip.getAttribute('aria-valuenow');
    } finally {
      await app.close();
    }
    const reopened = await fixture.launch();
    try {
      const page = await reopened.firstWindow();
      await resize(reopened, 1280, 800);
      await expect(page.getByRole('separator', { name: '调整提示词区高度' })).toHaveAttribute('aria-valuenow', saved!);
    } finally {
      await reopened.close();
    }
  } finally {
    await fixture.dispose();
  }
});
