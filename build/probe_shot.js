const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  await page.goto('http://localhost:8811/valleybound.html');
  await page.waitForFunction(() =>
    document.getElementById('veil').classList.contains('gone'), null, { timeout: 45000 });
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('#vb-hud button, #vb-hud .begin')];
    const begin = btns.find((b) => /begin/i.test(b.textContent || ''));
    if (begin) begin.click();
  });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: '/home/z/my-project/re/shots/v4/v4-04-after-skyfix.png' });
  console.log('shot saved');
  await browser.close();
})();
